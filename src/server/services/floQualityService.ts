/**
 * FLO-Q (#1456): the server side of Flo quality.
 *
 * One collection boundary for everything quality-related:
 *   structured event → metadata allowlist → sensitive-field removal → content cleaning →
 *   sharing authorization → retention class → storage
 *
 * The turn's financial record stays where it was (`billingLedgerTraces`, assistantTurn.ts). This service
 * writes the quality projection keyed by the same `executionId`, groups signals into improvement
 * opportunities, stores feedback and its linked support case, records proposal outcomes, keeps the
 * append-only access log, and runs the retention sweep. Nothing here logs a question, an answer, a tool
 * argument, a tool result or an amount.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Firestore, Transaction } from '../db/firestore';
import type { RequestUser } from '../auth/requestUser';
import type { CommandContext } from '../commands/types';
import { supportTicketCommand, supportTicketInput } from '../commands/support';
import { writeServerAuditLog } from './auditLogService';
import { attachDiagnostics, buildFloExecutionRecord, withProposalOutcome } from '../../lib/floQuality/build';
import { cleanForStorage, cleanTrace, isSensitiveField, scrubCredentials, type BookRecords } from '../../lib/floQuality/cleaner';
import {
  buildFeedbackReport, contentSharingDecision, effectiveShareOptions, feedbackProblems, type FeedbackInput,
  type FloContentSharingPolicy, type ShareOptions, type WorkspaceRole,
} from '../../lib/floQuality/feedback';
import { signalFingerprint } from '../../lib/floQuality/signals';
import { diagnosticsDecision, supportContentExpiresAt } from '../../lib/floQuality/retention';
import {
  authorizeView, buildAccessLogEntry, emergencyRequestProblems, emergencyState,
  type AccessLogInput, type EmergencyGrant, type EmergencyReason, type EmergencyRequest,
} from '../../lib/floQuality/access';
import type {
  FloConsent, FloDiagnostics, FloExecutionRecord, FloSignal, FloVersions, FloTurnFacts,
} from '../../lib/floQuality/types';
import type { FloQualityWriteInput } from '../../lib/floQuality/types';

export const FLO_COLLECTIONS = {
  executions: 'floExecutions',
  feedback: 'floFeedback',
  opportunities: 'floOpportunities',
  accessLog: 'floAccessLog',
  emergencyAccess: 'floEmergencyAccess',
  regressionCases: 'floRegressionCases',
  proposalOutcomes: 'floProposalOutcomes',
  preferences: 'floPreferences',
} as const;

export type DiagnosticsPreference = 'on' | 'off' | 'default';

export function newFloExecutionId(): string {
  return `flo-${randomUUID()}`;
}

/** A plan is free unless it names a paid tier. Grants bypass billing and are paid-tier for this purpose. */
export function planTier(plan: unknown, bypassBilling = false): 'free' | 'paid' {
  if (bypassBilling) return 'paid';
  const value = String(plan ?? '').toLowerCase();
  return value === '' || value === 'free' || value === 'sandbox' ? 'free' : 'paid';
}

/**
 * Read the saved diagnostics preference. `known` is false when the lookup failed: an error is not the
 * same as "no preference", because only one of the two may fall back to the plan's default consent.
 */
export async function lookupDiagnosticsPreference(db: Firestore, workspaceId: string, uid: string): Promise<{ value: DiagnosticsPreference; known: boolean }> {
  try {
    const snap = await db.collection(FLO_COLLECTIONS.preferences).doc(`${workspaceId}:${uid}`).get();
    const value = snap.data()?.diagnostics;
    return { value: value === 'on' || value === 'off' ? value : 'default', known: true };
  } catch {
    return { value: 'default', known: false };
  }
}

/** The preference for a screen: a failed lookup shows the default, never an error. */
export async function readDiagnosticsPreference(db: Firestore, workspaceId: string, uid: string): Promise<DiagnosticsPreference> {
  return (await lookupDiagnosticsPreference(db, workspaceId, uid)).value;
}

export async function writeDiagnosticsPreference(db: Firestore, workspaceId: string, uid: string, value: DiagnosticsPreference): Promise<void> {
  await db.collection(FLO_COLLECTIONS.preferences).doc(`${workspaceId}:${uid}`).set({
    workspaceId, uid, diagnostics: value, updatedAt: new Date().toISOString(),
  }, { merge: true });
}

/**
 * The workspace's content-sharing policy (D3). Owner or accountant only — the route checks the role
 * before it calls this, and the audit line is written by the route so the policy and its trail agree.
 */
export async function writeContentSharingPolicy(db: Firestore, workspaceId: string, value: FloContentSharingPolicy): Promise<void> {
  await db.collection('workspaces').doc(workspaceId).set({ floContentSharing: value, updatedAt: new Date().toISOString() }, { merge: true });
}

export interface WorkspaceQualitySettings {
  role: WorkspaceRole;
  policy: FloContentSharingPolicy;
  plan: 'free' | 'paid';
  diagnostics: DiagnosticsPreference;
}

const ROLE_NAMES: ReadonlySet<string> = new Set(['owner', 'accountant', 'bookkeeper', 'viewer']);

/** The workspace's own policy and this person's role, as the feedback screen and route both need them. */
export async function workspaceQualitySettings(db: Firestore, workspaceId: string, uid: string): Promise<WorkspaceQualitySettings> {
  const snap = await db.collection('workspaces').doc(workspaceId).get();
  const workspace = (snap.data() ?? {}) as Record<string, unknown>;
  const roles = (workspace.roles ?? {}) as Record<string, unknown>;
  const role = workspace.uid === uid ? 'owner' : (ROLE_NAMES.has(String(roles[uid])) ? String(roles[uid]) as WorkspaceRole : 'viewer');
  const policy = workspace.floContentSharing === 'managers' || workspace.floContentSharing === 'off' ? workspace.floContentSharing : 'members';
  return {
    role,
    policy,
    plan: planTier(workspace.plan, workspace.bypassBilling === true),
    diagnostics: await readDiagnosticsPreference(db, workspaceId, uid),
  };
}

/** Consent for one execution. D2: free is cleaned by default, paid is metadata unless reported or opted in. */
export async function floConsentFor(db: Firestore, workspaceId: string, uid: string, plan: 'free' | 'paid', trigger: 'turn' | 'report'): Promise<FloConsent> {
  const preference = await lookupDiagnosticsPreference(db, workspaceId, uid);
  if (!preference.known) {
    // Fail closed: a turn whose consent cannot be established stores metadata only. Nothing here can
    // turn a person's opt-out into an opt-in because a database call failed.
    console.warn('[flo quality] consent could not be read; storing metadata only');
  }
  const decision = diagnosticsDecision({ plan, preference: preference.value, trigger, preferenceKnown: preference.known });
  return { level: decision.level, source: decision.source, policyVersion: 'flo-policy-1' };
}

// ---------------------------------------------------------------------------------------------------
// Turn writes
// ---------------------------------------------------------------------------------------------------

export interface TurnQualityInput {
  executionId: string;
  workspaceId: string;
  uid: string;
  plan: 'free' | 'paid';
  scope: 'sandbox' | 'live';
  turnId?: string;
  sandboxId?: string;
  facts: FloTurnFacts;
  metric: FloQualityWriteInput['metric'];
  versions: FloVersions;
  consent: FloConsent;
  /** Raw text, used only when consent allows cleaned diagnostics. It is never stored as given. */
  rawText?: {
    question?: string;
    answer?: string;
    previousMessages?: Array<{ role: 'person' | 'flo'; text: string }>;
  };
  bookRecords?: BookRecords;
  amountCents?: readonly number[];
  modelError?: boolean;
  stepLimitReached?: boolean;
  now?: string;
}

export interface TurnQualityResult {
  record: FloExecutionRecord;
  diagnosticsStored: boolean;
}

/** Record one execution. Best-effort: a quality failure must never fail the person's turn. */
export async function recordFloExecution(db: Firestore, input: TurnQualityInput): Promise<TurnQualityResult | null> {
  const createdAt = input.now ?? new Date().toISOString();
  try {
    let record = buildFloExecutionRecord({
      executionId: input.executionId, workspaceId: input.workspaceId, uid: input.uid, plan: input.plan,
      scope: input.scope, ...(input.turnId ? { turnId: input.turnId } : {}), ...(input.sandboxId ? { sandboxId: input.sandboxId } : {}),
      createdAt, versions: input.versions, facts: input.facts, consent: input.consent, metric: input.metric,
      ...(input.modelError ? { modelError: true } : {}), ...(input.stepLimitReached ? { stepLimitReached: true } : {}),
    });
    let diagnosticsStored = false;
    let cleaningFailed = false;
    if (input.consent.level === 'cleaned' && input.rawText) {
      const result = cleanForStorage({
        text: {
          ...(input.rawText.question ? { question: input.rawText.question } : {}),
          ...(input.rawText.answer ? { answer: input.rawText.answer } : {}),
          ...(input.rawText.previousMessages?.length ? { previousMessages: input.rawText.previousMessages } : {}),
        },
        ...(input.bookRecords ? { books: input.bookRecords } : {}),
        ...(input.amountCents?.length ? { amountCents: input.amountCents } : {}),
      });
      if (result.mode === 'cleaned') {
        const expiresAt = new Date(new Date(createdAt).getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
        const diagnostics: FloDiagnostics = {
          level: 'cleaned', text: result.cleaned.text, placeholders: result.cleaned.placeholders,
          credentialsRemoved: result.cleaned.credentialsRemoved, cleanerVersion: result.cleaned.cleanerVersion,
          cleanedAt: result.cleaned.cleanedAt, expiresAt,
        };
        record = attachDiagnostics(record, diagnostics);
        diagnosticsStored = true;
      } else {
        cleaningFailed = true;
        const failureCodes = [...new Set([...record.outcome.failureCodes, 'CLEANING_FAILED' as const])];
        record = { ...record, outcome: { ...record.outcome, failureCodes } };
      }
    }
    const row = { ...record, updatedAt: createdAt };
    await db.collection(FLO_COLLECTIONS.executions).doc(input.executionId).set(row);
    await upsertOpportunities(db, record, createdAt);
    if (cleaningFailed) {
      // Metadata only, as D2 requires; nothing else to say about the failure (it may hold the text).
      console.warn('[flo quality] cleaned diagnostics were not stored for an execution (metadata only)');
    }
    return { record, diagnosticsStored };
  } catch (err) {
    // No question, answer or row content in this message.
    console.error('[flo quality] execution not recorded:', err instanceof Error ? err.message.slice(0, 120) : 'unknown');
    return null;
  }
}

/** The queue row's id: one row per workspace *and* signal, so one workspace's queue never holds another's. */
export function opportunityId(workspaceId: string, fingerprint: string): string {
  return `opp-${workspaceId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40)}-${fingerprint.replace(/[^A-Za-z0-9:=-]/g, '-').slice(0, 110)}`;
}

async function upsertOpportunities(db: Firestore, record: FloExecutionRecord, now: string): Promise<void> {
  for (const signal of record.signals) {
    const fingerprint = signalFingerprint(signal);
    const id = opportunityId(record.workspaceId, fingerprint);
    try {
      await db.runTransaction(async tx => {
        const ref = db.collection(FLO_COLLECTIONS.opportunities).doc(id);
        const snap = await tx.get(ref);
        const row = snap.data() ?? {};
        const severityRank: Record<string, number> = { low: 1, medium: 2, high: 3 };
        const severity = severityRank[signal.severity] > severityRank[String(row.severity)]
          ? signal.severity : (row.severity as string || signal.severity);
        const data = {
          workspaceId: record.workspaceId,
          fingerprint, code: signal.code, severity,
          count: Number(row.count ?? 0) + 1,
          firstSeen: typeof row.firstSeen === 'string' ? row.firstSeen : now,
          lastSeen: now,
          status: typeof row.status === 'string' ? row.status : 'open',
          suggestion: row.suggestion ?? suggestion(signal),
          evidence: { ...(row.evidence as Record<string, unknown> ?? {}), ...signal.evidence },
          sampleExecutionIds: [...new Set([record.executionId, ...(Array.isArray(row.sampleExecutionIds) ? row.sampleExecutionIds as string[] : [])])].slice(0, 20),
          updatedAt: now,
          ...(typeof row.assignee === 'string' ? { assignee: row.assignee } : {}),
          ...(typeof row.issueUrl === 'string' ? { issueUrl: row.issueUrl } : {}),
          ...(typeof row.regressionCaseId === 'string' ? { regressionCaseId: row.regressionCaseId } : {}),
        };
        tx.set(ref, data);
      });
    } catch {
      // An opportunity row is a convenience; the execution record already carries the signal.
    }
  }
}

function suggestion(signal: FloSignal): string {
  if (signal.code === 'NEGATIVE_FEEDBACK' || signal.code === 'AMOUNT_MISMATCH' || signal.code === 'UNSAFE_PROPOSAL_ATTEMPT') return 'Investigate';
  if (signal.code === 'MODEL_FALLBACK' || signal.code === 'SLOW_RESPONSE') return 'Assign issue';
  return 'Create test';
}

/** Attach cleaned diagnostics to an existing execution (used when a paid plan opts in after a report). */
export async function attachCleanedDiagnostics(db: Firestore, workspaceId: string, executionId: string, diagnostics: FloDiagnostics): Promise<void> {
  const ref = db.collection(FLO_COLLECTIONS.executions).doc(executionId);
  const snap = await ref.get();
  if (!snap.exists || snap.data()?.workspaceId !== workspaceId) return;
  const record = snap.data() as unknown as FloExecutionRecord;
  if (record.consent?.level !== 'cleaned') return;
  const next = attachDiagnostics(record, diagnostics);
  await ref.set({ ...next, updatedAt: new Date().toISOString() });
}

// ---------------------------------------------------------------------------------------------------
// Feedback (Phase 2)
// ---------------------------------------------------------------------------------------------------

export interface SubmittedFeedback {
  feedbackId: string;
  ticketId?: string;
  reference?: string;
  /** True when this report was already stored (a retry or a double submit), so nothing new was written. */
  repeat?: true;
  report: ReturnType<typeof buildFeedbackReport>;
  share: ShareOptions;
  decision: ReturnType<typeof contentSharingDecision>;
}

export interface FeedbackRequest extends FeedbackInput {
  /** The workspace whose books the answer was about; the route takes it from the signed-in session. */
  workspaceId: string;
  /** Raw text the person chose to share. Cleaned here before storage; never stored raw. */
  sharedText?: {
    questionAndAnswer?: { question: string; answer: string };
    previousMessages?: Array<{ role: 'person' | 'flo'; text: string }>;
    selectedAccountingDetails?: Record<string, string | number | boolean | null>;
  };
}

/**
 * Note the person typed: it is their own words to support, so only credentials and cards are removed.
 * It goes through the same scrubber as stored diagnostics — a pasted token, key or card never reaches the
 * quality record or the support case, whichever prefix it happens to follow.
 */
export function cleanSupportNote(note: string | undefined): { text?: string; credentialsRemoved: number } {
  if (!note?.trim()) return { credentialsRemoved: 0 };
  const scrubbed = scrubCredentials(note.trim().slice(0, 2000));
  return { ...(scrubbed.text.trim() ? { text: scrubbed.text.trim() } : {}), credentialsRemoved: scrubbed.removed };
}

/**
 * The workspace's customer, vendor and account names, for the cleaner. Best effort: a read failure means
 * the text is cleaned without them (amounts, dates, contact details and credentials are still removed);
 * it never blocks a report the person chose to send.
 */
async function workspaceNamesForCleaning(db: Firestore, workspaceId: string): Promise<BookRecords | undefined> {
  const names = async (collection: string): Promise<string[]> => {
    const snap = await db.collection(collection).where('workspaceId', '==', workspaceId).limit(400).get();
    return snap.docs
      .map(doc => String((doc.data() as Record<string, unknown>).name ?? '').trim())
      .filter(name => name.length >= 3 && name.length <= 120);
  };
  try {
    const [customers, vendors, accounts] = await Promise.all([
      names('customers'), names('vendors'), names('chartAccounts'),
    ]);
    return { customers, vendors, accounts };
  } catch {
    return undefined;
  }
}

/**
 * Store per-answer feedback, clean whatever was shared, and open the linked support case for a report.
 * A bare rating needs no content and is always allowed.
 */
export async function recordFloFeedback(db: Firestore, user: RequestUser, request: FeedbackRequest): Promise<SubmittedFeedback> {
  const problems = feedbackProblems(request);
  if (problems.length) throw Object.assign(new Error(problems.map(p => p.message).join(' ')), { status: 400, code: 'INVALID_FEEDBACK' });
  const executionRef = db.collection(FLO_COLLECTIONS.executions).doc(request.executionId);
  const executionSnap = await executionRef.get();
  if (!executionSnap.exists) throw Object.assign(new Error('Unknown execution'), { status: 404, code: 'EXECUTION_NOT_FOUND' });
  const execution = executionSnap.data() as unknown as FloExecutionRecord;
  if (execution.workspaceId !== request.workspaceId) {
    throw Object.assign(new Error('Unknown execution'), { status: 404, code: 'EXECUTION_NOT_FOUND' });
  }
  const settings = await workspaceQualitySettings(db, execution.workspaceId, user.uid);
  const decision = contentSharingDecision(settings.role, settings.policy);
  const share = effectiveShareOptions({ ...(request.share ?? {}) } as ShareOptions, decision);
  const requestedContent = Boolean(request.share?.questionAndAnswer || request.share?.previousMessages || request.share?.selectedAccountingDetails);
  if (requestedContent && !decision.allowed) {
    throw Object.assign(new Error('This workspace or role cannot share book content with support.'), { status: 403, code: 'CONTENT_SHARING_NOT_ALLOWED' });
  }

  // Names only reach the cleaner if it is given the workspace's own lists. A report may quote an answer
  // that names a customer or an account, and the ticket is read by support: load the names first, so the
  // cleaned text carries a placeholder instead of "Acme Ltd".
  const books = await workspaceNamesForCleaning(db, execution.workspaceId);
  const cleanedShared: { questionAndAnswer?: string; previousMessages?: string; selectedAccountingDetails?: string } = {};
  if (request.sharedText?.questionAndAnswer && share.questionAndAnswer) {
    const cleaned = cleanForStorage({ text: { question: request.sharedText.questionAndAnswer.question, answer: request.sharedText.questionAndAnswer.answer }, ...(books ? { books } : {}) });
    if (cleaned.mode === 'cleaned') cleanedShared.questionAndAnswer = cleaned.cleaned.text;
  }
  if (request.sharedText?.previousMessages?.length && share.previousMessages) {
    const cleaned = cleanForStorage({ text: { previousMessages: request.sharedText.previousMessages }, ...(books ? { books } : {}) });
    if (cleaned.mode === 'cleaned') cleanedShared.previousMessages = cleaned.cleaned.text;
  }
  if (request.sharedText?.selectedAccountingDetails && share.selectedAccountingDetails) {
    const entries = Object.entries(request.sharedText.selectedAccountingDetails).filter(([key]) => !isSensitiveField(key));
    const cleaned = cleanForStorage({ text: { selectedAccounting: Object.fromEntries(entries.map(([k, v]) => [k, v === null ? '' : String(v)])) }, ...(books ? { books } : {}) });
    if (cleaned.mode === 'cleaned') cleanedShared.selectedAccountingDetails = cleaned.cleaned.text;
  }

  const note = cleanSupportNote(request.note);
  // A paid plan that reported a problem opts this one turn into cleaned diagnostics (D2); the data
  // already exists in the person's report, so nothing new is recorded for it.
  const diagnostics = summarizeDiagnostics(execution);
  const report = buildFeedbackReport({
    executionId: request.executionId, rating: request.rating, categories: request.categories ?? [],
    ...(note.text ? { note: note.text } : {}), share, decision,
    cleaned: { ...cleanedShared, diagnostics },
  });
  // The ids are derived from (workspace, answer, rating), not from the clock: a double submit or a retried
  // report answers the record and the support case it already opened instead of opening a second one.
  const feedbackKey = createHash('sha256')
    .update(`${execution.workspaceId}|${request.executionId}|${request.rating}`).digest('hex').slice(0, 32);
  const feedbackId = `flo-feedback-${feedbackKey}`;
  const ticketId = request.rating === 'down' ? `feedback-${feedbackKey.slice(0, 24)}` : undefined;
  const existing = await db.collection(FLO_COLLECTIONS.feedback).doc(feedbackId).get();
  if (existing.exists) {
    const stored = existing.data() as Record<string, unknown>;
    const storedTicket = typeof stored.ticketId === 'string' ? stored.ticketId : undefined;
    return {
      feedbackId,
      ...(storedTicket ? { ticketId: storedTicket, reference: storedTicket.replace(/^feedback-/, '').slice(0, 8).toUpperCase() } : {}),
      report: buildFeedbackReport({
        executionId: request.executionId, rating: request.rating, categories: request.categories ?? [],
        share, decision, cleaned: { diagnostics: summarizeDiagnostics(execution) },
      }),
      share, decision, repeat: true,
    };
  }
  const now = new Date().toISOString();
  // Every piece of *customer* content has a finite life from the moment it is shared: the note they wrote
  // and the conversation or details they ticked. A report's content is kept with its open case, so this is
  // the outside limit — when the case closes, the sweep re-dates it to 30 days after the close. The
  // technical summary the server writes itself is metadata, not the customer's words, and has no window.
  const customerContent = Boolean(note.text) || Boolean(report.shared.questionAndAnswer
    || report.shared.previousMessages || report.shared.selectedAccountingDetails);
  const contentExpiresAt = customerContent ? supportContentExpiresAt(now) : null;
  const row = {
    id: feedbackId,
    workspaceId: execution.workspaceId,
    uid: user.uid,
    executionId: request.executionId,
    rating: request.rating,
    categories: request.categories ?? [],
    ...(note.text ? { note: note.text } : {}),
    share,
    sharingAllowed: decision.allowed,
    sharingReason: decision.reason,
    shared: report.shared,
    diagnostics,
    ...(ticketId ? { ticketId } : {}),
    status: 'open',
    createdAt: now,
    updatedAt: now,
    closedAt: null,
    contentExpiresAt,
    retention: { contentDaysAfterClose: 30 },
    credentialsRemoved: note.credentialsRemoved,
  };

  await db.runTransaction(async tx => {
    if (ticketId) {
      const input = supportTicketInput.parse({
        id: ticketId, subject: report.ticketSubject, body: ticketBody(report.ticketBody), priority: 'normal',
        errorDiagnostics: { flo: true, executionId: request.executionId, feedbackId },
      });
      const ctx = {
        db, workspaceId: execution.workspaceId, actor: user.uid, user, role: settings.role, workspace: {},
        afterCommit: () => {},
      } as unknown as CommandContext;
      // The existing support command writes the ticket and its first message in one transaction.
      const handler = (supportTicketCommand as unknown as {
        handler: (ctx: CommandContext, tx: unknown, input: unknown) => Promise<unknown>;
      }).handler;
      await handler(ctx, tx, input);
    }
    tx.set(db.collection(FLO_COLLECTIONS.feedback).doc(feedbackId), row);
  });

  // The rating is also a signal on the execution (content-free), so the queue sees it.
  try {
    const signal: FloSignal = {
      code: request.rating === 'down' ? 'NEGATIVE_FEEDBACK' : 'SLOW_RESPONSE',
      severity: request.rating === 'down' ? 'high' : 'low',
      evidence: request.rating === 'down' ? { rating: 'down' } : { rating: 'up' },
      detectedAt: now,
    };
    if (request.rating === 'down') {
      const signals = [...(execution.signals ?? []), signal];
      await executionRef.set({ signals, feedback: { rating: 'down', feedbackId }, updatedAt: now }, { merge: true });
      await upsertOpportunities(db, { ...execution, signals: [signal] }, now);
    } else {
      await executionRef.set({ feedback: { rating: 'up', feedbackId }, updatedAt: now }, { merge: true });
    }
  } catch {
    // The feedback row and the support case are already committed.
  }

  return {
    feedbackId,
    ...(ticketId ? { ticketId, reference: ticketId.replace(/^feedback-/, '').slice(0, 8).toUpperCase() } : {}),
    report, share, decision,
  };
}

/**
 * A support case body is limited to 5,000 characters, and a long shared answer can exceed it. The full
 * cleaned text is stored on the feedback record itself (with its own retention), so the case body is
 * bounded and says where the rest is — rather than failing the whole submission on a schema check.
 */
export function ticketBody(body: string): string {
  const LIMIT = 5000;
  if (body.length <= LIMIT) return body;
  const tail = '\n\n[The rest of this report is in the Flo quality view, under the same reference.]';
  return body.slice(0, LIMIT - tail.length).trimEnd() + tail;
}

/** The technical summary attached to a report: content-free by construction. */
export function summarizeDiagnostics(record: FloExecutionRecord): string {
  return [
    `app=${record.versions.appVersion}`,
    `commit=${record.versions.gitCommit}`,
    `prompt=${record.versions.promptVersion}`,
    `tools=${record.versions.toolSchemaVersion}`,
    `routing=${record.versions.routingVersion}`,
    `path=${record.route.path}`,
    `model=${record.models.resolved ?? 'none'}`,
    `tier=${record.route.modelTier ?? 'n/a'}`,
    `latencyMs=${record.latency.totalMs}`,
    `costCents=${record.cost.cents ?? 'unknown'}`,
    `toolsCalled=${record.tools.map(tool => tool.name).join(',') || 'none'}`,
    `verification=${JSON.stringify(record.verification)}`,
    `signals=${record.signals.map(signal => signal.code).join(',') || 'none'}`,
    `proposals=${record.proposal.drafted}`,
  ].join('; ');
}

// ---------------------------------------------------------------------------------------------------
// Proposals (Phase 1/3)
// ---------------------------------------------------------------------------------------------------

export interface ProposalStepLink {
  stepId: string;
  command: string;
  risk: 'low' | 'normal' | 'high';
  /** Fingerprint of the drafted input (`proposalInputFingerprint`), never the input itself. */
  inputHash?: string;
}

export async function recordProposalDrafted(db: Firestore, input: {
  workspaceId: string; executionId: string; proposalId: string; steps: ProposalStepLink[];
}): Promise<void> {
  const now = new Date().toISOString();
  try {
    const batch = db.batch();
    for (const step of input.steps) {
      const ref = db.collection(FLO_COLLECTIONS.proposalOutcomes).doc(`${input.executionId}:${step.stepId}`);
      batch.set(ref, {
        workspaceId: input.workspaceId, executionId: input.executionId, proposalId: input.proposalId,
        stepId: step.stepId, command: step.command, risk: step.risk, state: 'pending',
        ...(step.inputHash ? { inputHash: step.inputHash } : {}),
        createdAt: now, updatedAt: now,
      });
    }
    await batch.commit();
  } catch {
    // Proposal linkage is best-effort; the draft itself is already committed.
  }
}

export type ProposalOutcome = 'accepted_unchanged' | 'edited' | 'heavily_edited' | 'rejected' | 'expired';

/**
 * What a recorded outcome did. `counted` is the only value that moved a counter; `repeat` means this
 * exact transition was already recorded, so a retry (or a second delivery of the same accept) is safe.
 */
export type ProposalOutcomeResult = 'counted' | 'repeat' | 'already' | 'missing' | 'failed';

/**
 * Record one proposal transition *and* its parent counter in a single transaction.
 *
 * - One transaction, so a failure can never leave the step decided while the execution still counts it
 *   as pending (or worse, count it twice on a retry).
 * - Idempotent: a final state other than `expired` is never re-counted.
 * - A late acceptance replaces an expiry: the earlier `expired` count is taken back and the acceptance
 *   counted once, so a step that was expired and then accepted is not both.
 * - `acceptedInputHash` lets the service itself decide "unchanged" vs "edited" from the drafted
 *   fingerprint; the proposed input is never stored, only its hash.
 */
export async function recordProposalOutcome(db: Firestore, input: {
  workspaceId: string; executionId: string; stepId: string; outcome: ProposalOutcome;
  /** Fingerprint of the input as accepted. When it differs from the draft's, the outcome becomes edited. */
  acceptedInputHash?: string;
}): Promise<ProposalOutcomeResult> {
  const now = new Date().toISOString();
  try {
    return await db.runTransaction(async tx => {
      const ref = db.collection(FLO_COLLECTIONS.proposalOutcomes).doc(`${input.executionId}:${input.stepId}`);
      const snap = await tx.get(ref);
      const row = snap.data() as Record<string, unknown> | undefined;
      if (!snap.exists || !row || row.workspaceId !== input.workspaceId) return 'missing' as const;
      const state = String(row.state ?? 'pending');
      const lateAcceptance = state === 'expired'
        && (input.outcome === 'accepted_unchanged' || input.outcome === 'edited' || input.outcome === 'heavily_edited');
      if (state !== 'pending' && !lateAcceptance) {
        return (state === 'expired' && input.outcome === 'expired' ? 'repeat' : 'already') as 'repeat' | 'already';
      }
      const drafted = typeof row.inputHash === 'string' ? row.inputHash : undefined;
      const edited = Boolean(input.acceptedInputHash && drafted && input.acceptedInputHash !== drafted);
      const outcome: ProposalOutcome = input.outcome === 'accepted_unchanged' && edited ? 'edited' : input.outcome;
      tx.set(ref, {
        state: outcome, updatedAt: now, decidedAt: now,
        ...(lateAcceptance ? { replacedExpiry: true } : {}),
        ...(input.acceptedInputHash ? { acceptedInputHash: input.acceptedInputHash } : {}),
      }, { merge: true });
      const executionRef = db.collection(FLO_COLLECTIONS.executions).doc(input.executionId);
      const executionSnap = await tx.get(executionRef);
      if (executionSnap.exists) {
        const record = executionSnap.data() as unknown as FloExecutionRecord;
        // The expiry this acceptance replaces was already counted; take it back first.
        const base = lateAcceptance
          ? { ...record, proposal: { ...record.proposal, expired: Math.max(0, record.proposal.expired - 1) } }
          : record;
        tx.set(executionRef, { ...withProposalOutcome(base, outcome), updatedAt: now });
      }
      return 'counted' as const;
    });
  } catch {
    // Recorded outcomes are a quality signal; a failure here never affects the accepted step.
    return 'failed';
  }
}

// ---------------------------------------------------------------------------------------------------
// Access (Phase 7)
// ---------------------------------------------------------------------------------------------------

/** Append one line to the tamper-evident access history. Every admin view calls this. */
export async function logFloAccess(db: Firestore, input: AccessLogInput & { id?: string }): Promise<string> {
  const at = input.at ?? new Date().toISOString();
  const id = input.id ?? `access-${randomUUID()}`;
  try {
    await db.runTransaction(async tx => {
      const last = await tx.get(db.collection(FLO_COLLECTIONS.accessLog).orderBy('at', 'desc').limit(1));
      const prevHash = String(last.docs[0]?.data()?.entryHash ?? 'GENESIS');
      const entry = buildAccessLogEntry({ ...input, id, prevHash, at });
      tx.set(db.collection(FLO_COLLECTIONS.accessLog).doc(id), entry);
    });
    return id;
  } catch (err) {
    // A view must not proceed unlogged: the caller treats this as a failure.
    throw Object.assign(new Error('The access log could not be written'), { status: 503, code: 'ACCESS_LOG_UNAVAILABLE', cause: err });
  }
}

/**
 * Open a time-boxed, read-only emergency request. It starts *pending* and reveals nothing: a second,
 * different signed-in admin has to approve it (see `approveEmergencyGrant`). Nobody can name their own
 * approver, so one admin cannot manufacture the second signature. It never enables recording.
 */
export async function createEmergencyGrant(db: Firestore, input: EmergencyRequest & {
  actorUid: string; actorEmail: string;
}): Promise<EmergencyGrant> {
  const problems = emergencyRequestProblems({ ...input, userId: input.actorUid });
  if (problems.length) {
    throw Object.assign(new Error(problems.map(p => p.message).join(' ')), { status: 400, code: 'INVALID_EMERGENCY_REQUEST', problems });
  }
  const now = new Date();
  const id = `emergency-${randomUUID()}`;
  const grant: EmergencyGrant = {
    id, workspaceId: input.workspaceId, ...(input.resource ? { resource: input.resource } : {}),
    actorUid: input.actorUid, reason: input.reason as EmergencyReason, ticket: input.ticket.trim(),
    justification: input.justification.trim(), createdAt: now.toISOString(),
    // A placeholder window: the real one starts when the second admin approves.
    expiresAt: new Date(now.getTime() + input.minutes * 60_000).toISOString(), minutes: input.minutes,
    status: 'pending_approval', readOnly: true, exportsAllowed: false, mayEnableRecording: false, usedCount: 0,
  };
  await db.collection(FLO_COLLECTIONS.emergencyAccess).doc(id).set({ ...grant });
  await logFloAccess(db, {
    actorUid: input.actorUid, actorEmail: input.actorEmail, mode: 'emergency', action: 'create_emergency',
    workspaceId: input.workspaceId, grantId: id, purpose: `${input.ticket.trim()} (waiting for a second admin)`,
    ...(input.resource ? { resource: input.resource } : {}),
  });
  await writeServerAuditLog({
    workspaceId: input.workspaceId, uid: input.actorUid, email: input.actorEmail, action: 'flo.emergency_access_created',
    entityType: 'floQuality', entityId: id,
    details: { description: `Emergency Flo access requested for ${input.minutes} minutes; ticket ${input.ticket.trim()}`, before: null, after: { reason: input.reason, status: grant.status } },
  }, { db });
  return grant;
}

/**
 * The second signature. Only a signed-in admin who is *not* the requester can approve, and only their
 * own session supplies the identity — the requester never names the approver. Approval starts the
 * time-boxed window (`expiresAt` is recomputed from the approval moment) and is logged twice: the
 * hash-chained access history and the server audit log.
 */
export async function approveEmergencyGrant(db: Firestore, input: {
  id: string; approverUid: string; approverEmail: string;
}): Promise<EmergencyGrant> {
  const ref = db.collection(FLO_COLLECTIONS.emergencyAccess).doc(input.id);
  const snap = await ref.get();
  if (!snap.exists) throw Object.assign(new Error('Grant not found'), { status: 404, code: 'GRANT_NOT_FOUND' });
  const grant = snap.data() as unknown as EmergencyGrant;
  if (grant.actorUid === input.approverUid) {
    throw Object.assign(new Error('A second admin must approve this access.'), { status: 403, code: 'APPROVER_MUST_DIFFER' });
  }
  const state = emergencyState(grant);
  if (state === 'revoked') throw Object.assign(new Error('This grant was revoked'), { status: 409, code: 'GRANT_REVOKED' });
  if (state === 'expired') throw Object.assign(new Error('This grant has expired; open a new one'), { status: 409, code: 'GRANT_EXPIRED' });
  // Approving twice keeps the first approval (and its window) rather than extending access.
  if (state === 'active') return { ...grant, status: 'active' };
  const now = new Date();
  const approved = {
    ...grant,
    status: 'active' as const,
    approvedByUid: input.approverUid,
    approvedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + Number(grant.minutes ?? 0) * 60_000).toISOString(),
  };
  await ref.set(approved);
  await logFloAccess(db, {
    actorUid: input.approverUid, actorEmail: input.approverEmail, mode: 'emergency', action: 'approve_emergency',
    workspaceId: grant.workspaceId, grantId: input.id, purpose: `approved ${grant.ticket}`,
    ...(grant.resource ? { resource: grant.resource } : {}),
  });
  await writeServerAuditLog({
    workspaceId: grant.workspaceId, uid: input.approverUid, email: input.approverEmail, action: 'flo.emergency_access_approved',
    entityType: 'floQuality', entityId: input.id,
    details: { description: `Emergency Flo access approved for ${grant.minutes} minutes; ticket ${grant.ticket}`, before: null, after: { approvedByUid: input.approverUid } },
  }, { db });
  return approved;
}

export async function revokeEmergencyGrant(db: Firestore, input: {
  id: string; actorUid: string; actorEmail: string; reason?: string;
}): Promise<void> {
  const ref = db.collection(FLO_COLLECTIONS.emergencyAccess).doc(input.id);
  const snap = await ref.get();
  if (!snap.exists) throw Object.assign(new Error('Grant not found'), { status: 404 });
  const grant = snap.data() as unknown as EmergencyGrant;
  await ref.set({ status: 'revoked', revokedAt: new Date().toISOString(), revocationReason: input.reason ?? 'revoked by an admin', updatedAt: new Date().toISOString() }, { merge: true });
  await logFloAccess(db, {
    actorUid: input.actorUid, actorEmail: input.actorEmail, mode: 'emergency', action: 'revoke_emergency',
    workspaceId: grant.workspaceId, grantId: input.id, purpose: input.reason ?? 'revoked',
  });
}

export async function listEmergencyGrants(db: Firestore, workspaceId?: string): Promise<Array<Record<string, unknown>>> {
  const snap = workspaceId
    ? await db.collection(FLO_COLLECTIONS.emergencyAccess).where('workspaceId', '==', workspaceId).limit(200).get()
    : await db.collection(FLO_COLLECTIONS.emergencyAccess).limit(200).get();
  return snap.docs.map(doc => {
    const data = doc.data() as Record<string, unknown>;
    return { ...data, state: emergencyState(data as unknown as EmergencyGrant) };
  });
}

/**
 * The one way to read cleaned diagnostics (or, for a shared case, what the customer shared). Every call
 * writes an access-log line first; if that line cannot be written, the read does not happen.
 */
export async function readFloContent(db: Firestore, input: {
  actorUid: string; actorEmail: string; executionId: string; mode: 'emergency' | 'shared_case';
  grantId?: string; feedbackId?: string; purpose: string;
}): Promise<{ execution: FloExecutionRecord; diagnostics: FloDiagnostics | null; shared?: Record<string, unknown> }> {
  const snap = await db.collection(FLO_COLLECTIONS.executions).doc(input.executionId).get();
  const execution = snap.exists ? (snap.data() as unknown as FloExecutionRecord) : null;
  if (!execution) throw Object.assign(new Error('Execution not found'), { status: 404, code: 'EXECUTION_NOT_FOUND' });

  if (input.mode === 'emergency') {
    if (!input.grantId) throw Object.assign(new Error('An emergency grant is required'), { status: 403, code: 'GRANT_REQUIRED' });
    const snap = await db.collection(FLO_COLLECTIONS.emergencyAccess).doc(input.grantId).get();
    const grant = snap.data() as unknown as EmergencyGrant | undefined;
    // One authorization question, asked by the shared helper: workspace, state (pending/expired/revoked)
    // *and* the grant's own `resource`, so a grant scoped to one execution cannot read another.
    const decision = authorizeView({
      mode: 'emergency', workspaceId: execution.workspaceId, executionId: input.executionId,
      ...(snap.exists && grant ? { grant } : {}),
    });
    const forThisAdmin = Boolean(grant) && (input.actorUid === grant?.actorUid || input.actorUid === grant?.approvedByUid);
    if (!decision.allowed || !forThisAdmin) {
      await logFloAccess(db, {
        actorUid: input.actorUid, actorEmail: input.actorEmail, mode: 'emergency', action: 'emergency_read',
        workspaceId: execution.workspaceId, executionId: input.executionId, purpose: input.purpose, outcome: 'denied',
        ...(input.grantId ? { grantId: input.grantId } : {}),
      });
      const refusal = decision.reason === 'not_approved'
        ? { message: 'This emergency grant is waiting for a second admin to approve it', code: 'GRANT_PENDING_APPROVAL' }
        : decision.reason === 'wrong_resource'
          ? { message: 'This emergency grant is scoped to a different answer', code: 'GRANT_RESOURCE_MISMATCH' }
          : decision.reason === 'wrong_workspace'
            ? { message: 'This emergency grant is for another workspace', code: 'GRANT_INACTIVE' }
            : decision.reason === 'expired' || decision.reason === 'revoked'
              ? { message: 'This emergency grant is no longer active', code: 'GRANT_INACTIVE' }
              : { message: 'This emergency grant is not active for you', code: 'GRANT_INACTIVE' };
      throw Object.assign(new Error(refusal.message), { status: 403, code: refusal.code });
    }
    await logFloAccess(db, {
      actorUid: input.actorUid, actorEmail: input.actorEmail, mode: 'emergency', action: 'emergency_read',
      workspaceId: execution.workspaceId, executionId: input.executionId, grantId: input.grantId, purpose: input.purpose,
    });
    await snap.ref.set({ usedCount: Number(grant.usedCount ?? 0) + 1, lastUsedAt: new Date().toISOString(), updatedAt: new Date().toISOString() }, { merge: true });
    return { execution, diagnostics: execution.diagnostics ?? null };
  }

  // shared_case: only the content this customer chose to share with support, on this execution's case.
  let shared: Record<string, unknown> = {};
  if (input.feedbackId) {
    const feedback = await db.collection(FLO_COLLECTIONS.feedback).doc(input.feedbackId).get();
    const row = feedback.data() as Record<string, unknown> | undefined;
    if (!feedback.exists || !row || row.workspaceId !== execution.workspaceId || row.executionId !== input.executionId) {
      throw Object.assign(new Error('This case is not for that answer'), { status: 404, code: 'FEEDBACK_NOT_FOUND' });
    }
    shared = (row.shared ?? {}) as Record<string, unknown>;
  }
  await logFloAccess(db, {
    actorUid: input.actorUid, actorEmail: input.actorEmail, mode: 'shared_case', action: 'view_feedback',
    workspaceId: execution.workspaceId, executionId: input.executionId, purpose: input.purpose,
    ...(input.feedbackId ? { resource: input.feedbackId } : {}),
  });
  return { execution, diagnostics: null, shared };
}

export async function listAccessLog(db: Firestore, limit = 200): Promise<Array<Record<string, unknown>>> {
  // 501 is the most anyone asks for: a page of 500 plus the one entry before it, so the page can be
  // verified against its real predecessor instead of a genesis the log has long passed.
  const snap = await db.collection(FLO_COLLECTIONS.accessLog).orderBy('at', 'desc').limit(Math.min(501, Math.max(1, limit))).get();
  return snap.docs.map(doc => doc.data() as Record<string, unknown>);
}

// ---------------------------------------------------------------------------------------------------
// Books used by the cleaner: taken from the turn's own tool results, in memory only.
// ---------------------------------------------------------------------------------------------------

/** Re-exported for the routes' convenience. */
export { cleanTrace, isSensitiveField };
export type { FloExecutionRecord, FloSignal, ShareOptions, FloContentSharingPolicy, WorkspaceRole, FloTurnFacts, FloVersions, FloConsent };
export type { Transaction };
