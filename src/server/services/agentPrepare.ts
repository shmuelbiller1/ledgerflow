/**
 * #1470 E12 (docs/PLAN.md §21, level "Prepare"): an outside assistant uses Flo's own list of actions to prepare drafts.
 *
 * It finds an action by plain words, sees what the action needs, and sends up to 50 of them at once. They wait in one draft
 * per connection, marked with the app's name, until a person accepts, changes or drops each one. Nothing here records:
 * the drafts go through `reviewSandbox` `add-batch`, the same door Flo uses, with the live grant checked again inside it.
 *
 * Left out for an outside assistant, whatever the person's role allows: actions that need the person's second step, deleting
 * and removing, payroll and employees, closing or opening a month, and the settings of the books. The owner can keep a
 * connection to some kinds of work as well.
 */
import { personBehindGrant } from '../auth/requestUser';
import { randomUUID } from 'node:crypto';
import type express from 'express';
import { z } from 'zod';
import { FirestoreError, type Firestore } from '../db/firestore';
import { CommitOutcomeUnknown } from '../db/pg/sql';
import {
  AGENT_GRANTS_COLLECTION, AgentGrantRefused, agentRequestUser, assertAgentGrantUsable, requireAgentOperation,
  type AgentGrantContext, type AgentGrantRecord, type AgentPreparedDraft,
} from '../auth/agentGrant';
import { reviewSandbox, trySteps } from '../commands/sandboxReview';
import { isUnresolved } from '../commands/sandboxReviewPlan';
import { listOpenSandboxes, stepsOf, waitingDraftsInBooks, type StoredStep } from '../db/pg/sandboxReviewStore';
import { stepRisk } from '../commands/sandboxStepCommands';
import { CommandRefusal } from '../utils/commandExecutor';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { formatMoney } from '../../lib/moneyFormat';
import { draftEffectHash, partnerRecordingGroups, partnerRecordingLimit, recordedTodayCents, recordingDay, type PartnerRecordingMode } from './partnerRecording';
import { recordInRounds, recordInsideLimits, stepsInsideLimits, type RecordingAllowance, type RecordingHolder } from './recordingAlone';
import { CORRECTION_OWN_WORK_WAIT } from '../../lib/recordingRules';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { configuredAssistantWorldScope, draftableCommands, findAssistantCommands } from './agentOperations';
import { canonicalJson, chooseProposalSandbox, parseIdempotencyKey, requirePartnerWriter, sha256 } from './agentPartner';
import { cutLongNumbers } from './partnerRecordView';
import { learnedDifferences } from './rememberedDecisions';
import { consumePartnerDraft, releasePartnerDraft } from '../../areas/connect-ai/server/partnerDraftUsage';
import { tellWaiting } from './agentWaiting';
import { isSensitiveKey } from './sandboxTools';
import { personOnlyFor } from '../../areas/assistant/domain/personOnly';
import { findPartnerFile } from '../../areas/connect-ai/server';
import { fieldsOfKind, kindIn, neededByKind } from '../../areas/assistant/domain/recordKinds';
import type { PartnerDraftStep, PartnerDraftView, PartnerStatusView, PartnerTryOutView, PartnerWorkKind } from '../../lib/agentPartnerContract';

/** Every area an outside assistant may prepare, and the kind of work it is. An area that is not here is not for it. */
const KIND_OF_AREA = new Map<string, PartnerWorkKind>(Object.entries({
  invoice: 'sales', estimate: 'sales', customer: 'sales', crm: 'sales', creditnote: 'sales', rma: 'sales', warranty: 'sales', savedlist: 'sales',
  bill: 'purchases', vendor: 'purchases', vendorcredit: 'purchases', purchaseorder: 'purchases',
  payment: 'payments', loan: 'payments',
  reconciliations: 'bank', autorule: 'bank',
  journal: 'entries', journaltemplate: 'entries', chartaccount: 'entries', budget: 'entries', asset: 'entries', tag: 'entries', workspace: 'entries',
  inventory: 'stock', inventoryitem: 'stock',
  project: 'projects', time: 'projects', tasks: 'projects',
  record: 'details', document: 'details', entrylink: 'details', stages: 'details', alerts: 'details', watches: 'details',
}));
/** Labels are part of everyday work; every other setting of the books stays with its people. */
const PARTNER_SETTINGS = new Set(['workspace.dimensionnode', 'workspace.dimensionnodes']);
const PERSON_ONLY = new Set(['time.rates', 'savedlist.entityprofiles', 'savedlist.taxprofiles', 'savedlist.allocationrules']);

/** The work a generic record write actually changes. `record.save` is not a details-only door. */
const RECORD_COLLECTION_WORK: Readonly<Record<string, PartnerWorkKind>> = {
  purchaseOrders: 'purchases', estimates: 'sales', inventory: 'stock', projects: 'projects',
  loans: 'payments', assets: 'entries', taxRates: 'entries',
};

function recordSaveWorkKinds(input: unknown): readonly PartnerWorkKind[] | undefined {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
  const body = input as Record<string, unknown>;
  if (typeof body.collection !== 'string') return undefined;
  if (body.collection !== 'recurring') {
    const kind = RECORD_COLLECTION_WORK[body.collection];
    return kind ? [kind] : undefined;
  }
  const data = body.data && typeof body.data === 'object' && !Array.isArray(body.data)
    ? body.data as Record<string, unknown> : {};
  const kinds = new Set<PartnerWorkKind>();
  if (data.type === 'invoice' || data.type === 'estimate' || data.invoiceTemplate || data.estimateTemplate) kinds.add('sales');
  if (data.type === 'bill' || data.billTemplate) kinds.add('purchases');
  if (data.type === 'entry' || data.template) kinds.add('entries');
  return kinds.size ? [...kinds] : undefined;
}

/** The plain collection a word names when it is unambiguous, and the work kind that collection changes. */
function recordCollectionForWords(words: string): { collection: string; work: PartnerWorkKind } | undefined {
  const kind = kindIn(words);
  if (kind && kind !== 'recurring') {
    const work = RECORD_COLLECTION_WORK[kind];
    return work ? { collection: kind, work } : undefined;
  }
  if (/\b(estimates?|quotes?)\b/i.test(words)) return { collection: 'estimates', work: 'sales' };
  if (/\b(inventory|stock items?)\b/i.test(words)) return { collection: 'inventory', work: 'stock' };
  if (/\bprojects?\b/i.test(words)) return { collection: 'projects', work: 'projects' };
  return undefined;
}

/** A restricted connection may discover `record.save` only when the words name a collection its work allows. */
export function recordSaveDiscoveryAllowed(words: string, work?: readonly PartnerWorkKind[]): boolean {
  if (!work) return true;
  const recurring = kindIn(words) === 'recurring';
  if (recurring) {
    const kinds: PartnerWorkKind[] = [];
    if (/\b(invoices?|quotes?|estimates?)\b/i.test(words)) kinds.push('sales');
    if (/\bbills?\b/i.test(words)) kinds.push('purchases');
    if (/\b(entr(y|ies)|journals?)\b/i.test(words)) kinds.push('entries');
    return kinds.some(kind => work.includes(kind));
  }
  const found = recordCollectionForWords(words);
  return Boolean(found && work.includes(found.work));
}

/** Whether any plain record collection is within this connection's work at all. */
function recordSavePossible(work?: readonly PartnerWorkKind[]): boolean {
  if (!work) return true;
  return [...Object.values(RECORD_COLLECTION_WORK), 'sales', 'purchases', 'entries'].some(kind => work.includes(kind as PartnerWorkKind));
}

function recordSaveRefusal(input: unknown, work?: readonly PartnerWorkKind[]): string | null {
  if (!work) return null;
  const kinds = recordSaveWorkKinds(input);
  // With no input there is no safe collection to authorize. An unclear recurring template is
  // refused too: guessing “details” would let the body choose a more sensitive collection later.
  if (!kinds || kinds.some(kind => !work.includes(kind))) {
    return 'It would change records outside this connection’s permitted work.';
  }
  return null;
}

/**
 * TB-12 (#2086): the limits must hold on every route to the same effect, so they are read from the step's input too.
 *
 * A command's own name says most of what it does, and the two that say too little are here:
 *
 * - `journal.bulk` posts a batch of entries *and*, in the same call, imports bank statement lines and mutates one
 *   record. A connection kept away from bank work could import a whole statement through it, and a connection whose
 *   owner never allowed deleting could delete an invoice, a bill, an order, a project or a credit with it.
 * - an automation rule records nothing itself: it does the deleting later, on every entry it matches, and inside the
 *   owner's recording limits. A connection may prepare a rule, never one that deletes.
 *
 * The reason is the words a refusal says, so the app can tell the person which limit it hit; `null` means the step's
 * own input adds nothing to its name.
 */
export function partnerStepRefusal(command: string, input: unknown, work?: readonly PartnerWorkKind[]): string | null {
  if (command === 'record.save') return recordSaveRefusal(input, work);
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const body = input as Record<string, unknown>;
  if (command === 'journal.bulk') {
    const bankLines = body.bankLines;
    if (work && !work.includes('bank') && Array.isArray(bankLines) && bankLines.length > 0) {
      return 'It would import bank statement lines, and this connection is not kept for bank work.';
    }
    const mutation = body.entityMutation as { action?: unknown } | undefined;
    if (mutation?.action === 'delete') return 'It would delete a record, and a connection never deletes in the books.';
  }
  if (command === 'autorule.create' || command === 'autorule.update') {
    const rule = (body.rule ?? body.data) as { action?: { deleteTransaction?: unknown } } | undefined;
    if (rule?.action?.deleteTransaction === true) return 'It would make a rule that deletes entries, and a connection never deletes in the books.';
  }
  return null;
}

/**
 * TB-12: `journal.bulk` carries one kind of work in its name and can carry another in its body. A batch of bank
 * statement lines and nothing else is bank work, so a connection kept for the bank imports its statement through it;
 * the other way round — a connection of entries sending bank lines — is refused by `partnerStepRefusal` below.
 */
function bulkIsBankWork(command: string, input: unknown): boolean {
  if (command !== 'journal.bulk' || !input || typeof input !== 'object' || Array.isArray(input)) return false;
  const body = input as Record<string, unknown>;
  const lines = body.bankLines;
  const entries = body.entries ?? body.transactions;
  return Array.isArray(lines) && lines.length > 0 && !(Array.isArray(entries) && entries.length > 0) && !body.entityMutation;
}

/**
 * `work` is the owner's choice for this connection; without one it may prepare every kind. `input` is the step as the
 * app sent it, so a step whose own body reaches past its name (a bulk entry that imports or deletes, a rule that
 * deletes) is refused here, the same way on every route that prepares or records it.
 */
export function partnerMayPrepare(command: string, work?: readonly PartnerWorkKind[], input?: unknown): boolean {
  if (command === 'record.save') return recordSaveRefusal(input, work) === null && stepRisk(command) !== 'high';
  const [area] = command.split('.');
  const named = KIND_OF_AREA.get(area);
  const kind = named && work && !work.includes(named) && bulkIsBankWork(command, input) ? 'bank' : named;
  if (!kind || (work && !work.includes(kind)) || PERSON_ONLY.has(command)) return false;
  if (area === 'workspace' && !PARTNER_SETTINGS.has(command)) return false;
  if (/\.(delete|remove)$/.test(command)) return false;
  if (stepRisk(command) === 'high') return false;
  return partnerStepRefusal(command, input, work) === null;
}

/** Bank details, tax and identity numbers are entered by a person; the path of the first one found, or null. */
export function privateField(value: unknown, path = ''): string | null {
  if (!value || typeof value !== 'object') return null;
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    const at = path ? `${path}.${key}` : key;
    if (!Array.isArray(value) && isSensitiveKey(key) && inner !== null && inner !== undefined && inner !== '') return at;
    const found = privateField(inner, at);
    if (found) return found;
  }
  return null;
}

const BOOKS_KEY = /^(workspaceId|.+WorkspaceIds?)$/;

/** The path of the first id of other books inside an input, or null: a connection belongs to one set of books. */
export function otherBooks(value: unknown, workspaceId: string, path = ''): string | null {
  if (!value || typeof value !== 'object') return null;
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    const at = path ? `${path}.${key}` : key;
    if (!Array.isArray(value) && BOOKS_KEY.test(key) && inner !== undefined && inner !== null && [inner].flat().some(id => id !== workspaceId)) return at;
    const found = otherBooks(inner, workspaceId, at);
    if (found) return found;
  }
  return null;
}

/** Some records name the books they belong to. The connection already says which, so the assistant never has to. */
export function inOwnBooks(schema: z.ZodType, input: Record<string, unknown>, workspaceId: string): Record<string, unknown> {
  const parsed = schema.safeParse(input);
  if (parsed.success) return input;
  const missing = parsed.error.issues.filter(issue => issue.path.at(-1) === 'workspaceId');
  if (!missing.length) return input;
  const filled = structuredClone(input);
  for (const issue of missing) {
    let at: unknown = filled;
    for (const key of issue.path.slice(0, -1)) at = (at as Record<PropertyKey, unknown> | undefined)?.[key];
    if (at && typeof at === 'object' && (at as Record<string, unknown>).workspaceId === undefined) (at as Record<string, unknown>).workspaceId = workspaceId;
  }
  return filled;
}

/** What an action needs, without the books' own id, which the server fills in. */
export function withoutBooksId(value: unknown): unknown {
  if (Array.isArray(value)) return value.filter(row => row !== 'workspaceId').map(withoutBooksId);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'workspaceId').map(([key, inner]) => [key, withoutBooksId(inner)]));
}

/** What the books keep about a record themselves. An app that saw them in the list of fields would try to set them. */
const KEPT_BY_THE_BOOKS = new Set(['uid', 'posted', 'isLocked', 'lockedAt', 'reversalEventId', 'paymentToken', 'amountPaidCents', 'settledByRecordsCents', 'settledByRecordsBaseCents', 'approval']);
/** A schema without those fields; in `required` too. Only names of fields are looked at, never a field's own description. */
export function withoutKeptFields(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(withoutKeptFields);
  if (!schema || typeof schema !== 'object') return schema;
  return Object.fromEntries(Object.entries(schema).map(([key, inner]) => {
    if (key === 'required' && Array.isArray(inner)) return [key, inner.filter(name => !KEPT_BY_THE_BOOKS.has(String(name)))];
    if (key !== 'properties' || !inner || typeof inner !== 'object') return [key, withoutKeptFields(inner)];
    return [key, Object.fromEntries(Object.entries(inner).filter(([name]) => !KEPT_BY_THE_BOOKS.has(name)).map(([name, field]) => [name, withoutKeptFields(field)]))];
  }));
}

export const partnerFindInput = z.object({
  words: z.string().trim().min(1).max(200),
  limit: z.number().int().min(1).max(5).optional(),
}).strict();

export const partnerPrepareInput = z.object({
  steps: z.array(z.object({
    action: z.string().min(3).max(120),
    input: z.record(z.string(), z.unknown()),
  }).strict()).min(1).max(50),
  tryOut: z.boolean().optional(),
}).strict();
/** A try-out keeps nothing, so it is no proposal of the day. */
export const triesOut = (raw: unknown): boolean => (raw as { tryOut?: unknown } | null | undefined)?.tryOut === true;

function draftableFor(context: AgentGrantContext) {
  return draftableCommands(context.workspace, agentRequestUser(context), context.role);
}

function commandsFor(context: AgentGrantContext, words?: string) {
  return draftableFor(context).filter(command => {
    if (command.name === 'record.save' && words !== undefined) return recordSaveDiscoveryAllowed(words, context.grant.work);
    return partnerMayPrepare(command.name, context.grant.work);
  });
}

function availableCommandNames(context: AgentGrantContext, words?: string): string[] {
  return draftableFor(context).filter(command => command.name === 'record.save'
    ? (words !== undefined ? recordSaveDiscoveryAllowed(words, context.grant.work) : recordSavePossible(context.grant.work))
    : partnerMayPrepare(command.name, context.grant.work)).map(command => command.name);
}

/** Flo is LedgerFlow's own assistant; another one reads the same sentences about itself. */
const forAnyAssistant = (text: string): string => text.replace(/\bFlo(’s|'s)?\b/g, (_found, of) => (of ? 'an assistant’s' : 'an assistant'));

function pageLink(page: string): string {
  try { return `${getTrustedAppUrl()}/#${page}`; } catch { return `/#${page}`; }
}

/** `record.save` takes many kinds: the one the words are about with its fields, else what each kind needs. */
function withRecordFields(command: string, words: string, inputSchema: unknown): { inputSchema: unknown; neededByCollection?: Record<string, string[]> } {
  if (command !== 'record.save') return { inputSchema };
  const kind = kindIn(words), schema = inputSchema as { properties?: Record<string, Record<string, unknown>> };
  if (!kind) return { inputSchema, neededByCollection: neededByKind() };
  const { collection } = schema.properties ?? {};
  return { inputSchema: { ...schema, properties: { ...schema.properties, collection: { ...collection, description: `${kind} for what you asked; data below is what it takes` }, data: fieldsOfKind(kind) } }, neededByCollection: { [kind]: neededByKind()[kind]! } };
}

export const partnerActionNames = (context: AgentGrantContext): string[] => commandsFor(context).map(command => command.name);

export function partnerFindAction(context: AgentGrantContext, raw: unknown): { actions: Array<{ action: string; description: string; inputSchema: unknown; neededByCollection?: Record<string, string[]> }>; available?: string[]; next?: string; doneByAPerson?: { what: string; page: string; instead?: string }; notInLedgerFlow?: { what: string; instead?: string } } {
  requireAgentOperation(context, 'drafts.prepare');
  if (configuredAssistantWorldScope(context.workspace)) {
    throw new AgentGrantRefused('The owner keeps assistants to one company of these books, so drafting is not available.', 403, 'ASSISTANT_WORLD_SCOPE');
  }
  const parsed = partnerFindInput.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Say in a few words what to do', 400, 'INVALID_INPUT', parsed.error.issues);
  const commands = commandsFor(context, parsed.data.words);
  const own = personOnlyFor(parsed.data.words);
  // beside the actions, never instead of them: the words may still mean something an app can prepare
  const person = own?.notHere ? { notInLedgerFlow: { what: `${own.what} are not kept here.`, ...(own.instead ? { instead: own.instead } : {}) } } : own ? { doneByAPerson: { what: `${own.what} is not something an app can do or prepare: a person does it, on the page below.`, page: pageLink(own.page), ...(own.instead ? { instead: own.instead } : {}) } } : {};
  const matches = findAssistantCommands(commands, parsed.data.words, parsed.data.limit ?? 3);
  // An empty answer reads as "this cannot be done": say what there is, so the app can ask again by name.
  if (!matches.length) return { actions: [], available: availableCommandNames(context, parsed.data.words), next: 'No action fits these words. Ask again with only the thing and what to do with it, such as "create invoice" or "undo entry", or with a name from available.', ...person };
  return {
    ...person,
    actions: matches.map(({ command }) => {
      const found = commands.find(row => row.name === command)!;
      const { sentence, example, refusals } = found.describe;
      return {
        action: command,
        description: forAnyAssistant([sentence, `Example input: ${JSON.stringify(withoutBooksId(example))}`, ...refusals.map(row => `${row.code}: ${row.when} ${row.next}`)].join('\n')),
        ...withRecordFields(command, parsed.data.words, withoutKeptFields(withoutBooksId(z.toJSONSchema(found.input, { io: 'input', unrepresentable: 'any' })))),
      };
    }),
  };
}

const DRAFTS_KEPT = 100;
const NEEDS_RECHECK_REASON = 'The books changed since this step was prepared. Check it before accepting.';
const NO_CURRENCY_NOTE = 'amounts are in minor units; the books have no currency set';

export interface PartnerStepViewOptions {
  currency?: string;
  accountNames?: ReadonlyMap<string, string>;
  /** Posting lines reveal books data, so a grant without `books.read` gets none of them. */
  showPostingLines?: boolean;
}

/** A waiting step as the person sees it: plain title, lines, and the posting lines it would make. */
export const stepView = (step: StoredStep, options: PartnerStepViewOptions = {}): PartnerDraftStep => {
  const accounts = Array.isArray(step.preview.accounts) ? step.preview.accounts : [];
  const postingLines = options.showPostingLines === false ? [] : accounts.flatMap(account => {
    const accountId = typeof account?.accountId === 'string' ? account.accountId : '';
    const cents = account?.amountCents;
    if (!accountId || typeof cents !== 'number' || !Number.isFinite(cents)) return [];
    const name = options.accountNames?.get(accountId) || accountId;
    // The line amount is in the entry's own currency; printing it in the books' currency shows the wrong figure.
    const lineCurrency = typeof account?.currency === 'string' && account.currency.trim() ? account.currency.trim() : options.currency;
    const amount = lineCurrency ? formatMoney(cents, lineCurrency) : `${cents} (${NO_CURRENCY_NOTE})`;
    return [`${name}: ${amount}`];
  });
  const reason = step.failureReason ?? (step.state === 'needs-recheck' ? NEEDS_RECHECK_REASON : undefined);
  return {
    stepId: step.id, action: step.command, title: cutLongNumbers(step.preview.title), lines: [...(step.preview.lines ?? []), ...postingLines].map(cutLongNumbers),
    status: isUnresolved(step) ? (step.state === 'pending' ? 'awaiting_person_review' : step.state === 'needs-recheck' ? 'needs_recheck' : step.preview.closedMonth ? 'closed_month' : 'failed') : step.state,
    ...(reason ? { reason: cutLongNumbers(reason) } : {}),
    ...(step.preview.beforePerson || step.preview.changedByPerson ? { changedByPerson: true as const } : {}),
  };
};

/** A closed or expired draft has no overlay to read; its old link must still show live names. */
async function draftSandboxIsActive(db: Firestore, context: AgentGrantContext, sandboxId: string): Promise<boolean> {
  const runner = (db as unknown as { pool?: { query?: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> } }).pool;
  if (!runner || typeof runner.query !== 'function') return false;
  try {
    const open = await listOpenSandboxes(runner as never, context.workspaceId, context.personId);
    if (open.some(row => row.id === sandboxId)) return true;
    // A simple test double can answer every query with the same rows; only a well-formed empty
    // or different open-sandbox list rules the overlay out.
    if (open.some(row => typeof row.expiresAt !== 'string')) return true;
    return false;
  } catch {
    return false;
  }
}

/** Account names are books data: shown to a caller that may read the books, else the step keeps the id it has. */
async function partnerAccountNames(db: Firestore, context: AgentGrantContext, sandboxId?: string): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (!context.operations.includes('books.read')) return names;
  const addChart = async (source: Firestore) => {
    const chart = await source.collection('chartAccounts').where('workspaceId', '==', context.workspaceId).get();
    for (const row of chart.docs) {
      const name = row.data()?.name;
      if (typeof name === 'string' && name.trim()) names.set(row.id, cutLongNumbers(name));
    }
  };
  await addChart(db);
  // A draft may add its own accounts before a step uses them: read the draft's chart too, but
  // only while that draft is active. A closed/expired sandbox must fall back to the live names.
  if (sandboxId && !db.sandboxId && typeof db.forSandbox === 'function' && await draftSandboxIsActive(db, context, sandboxId)) {
    try {
      const draftDb = db.forSandbox(sandboxId);
      if (draftDb !== db) await addChart(draftDb);
    } catch {
      // The sandbox closed between the check and the read: the live names already collected stay.
    }
  }
  return names;
}

async function stepsView(db: Firestore, context: AgentGrantContext, steps: StoredStep[], stripStatus = false, sandboxId?: string): Promise<Array<PartnerDraftStep | Omit<PartnerDraftStep, 'stepId' | 'status'>>> {
  const currency = bookCurrencyFrom(context.workspace);
  const mayReadBooks = context.operations.includes('books.read');
  const accountNames = mayReadBooks ? await partnerAccountNames(db, context, sandboxId) : new Map<string, string>();
  return steps.map(step => {
    const view = stepView(step, { currency, accountNames, showPostingLines: mayReadBooks });
    if (!stripStatus) return view;
    const { stepId: _id, status: _status, ...tried } = view;
    return tried;
  });
}

/** A link that works outside the app and opens exactly this work: the person may read it in their assistant. */
function reviewLink(workspaceId: string, draft: Pick<AgentPreparedDraft, 'id' | 'sandboxId'>): string {
  const path = `/?${new URLSearchParams({ sandboxId: draft.sandboxId, workspaceId, draft: draft.id })}#sandbox-review`;
  try { return `${getTrustedAppUrl()}${path}`; } catch { return path; }
}

const stepsOfDraft = async (db: Firestore, draft: Pick<AgentPreparedDraft, 'id' | 'sandboxId'>) =>
  (await stepsOf(db.pool, draft.sandboxId)).filter(step => step.preview.submittedDraft === draft.id);

async function draftView(db: Firestore, context: AgentGrantContext, draft: AgentPreparedDraft, steps: StoredStep[], created: boolean): Promise<PartnerDraftView> {
  const recordedCount = steps.filter(step => step.state === 'accepted').length;
  return {
    draftId: draft.id, sandboxId: draft.sandboxId, reviewUrl: reviewLink(context.workspaceId, draft), created,
    recorded: steps.length > 0 && recordedCount === steps.length, recordedCount,
    revision: draft.effectHash ?? draftEffectHash(draft.id, steps), steps: await stepsView(db, context, steps, false, draft.sandboxId) as PartnerDraftStep[],
  };
}

/** Keeps the exact effect the app showed the person, so a change in between is noticed at record time. */
async function rememberEffect(db: Firestore, context: AgentGrantContext, draft: AgentPreparedDraft, effectHash: string): Promise<AgentPreparedDraft> {
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  let kept: AgentPreparedDraft = { ...draft, effectHash };
  await db.runTransaction(async tx => {
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId) return;
    const rows = grant.drafts ?? [];
    const found = rows.find(row => row.id === draft.id);
    if (!found) return;
    kept = { ...found, effectHash };
    tx.set(ref, { ...grant, drafts: rows.map(row => (row.id === draft.id ? kept : row)) }, { merge: false });
  });
  return kept;
}

/** What this connection may record in one mode, or null when that is off. The grant row holds the switch, the kinds and the day's total. */
function grantRecordingHolder(db: Firestore, context: AgentGrantContext, live: AgentGrantRecord, sandboxId: string, mode: PartnerRecordingMode, now: number): RecordingHolder | null {
  const home = bookCurrencyFrom(context.workspace) ?? '';
  const allowance = (grant: AgentGrantRecord, books: Record<string, unknown> = context.workspace): RecordingAllowance | null => {
    const limit = partnerRecordingLimit(grant, mode, books);
    if (!limit || !home || !grant.operations.includes('drafts.prepare') || !grant.operations.includes('drafts.record')) return null;
    return { limit, groups: partnerRecordingGroups(grant), spentToday: recordedTodayCents(grant, now) };
  };
  const allowed = allowance(live);
  if (!allowed) return null;
  let locked = live;
  return {
    ...allowed, workspaceId: context.workspaceId, workspace: context.workspace, sandboxId, home, request: personBehindGrant(live),
    marks: { via: 'app_record', app: live.clientName, appId: live.id, through: live.clientName, switchedOnBy: allowed.limit.byUid,
      ...(mode === 'record_alone' ? { recordedAlone: true } : {}) },
    async readAgain(runner) {
      const { rows } = await runner.query<{ data: AgentGrantRecord }>(`select data from ${db.tableSource('agentGrants')} where id = $1 for update`, [live.id]);
      const fresh = rows[0]?.data;
      if (!fresh || fresh.workspaceId !== context.workspaceId || fresh.revokedAt || fresh.status !== 'active'
        || Date.parse(fresh.expiresAt) <= now || fresh.tokenVersion !== live.tokenVersion) {
        throw new AgentGrantRefused('This grant is no longer active', 401, 'AGENT_GRANT_REVOKED');
      }
      locked = fresh;
      // the owner may have stopped everything since this request began; the lock makes a stop pressed now wait for this save
      const books = await runner.query<{ data: Record<string, unknown> }>(`select data from ${db.tableSource('workspaces')} where id = $1 for share`, [context.workspaceId]);
      return books.rows[0] ? allowance(fresh, books.rows[0].data) : null;
    },
    async addToDay(runner, cents) {
      const next: AgentGrantRecord = { ...locked, recordingDaily: { day: recordingDay(now), acceptedCents: recordedTodayCents(locked, now) + cents } };
      await runner.query(`update ${db.tableSource('agentGrants')} set data = $2::jsonb where id = $1`, [locked.id, JSON.stringify(next)]);
    },
  };
}

/**
 * Keep which draft an idempotency key belongs to before anything is drafted, so an answer lost on the way is found again.
 * The steps carry the draft's id, and the review service adds a draft id only once, also when two copies of a request race.
 */
/** A prepare that failed leaves no empty draft in the grant. */
async function releaseDraft(db: Firestore, context: AgentGrantContext, draftId: string): Promise<void> {
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  await db.runTransaction(async tx => {
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId) return;
    const rows = grant.drafts ?? [];
    if (!rows.some(row => row.id === draftId)) return;
    tx.set(ref, { ...grant, drafts: rows.filter(row => row.id !== draftId) }, { merge: false });
  });
}

async function reserveDraft(db: Firestore, context: AgentGrantContext, draft: AgentPreparedDraft): Promise<AgentPreparedDraft> {
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(context.grant.id);
  let kept = draft;
  await db.runTransaction(async tx => {
    kept = draft;
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== context.workspaceId) throw new AgentGrantRefused('This grant no longer exists', 401, 'AGENT_GRANT_NOT_FOUND');
    const rows = grant.drafts ?? [];
    const found = rows.find(row => row.id === draft.id);
    if (found && found.requestHash !== draft.requestHash) {
      throw new AgentGrantRefused('That Idempotency-Key was already used with different steps', 409, 'IDEMPOTENCY_CONFLICT');
    }
    if (found && found.sandboxId === draft.sandboxId) { kept = found; return; }
    kept = found ? { ...found, sandboxId: draft.sandboxId } : draft;
    tx.set(ref, { ...grant, drafts: [...rows.filter(row => row.id !== draft.id), kept].slice(-DRAFTS_KEPT) }, { merge: false });
  });
  return kept;
}

/** Every `accountId` in the steps is an account of these books, or one an earlier step makes. A line on an account that is not there would land on the usual one without a word. */
async function accountsOfSteps(db: Firestore, context: AgentGrantContext, steps: ReadonlyArray<{ action: string; input: Record<string, unknown> }>): Promise<void> {
  const { workspaceId } = context;
  const made = new Set<string>(), used: Array<{ step: number; accountId: string; number?: true }> = [];
  const madeBy = (action: string, input: unknown): void => {
    if (action.startsWith('chartaccount.')) for (const [, id] of JSON.stringify(input ?? null).matchAll(/"id":"([^"]+)"/g)) made.add(id);
  };
  steps.forEach((step, index) => {
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(walk);
      if (!value || typeof value !== 'object') return;
      for (const [key, inner] of Object.entries(value)) {
        if (key === 'accountId' && (typeof inner === 'number' || (typeof inner === 'string' && inner.trim()))) used.push({ step: index, accountId: String(inner).trim(), ...(typeof inner === 'number' ? { number: true } : {}) });
        else walk(inner);
      }
    };
    madeBy(step.action, step.input);
    walk(step.input);
  });
  const isThere = async (id: string): Promise<boolean> => {
    if (id.includes('/')) return false;
    const row = (await db.collection('chartAccounts').doc(id).get()).data();
    return row?.workspaceId === workspaceId && !row.isArchived;
  };
  const unknown = async () => {
    const ids = [...new Set(used.filter(row => !row.number).map(row => row.accountId))].filter(id => !made.has(id));
    const found = new Map(await Promise.all(ids.map(async id => [id, await isThere(id)] as const)));
    // a number is never the id of an account, though it may be its number in the chart
    return used.find(row => row.number || found.get(row.accountId) === false);
  };
  let missing = await unknown();
  if (!missing) return;
  // an account that waits for the person's approval in an open draft is as good: both are decided there
  for (const open of await listOpenSandboxes(db.pool, workspaceId, context.personId)) for (const step of await stepsOf(db.pool, open.id)) madeBy(step.command, step.input);
  missing = await unknown();
  if (!missing) return;
  const { number: _number, ...wrong } = missing;
  // names of accounts are told only to a connection that may read them all, and matched as it sees them
  const mayRead = context.operations.includes('books.read') && configuredAssistantWorldScope(context.workspace) === undefined;
  const said = missing.accountId.toLowerCase();
  const didYouMean = !mayRead ? [] : (await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get()).docs
    .map(doc => { const row = doc.data() as { code?: unknown; name?: unknown; isArchived?: unknown }; return { id: doc.id, name: cutLongNumbers(String(row.name ?? '')), code: cutLongNumbers(String(row.code ?? '')), gone: Boolean(row.isArchived) }; })
    .filter(row => !row.gone && (row.code.toLowerCase() === said || (said.length > 2 && row.name.toLowerCase().includes(said))))
    .slice(0, 3).map(({ id, name, code }) => ({ id, name, ...(code ? { code } : {}) }));
  throw new AgentGrantRefused('That account is not in these books. Read chartAccounts and send the id of the account.', 422, 'ACCOUNT_NOT_FOUND', { ...wrong, ...(didYouMean.length ? { didYouMean } : {}) });
}

/** Every `vendorId` in the steps is a vendor of these books, or one an earlier step makes. */
export async function vendorsOfSteps(db: Firestore, context: AgentGrantContext, steps: ReadonlyArray<{ action: string; input: Record<string, unknown> }>): Promise<void> {
  const { workspaceId } = context;
  const made = new Set<string>(), used: Array<{ step: number; field: string; vendorId: string; action: string; named: boolean }> = [];
  const namedVendorSteps = new Set<number>();
  const madeBy = (action: string, input: unknown): void => {
    const id = objectOf(objectOf(input)?.vendor)?.id;
    if (action === 'vendor.create' && typeof id === 'string' && id.trim()) made.add(id.trim());
  };
  steps.forEach((step, index) => {
    const walk = (value: unknown, path: string): void => {
      if (Array.isArray(value)) { value.forEach((inner, i) => walk(inner, `${path}[${i}]`)); return; }
      if (!value || typeof value !== 'object') return;
      for (const [key, inner] of Object.entries(value)) {
        const at = path ? `${path}.${key}` : key;
        if (key === 'vendorName' && typeof inner === 'string' && inner.trim()) namedVendorSteps.add(index);
        if (key === 'vendorId' && typeof inner === 'string' && inner.trim()) used.push({ step: index, field: at, vendorId: inner.trim(), action: step.action, named: false });
        else walk(inner, at);
      }
    };
    madeBy(step.action, step.input);
    walk(step.input, '');
  });
  // a bill draft may name the vendor from the paper before that vendor is saved; a vendor credit must name one of these books
  const mustExist = (row: { step: number; action: string }) => !(row.action === 'bill.create' && namedVendorSteps.has(row.step));
  const isThere = async (id: string): Promise<boolean> => {
    if (id.includes('/')) return false;
    const row = (await db.collection('vendors').doc(id).get()).data();
    return row?.workspaceId === workspaceId;
  };
  const unknown = async () => {
    const ids = [...new Set(used.filter(mustExist).map(row => row.vendorId))].filter(id => !made.has(id));
    const found = new Map(await Promise.all(ids.map(async id => [id, await isThere(id)] as const)));
    return used.find(row => mustExist(row) && found.get(row.vendorId) === false);
  };
  let missing = await unknown();
  if (!missing) return;
  for (const open of await listOpenSandboxes(db.pool, workspaceId, context.personId)) for (const step of await stepsOf(db.pool, open.id)) madeBy(step.command, step.input);
  missing = await unknown();
  if (!missing) return;
  throw new AgentGrantRefused('That vendor is not in these books. Read vendors and send the id of a vendor.', 422, 'VENDOR_NOT_FOUND', missing);
}

function objectOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Every `fileNumber` in the steps names a file handed in to these books through a connected app; a bill, invoice or other draft can name it. */
async function filesOfSteps(db: Firestore, context: AgentGrantContext, steps: ReadonlyArray<{ action: string; input: Record<string, unknown> }>): Promise<void> {
  const wanted = new Map<string, { step: number; field: string }>();
  steps.forEach((step, index) => {
    const walk = (value: unknown, path: string): void => {
      if (Array.isArray(value)) { value.forEach((inner, i) => walk(inner, `${path}[${i}]`)); return; }
      if (!value || typeof value !== 'object') return;
      for (const [key, inner] of Object.entries(value)) {
        const at = path ? `${path}.${key}` : key;
        if ((key === 'fileNumber' || key === 'evidenceFileNumber') && typeof inner === 'string' && inner.trim() && !wanted.has(inner.trim())) {
          wanted.set(inner.trim(), { step: index, field: at });
        } else walk(inner, at);
      }
    };
    walk(step.input, '');
  });
  for (const [fileNumber, where] of wanted) {
    try {
      await findPartnerFile(db, context, fileNumber);
    } catch (error) {
      if (error instanceof AgentGrantRefused) {
        throw new AgentGrantRefused(error.message, 422, 'INVALID_INPUT', { step: where.step, field: where.field, fileNumber });
      }
      throw error;
    }
  }
}

/**
 * SF-15: a learned account is books data. It is only for a caller allowed to read the books; a caller that may
 * only prepare gets the same steps without `suggestions`, never an account name from these books.
 */
async function withLearned<T extends object>(db: Firestore, context: AgentGrantContext, steps: StoredStep[], views: T[]): Promise<T[]> {
  if (!context.operations.includes('books.read')) return views;
  const learned = await Promise.all(steps.map(step => (isUnresolved(step) ? learnedDifferences(db, context.workspaceId, step.command, step.input) : [])));
  return views.map((view, index) => (learned[index]?.length
    ? { ...view, suggestions: learned[index].map(row => ({ field: row.field, value: row.value, name: cutLongNumbers(row.valueName), from: row.label, cases: row.cases })) } : view));
}

/**
 * A bill or invoice draft may name a handed-in file as `fileNumber` on the document or its metadata.
 * Carry it in `metadata.evidenceFileNumber` so the command can link the file to the saved document.
 */
function stepsWithHandedInFiles(steps: ReadonlyArray<{ action: string; input: Record<string, unknown> }>): typeof steps {
  return steps.map(step => {
    if (step.action !== 'bill.create' && step.action !== 'invoice.create') return step;
    const field = step.action === 'bill.create' ? 'bill' : 'invoice';
    const input = step.input && typeof step.input === 'object' && !Array.isArray(step.input) ? step.input as Record<string, unknown> : undefined;
    const document = input?.[field] && typeof input[field] === 'object' && !Array.isArray(input[field]) ? input[field] as Record<string, unknown> : undefined;
    if (!input || !document) return step;
    const metadata = document.metadata && typeof document.metadata === 'object' && !Array.isArray(document.metadata)
      ? document.metadata as Record<string, unknown> : {};
    const first = (...values: unknown[]) => values.find((value): value is string => typeof value === 'string' && value.trim().length > 0)?.trim();
    const fileNumber = first(metadata.fileNumber, document.fileNumber, input.fileNumber);
    if (!fileNumber) return step;
    const { fileNumber: _documentFile, ...documentRest } = document;
    const { fileNumber: _metadataFile, ...metadataRest } = metadata;
    const { fileNumber: _inputFile, ...inputRest } = input;
    const evidenceFileNumber = first(metadataRest.evidenceFileNumber) ?? fileNumber;
    return {
      ...step,
      input: {
        ...inputRest,
        [field]: { ...documentRest, metadata: { ...metadataRest, evidenceFileNumber } },
      },
    };
  });
}

export async function partnerPrepareDrafts(db: Firestore, context: AgentGrantContext, raw: unknown, idempotencyKeyHeader: unknown, now = Date.now()): Promise<PartnerDraftView | PartnerTryOutView> {
  requireAgentOperation(context, 'drafts.prepare');
  requirePartnerWriter(context, 'This person’s role cannot prepare drafts');
  if (configuredAssistantWorldScope(context.workspace)) {
    const message = triesOut(raw)
      ? 'The owner keeps assistants to one company of these books, so draft previews are not available.'
      : 'The owner keeps assistants to one company of these books, so drafting is not available.';
    throw new AgentGrantRefused(message, 403, 'ASSISTANT_WORLD_SCOPE');
  }
  const parsed = partnerPrepareInput.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Give 1 to 50 steps, each with an action and its input', 400, 'INVALID_INPUT', parsed.error.issues);
  const tryOut = triesOut(parsed.data), { steps: sent } = parsed.data;
  const key = tryOut ? '' : parseIdempotencyKey(idempotencyKeyHeader);
  const allowed = new Map<string, z.ZodType>(commandsFor(context).map(command => [command.name, command.input]));
  // TB-12: a step whose body is another kind of work (`journal.bulk` importing statement lines) is judged by the body
  const schemas = new Map<string, z.ZodType>(draftableFor(context).map(command => [command.name, command.input]));
  const mayPrepare = (step: { action: string; input: unknown }) => allowed.has(step.action)
    || (schemas.has(step.action) && partnerMayPrepare(step.action, context.grant.work, step.input));
  parsed.data.steps.forEach((step, index) => {
    if (!mayPrepare(step)) throw new AgentGrantRefused(`This connection cannot prepare ${step.action}. Find an action it can prepare first.`, 403, 'OPERATION_NOT_GRANTED', { step: index, action: step.action });
    const beyond = partnerStepRefusal(step.action, step.input, context.grant.work);
    if (beyond) throw new AgentGrantRefused(beyond, 403, 'OPERATION_NOT_GRANTED', { step: index, action: step.action });
    const field = privateField(step.input);
    if (field) throw new AgentGrantRefused('Bank details and tax or identity numbers are entered by a person in the books. Leave them out.', 422, 'INVALID_INPUT', { step: index, field });
    const books = otherBooks(step.input, context.workspaceId);
    if (books) throw new AgentGrantRefused('This connection works in one set of books only. Leave the id of the books out.', 422, 'INVALID_INPUT', { step: index, field: books });
  });
  const live = await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  const preparedSteps = stepsWithHandedInFiles(sent);
  const batch = (draftId: string) => ({ kind: 'add-batch' as const, steps: preparedSteps.map(step => ({ command: step.action, input: inOwnBooks(schemas.get(step.action)!, step.input, context.workspaceId) })), draftId });
  const asRefusal = (error: unknown): unknown => (error instanceof CommandRefusal ? new AgentGrantRefused(cutLongNumbers(error.message), error.status, error.code || 'INVALID_INPUT', error.details) : error);
  const grantRequest = { user: agentRequestUser(context), headers: {} } as unknown as express.Request;
  if (tryOut) {
    await vendorsOfSteps(db, context, sent);
    await filesOfSteps(db, context, sent);
    await accountsOfSteps(db, context, sent);
    // TB-26: a try-out reads the saved books only. A draft that waits for review is not posted work, so it never
    // shares the open draft's overlay (a waiting stock revaluation must not look like the item's posted cost).
    const tried = await trySteps(grantRequest, { workspaceId: context.workspaceId, sandboxId: randomUUID() }, batch(`try_${randomUUID()}`), db).catch(error => { throw asRefusal(error); });
    // A try-out rolls its sandbox back, so there is no draft chart left to read after the steps run.
    return { triedOut: true, steps: await withLearned(db, context, tried, await stepsView(db, context, tried, true)) };
  }
  const at = new Date(now).toISOString();
  const id = `dr_${sha256(`${context.workspaceId}\u001f${context.grant.id}\u001f${key}`).slice(0, 40)}`;
  const requestHash = sha256(canonicalJson({ steps: sent }));
  const earlier = (live.drafts ?? []).find(row => row.id === id);
  if (earlier) {
    if (earlier.requestHash !== requestHash) throw new AgentGrantRefused('That Idempotency-Key was already used with different steps', 409, 'IDEMPOTENCY_CONFLICT');
    const steps = await stepsOfDraft(db, earlier);
    if (steps.length) {
      // the steps are saved, so the store counts this draft itself: a place left behind by a failure between the two
      // is given back here, or a replay would leave the books counting one draft twice until it lapsed (codex review)
      await releasePartnerDraft(db, { workspaceId: context.workspaceId, draftId: id });
      return draftView(db, context, earlier, steps, false);
    }
  }
  // after the look for the same work sent before: that one is answered as it stands
  await vendorsOfSteps(db, context, sent);
  await filesOfSteps(db, context, sent);
  await accountsOfSteps(db, context, sent);
  const open = earlier && (await listOpenSandboxes(db.pool, context.workspaceId, context.personId)).some(row => row.id === earlier.sandboxId);
  const sandboxId = open ? earlier.sandboxId : await chooseProposalSandbox(db, context, live, personBehindGrant(live), at);
  // TB-18 (#2086): the draft limits of these books, shared by every connection, spent only by a draft that is really
  // new (a replay of the same work is answered above without taking a place). The count is the books' own, not this
  // app's, and the queue that waits for a person is asked first: that is what the review pause is measured by.
  // the draft's own id (books, connection and Idempotency-Key): a retry of this draft takes no second place, so a
  // failure after the charge and before the steps are saved cannot spend the allowance twice
  const waiting = await waitingDraftsInBooks(db.pool, context.workspaceId);
  await consumePartnerDraft(db, { workspaceId: context.workspaceId, waiting, now, draftId: id });
  const draft = await reserveDraft(db, context, { id, requestHash, sandboxId, createdAt: earlier?.createdAt ?? at });
  let steps: StoredStep[];
  try {
    const review = await reviewSandbox(grantRequest, { workspaceId: context.workspaceId, sandboxId }, batch(id), db);
    steps = (review.steps as StoredStep[]).filter(step => step.preview.submittedDraft === id);
  } catch (error) {
    // A commit whose answer was lost may have saved the steps: keep the draft reservation and request hash then.
    const unknownOutcome = error instanceof CommitOutcomeUnknown
      || (error instanceof FirestoreError && error.cause instanceof CommitOutcomeUnknown);
    if (!unknownOutcome) await releaseDraft(db, context, id);
    throw asRefusal(error);
  }
  // the steps are saved, so the store counts this draft in the queue itself: its reservation is given back
  await releasePartnerDraft(db, { workspaceId: context.workspaceId, draftId: id });
  const preparedEffect = draftEffectHash(id, steps);
  let keptDraft = await rememberEffect(db, context, draft, preparedEffect);
  // E14: record alone inside the owner's limits. Anything outside them, or any doubt, waits as a draft.
  const holder = grantRecordingHolder(db, context, live, sandboxId, 'record_alone', now);
  if (holder && steps.some(isUnresolved)) {
    try {
      const fresh = await reviewSandbox(holder.request, { workspaceId: context.workspaceId, sandboxId }, { kind: 'review' }, db);
      const freshSteps = fresh.steps.filter(step => step.preview.submittedDraft === id);
      if (draftEffectHash(id, freshSteps) !== preparedEffect) {
        throw new AgentGrantRefused('The prepared work changed since it was shown. Show it again before recording.', 409, 'DRAFT_CHANGED');
      }
      const { recorded } = await recordInRounds(db, holder, fresh, step => step.preview.submittedDraft === id, now);
      if (recorded.length) {
        steps = await stepsOfDraft(db, keptDraft);
        keptDraft = await rememberEffect(db, context, keptDraft, draftEffectHash(id, steps));
      }
    } catch (error) {
      // Switched off, limit lowered or work changed meanwhile: it simply waits as a draft.
      if (!(error instanceof AgentGrantRefused) && !(error instanceof CommandRefusal)) throw error;
      steps = await stepsOfDraft(db, keptDraft);
      keptDraft = await rememberEffect(db, context, keptDraft, draftEffectHash(id, steps));
    }
  }
  if (steps.some(isUnresolved)) await tellWaiting(db, live, context.workspace, {
    title: `${live.clientName} prepared work for you to check`,
    message: steps.some(step => step.preview.closedMonth) ? 'Nothing is recorded until you accept it. A closed month is part of it: only you can open that month.' : 'Nothing is recorded until you accept it.',
    recordId: sandboxId,
  }, now);
  const view = await draftView(db, context, keptDraft, steps, true);
  return { ...view, steps: await withLearned(db, context, steps, view.steps) };
}

export const partnerRecordInput = z.object({ revision: z.string().trim().min(1).max(200) }).strict();

/**
 * E16 (docs/PLAN.md §22): record what the person approved on the outside app's screen, in two steps. The app sends the
 * draft id and the exact effect it showed; if anything changed in between, it is refused with the current effect to show
 * again. Work outside the owner's limits waits as a draft and the app gets the link. The entries are marked through the
 * connection, never as a person's approval.
 */
export async function partnerRecordDraft(db: Firestore, context: AgentGrantContext, draftIdRaw: unknown, raw: unknown, now = Date.now()): Promise<PartnerDraftView> {
  requireAgentOperation(context, 'drafts.record');
  requirePartnerWriter(context, 'This person’s role cannot record work');
  if (configuredAssistantWorldScope(context.workspace)) {
    throw new AgentGrantRefused('The owner keeps assistants to one company of these books, so recording without a person is not available.', 403, 'ASSISTANT_WORLD_SCOPE');
  }
  const parsedId = z.string().trim().min(1).max(100).safeParse(draftIdRaw);
  if (!parsedId.success) throw new AgentGrantRefused('Expected a draft id', 400, 'INVALID_INPUT', parsedId.error.issues);
  const parsed = partnerRecordInput.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Invalid record input', 400, 'INVALID_INPUT', parsed.error.issues);
  const live = await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  const draft = (live.drafts ?? []).find(row => row.id === parsedId.data);
  if (!draft) throw new AgentGrantRefused('Draft not found', 404, 'NOT_FOUND');
  let steps = await stepsOfDraft(db, draft);
  if (!steps.length) throw new AgentGrantRefused('Nothing was prepared under this draft id', 404, 'NOT_FOUND');
  if (steps.every(step => step.state === 'accepted')) return draftView(db, context, draft, steps, false);
  // prepared before the owner took this kind of work away, or past a limit its body carries: it is still there for a person
  const taken = steps.find(step => isUnresolved(step) && !partnerMayPrepare(step.command, live.work, step.input));
  if (taken) throw new AgentGrantRefused('The owner no longer allows this app this kind of work. It waits for a person.', 403, 'OPERATION_NOT_GRANTED', { action: taken.command, reviewUrl: reviewLink(context.workspaceId, draft) });
  const currentHash = draftEffectHash(draft.id, steps);
  if (parsed.data.revision !== currentHash) {
    throw new AgentGrantRefused('The prepared work changed since it was shown. Show it again before recording.', 409, 'DRAFT_CHANGED',
      { draft: await draftView(db, context, { ...draft, effectHash: currentHash }, steps, false) });
  }
  const holder = grantRecordingHolder(db, context, live, draft.sandboxId, 'through_app', now);
  if (!holder) throw new AgentGrantRefused('The owner has not turned on recording what you approve in this app', 409, 'RECORDING_NOT_ENABLED');
  const fresh = await reviewSandbox(holder.request, { workspaceId: context.workspaceId, sandboxId: draft.sandboxId }, { kind: 'review' }, db);
  const mine = fresh.steps.filter(step => step.preview.submittedDraft === draft.id);
  const reviewedHash = draftEffectHash(draft.id, mine);
  if (reviewedHash !== currentHash) {
    throw new AgentGrantRefused('The prepared work changed since it was shown. Show it again before recording.', 409, 'DRAFT_CHANGED',
      { draft: await draftView(db, context, { ...draft, effectHash: reviewedHash }, mine, false) });
  }
  // The shared record-alone code checks corrections, for connected apps and for Flo alike.
  const inside = await stepsInsideLimits(db, holder, fresh, mine, { now, alsoRecheck: true });
  if (!inside.ids.length) {
    const ownWorkRefusal = inside.waiting.find(row => row.reason === CORRECTION_OWN_WORK_WAIT)?.reason;
    if (mine.every(step => !isUnresolved(step))) return draftView(db, context, draft, mine, false);
    throw new AgentGrantRefused(ownWorkRefusal ?? 'This work is outside the owner’s limits. It waits as a draft for a person.', 409, 'OUTSIDE_LIMITS',
      { draft: await draftView(db, context, { ...draft, effectHash: currentHash }, mine, false) });
  }
  try {
    await recordInsideLimits(db, holder, fresh, inside);
  } catch (error) {
    if (error instanceof CommandRefusal) throw new AgentGrantRefused(cutLongNumbers(error.message), error.status, error.code || 'INVALID_INPUT', error.details);
    throw error;
  }
  steps = await stepsOfDraft(db, draft);
  const kept = await rememberEffect(db, context, draft, draftEffectHash(draft.id, steps));
  return draftView(db, context, kept, steps, false);
}

/** How a draft stands: every step's own answer, and one word for all of them. */
export async function draftStatus(db: Firestore, context: AgentGrantContext, draft: AgentPreparedDraft): Promise<PartnerStatusView> {
  if (configuredAssistantWorldScope(context.workspace)) {
    throw new AgentGrantRefused('The owner keeps assistants to one company of these books, so draft previews are not available.', 403, 'ASSISTANT_WORLD_SCOPE');
  }
  const steps = await stepsOfDraft(db, draft);
  const views = await stepsView(db, context, steps, false, draft.sandboxId) as PartnerDraftStep[];
  const states = new Set(views.map(step => step.status));
  const status = steps.length === 0 ? 'not_prepared' : steps.some(isUnresolved) ? 'awaiting_person_review' : states.size === 1 ? [...states][0] : 'decided';
  return {
    id: draft.id, kind: 'draft', status, sandboxId: draft.sandboxId, reviewUrl: reviewLink(context.workspaceId, draft),
    steps: views, createdAt: draft.createdAt, updatedAt: draft.createdAt,
  };
}
