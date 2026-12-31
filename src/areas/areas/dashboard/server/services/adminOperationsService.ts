/**
 * #1335 E9/E10/E11: admin support timeline, operational overview and read-only billing ops.
 * Read models only: every value comes from authoritative stored records; an unavailable count is
 * null (never zero). Nothing here charges, cancels, refunds or writes.
 */
import type { Firestore } from '../db/firestore';
import { resolveEffectiveEntitlement, platformGrantActive } from '../../lib/entitlements';
import { maskCardNumbers } from '../../lib/cardNumberMask';
import { grantsForUser, ownedWorkspaces, workspaceOwnerUids } from './platformGrantService';
import { BACKGROUND_JOBS, CRON_SCHEDULES } from '../jobs/jobRegistry';

export function maskSubscriptionId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  const last4 = raw.length > 4 ? raw.slice(-4) : '';
  const prefix = raw.startsWith('sub_') ? 'sub_' : '';
  return `${prefix}••••${last4}`;
}

export interface BillingWorkspaceRow {
  id: string;
  name: string;
  effectivePlan: string;
  planSource: string;
  billingBypassed: boolean;
  tester: boolean;
  stillBilled: boolean;
  planBeforeGrant: string | null;
  subscription: {
    subscriptionIdMasked: string | null;
    status: string | null;
    subscriptionPlan: string | null;
    planEndsAt: string | null;
    paymentStatus: string | null;
  };
  mirror: { bypassBilling: boolean; bypassBillingUntil: string | null; coveringGrantId: string | null };
  discrepancies: string[];
  sources: string[];
}

export interface BillingOpsView {
  uid: string;
  found: boolean;
  checkedAt: string;
  grants: Array<{
    id: string; kind: string; level?: string; scope: string; effectiveStatus: string;
    reason: string; purpose?: string; expiresAt: string | null; grantedAt: string; aiCredits?: number;
  }>;
  workspaces: BillingWorkspaceRow[];
  note: string;
}

/** Read-only billing facts for one person using the same resolver as enforcement (E11, B7). */
export async function buildBillingOps(db: Firestore, uid: string, now = new Date()): Promise<BillingOpsView> {
  const profile = await db.collection('users').doc(uid).get();
  const [owned, grants] = await Promise.all([ownedWorkspaces(db, uid), grantsForUser(db, uid)]);
  const rows: BillingWorkspaceRow[] = [];
  for (const w of owned) {
    const data = w.data() || {};
    const owners = workspaceOwnerUids(data);
    const ownerGrants = owners.length === 1 && owners[0] === uid
      ? grants
      : (await Promise.all(owners.map(o => grantsForUser(db, o)))).flat();
    const ent = resolveEffectiveEntitlement(
      { ...data, id: w.id, ownerUids: owners, plan: String(data.plan ?? 'free').toLowerCase() }, ownerGrants, now,
    );
    rows.push({
      id: w.id,
      name: String(data.name || w.id),
      effectivePlan: ent.effectivePlan,
      planSource: ent.planSource,
      billingBypassed: ent.billingBypassed,
      tester: ent.tester,
      stillBilled: Boolean(data.stripeSubscriptionId),
      planBeforeGrant: typeof data.planBeforeGrant === 'string' ? data.planBeforeGrant : null,
      subscription: {
        subscriptionIdMasked: maskSubscriptionId(data.stripeSubscriptionId),
        status: typeof data.subscriptionStatus === 'string' ? data.subscriptionStatus : null,
        subscriptionPlan: typeof data.subscriptionPlan === 'string' ? data.subscriptionPlan : null,
        planEndsAt: typeof data.planEndsAt === 'string' ? data.planEndsAt : null,
        paymentStatus: typeof data.paymentStatus === 'string' ? data.paymentStatus : null,
      },
      mirror: {
        bypassBilling: data.bypassBilling === true,
        bypassBillingUntil: typeof data.bypassBillingUntil === 'string' ? data.bypassBillingUntil : null,
        coveringGrantId: typeof data.bypassBillingGrantId === 'string' ? data.bypassBillingGrantId : null,
      },
      discrepancies: ent.discrepancies,
      sources: ent.sources,
    });
  }
  return {
    uid,
    found: profile.exists,
    checkedAt: now.toISOString(),
    grants: grants.slice(0, 100).map(g => ({
      id: g.id, kind: g.kind, ...(g.level ? { level: g.level } : {}), scope: g.scope,
      effectiveStatus: platformGrantActive(g, now) ? 'active' : g.status,
      reason: g.reason, ...(g.purpose ? { purpose: g.purpose } : {}),
      expiresAt: g.expiresAt ?? null, grantedAt: g.grantedAt,
      ...(g.aiCredits !== undefined ? { aiCredits: g.aiCredits } : {}),
    })),
    workspaces: rows,
    note: 'Read-only: Stripe facts and entitlement resolution as stored. This screen never charges, cancels, refunds or changes a plan.',
  };
}

export interface TimelineEntry {
  id: string;
  at: string;
  kind: 'audit' | 'grant' | 'note' | 'invitation' | 'feedback' | 'reset' | 'data_rights';
  title: string;
  detail: string;
  actor: string | null;
  ref: string | null;
}

export interface SupportTimelineResult {
  entries: TimelineEntry[];
  sourcesUnavailable: string[];
  limit: number;
}

const ISO_DATE = (v: unknown): string => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : '');
const clip = (v: unknown, max = 300): string => maskCardNumbers(String(v ?? '')).slice(0, max);

/**
 * What a support person may read in full: account, access, plan, sign-in, team and support events. Every other
 * audit row is about a customer's own books, and its text holds their customers' names, amounts and file names
 * (C4: support does not get accounting access). Those rows show the kind of event, who did it and when, no more.
 * A new action is therefore hidden until someone adds it here.
 */
const SUPPORT_ACTIONS = new Set([
  'USER_PROVISIONED', 'USER_LOGIN', 'USER_PREFERENCES_CHANGED', 'WORKSPACE_CREATED', 'WORKSPACE_SETUP_COMPLETED',
  'WORKSPACE_PLAN_UPGRADED', 'WORKSPACE_DELETION_SCHEDULED', 'WORKSPACE_PURGED', 'WORKSPACE_RESTORED', 'WORKSPACE_DATA_RESET',
  'MEMBER_ADDED', 'MEMBER_REMOVED', 'MEMBER_LEFT', 'ROLE_CHANGE', 'INVITE_SENT', 'INVITE_REVOKED', 'INVITE_ACCEPTED',
  'TWO_STEP_REQUIREMENT_SET', 'TWO_STEP_REMOVED', 'TWO_PERSON_RULE_SET', 'TESTER_ENVIRONMENT_RESET', 'TESTER_FEEDBACK_RECORDED',
  'SECOND_SUBSCRIPTION_REFUNDED', 'SECOND_SUBSCRIPTION_REFUND_FAILED', 'API_KEY_PROVISIONED', 'API_KEY_REVOKED', 'API_KEY_RENAMED',
  'ACCOUNT_RECOVERY_CODE_USED', 'ACCOUNT_RECOVERY_CODES_CREATED', 'ACCOUNT_NOTIFICATION_EMAIL_SET',
]);
const SUPPORT_ACTION_GROUPS = /^(ADMIN|PLATFORM_GRANT|PLATFORM_ADMIN|STAFF|AUTH|DATA_RIGHTS|SUPPORT)_/;
const inTheBooks = (action: string): boolean => !SUPPORT_ACTIONS.has(action) && !SUPPORT_ACTION_GROUPS.test(action);

/** E9: bounded chronological merge of stored support records. No private document content. */
export async function buildSupportTimeline(
  db: Firestore,
  query: { userId?: string; workspaceId?: string },
  options: { limit?: number; before?: string } = {},
): Promise<SupportTimelineResult> {
  const limit = Math.min(200, Math.max(1, Math.trunc(Number(options.limit) || 100)));
  const before = options.before && Number.isFinite(Date.parse(options.before)) ? new Date(options.before).toISOString() : null;
  const userId = query.userId?.trim() || undefined;
  const workspaceId = query.workspaceId?.trim() || undefined;
  if (!userId && !workspaceId) throw Object.assign(new Error('Provide a userId or a workspaceId'), { status: 400 });
  if (userId && !/^[A-Za-z0-9_.:-]{1,200}$/.test(userId)) throw Object.assign(new Error('Invalid user id'), { status: 400 });
  if (workspaceId && !/^[A-Za-z0-9_.:-]{1,200}$/.test(workspaceId)) throw Object.assign(new Error('Invalid workspace id'), { status: 400 });

  const entries: TimelineEntry[] = [];
  const sourcesUnavailable: string[] = [];
  const run = async <T>(name: string, fn: () => Promise<T[]>): Promise<T[]> => {
    try { return await fn(); } catch { sourcesUnavailable.push(name); return []; }
  };
  const pushAudit = (docs: Array<{ id: string; data: () => Record<string, unknown> }>) => {
    for (const d of docs) {
      const row = d.data() || {};
      const hidden = inTheBooks(String(row.action || ''));
      entries.push({
        id: `audit:${d.id}`,
        at: ISO_DATE(row.timestamp),
        kind: 'audit',
        title: clip(row.action, 80) || 'Audit event',
        detail: hidden ? 'A change in the customer’s own books; its details are not shown to support.'
          : clip(row.details && typeof row.details === 'object' ? (row.details as Record<string, unknown>).description : ''),
        actor: typeof row.email === 'string' ? clip(row.email, 120) : null,
        ref: typeof row.entityId === 'string' && !hidden ? clip(row.entityId, 120) : null,
      });
    }
  };

  // The newest rows before the cursor, asked for in that order: a busy workspace has thousands, and an unordered
  // limit returned an arbitrary few hundred of them, so today's events could be missing without a word.
  const newest = (collection: string, stamp: string, field: string, value: string, extra: [string, string] | null = null) => {
    let query = db.collection(collection).where(field, '==', value);
    if (extra) query = query.where(extra[0], '==', extra[1]);
    if (before) query = query.where(stamp, '<', before);
    return query.orderBy(stamp, 'desc').limit(limit).get();
  };

  if (workspaceId) {
    await run('auditLogs', async () => {
      const snap = await newest('auditLogs', 'timestamp', 'workspaceId', workspaceId);
      pushAudit(snap.docs);
      return [];
    });
    await run('adminNotes', async () => {
      const snap = await newest('adminNotes', 'createdAt', 'targetId', workspaceId, ['targetType', 'workspace']);
      for (const d of snap.docs) {
        const row = d.data() || {};
        entries.push({ id: `note:${d.id}`, at: ISO_DATE(row.createdAt), kind: 'note', title: 'Admin note', detail: clip(row.reason, 200), actor: clip(row.authorEmail, 120) || null, ref: d.id });
      }
      return [];
    });
    await run('testerEnvironmentResets', async () => {
      const snap = await newest('testerEnvironmentResets', 'createdAt', 'workspaceId', workspaceId);
      for (const d of snap.docs) {
        const row = d.data() || {};
        entries.push({ id: `reset:${d.id}`, at: ISO_DATE(row.createdAt), kind: 'reset', title: 'Tester environment reset', detail: runDetail(row), actor: clip((row.resetBy as { email?: string } | undefined)?.email, 120) || null, ref: d.id });
      }
      return [];
    });
  }

  if (userId) {
    await run('auditLogs', async () => {
      const byUid = await newest('auditLogs', 'timestamp', 'uid', userId);
      const byEntity = await newest('auditLogs', 'timestamp', 'entityId', userId);
      const seen = new Set<string>();
      const docs = [...byUid.docs, ...byEntity.docs].filter(d => (seen.has(d.id) ? false : (seen.add(d.id), true)));
      pushAudit(docs as Array<{ id: string; data: () => Record<string, unknown> }>);
      return [];
    });
    await run('platformGrants', async () => {
      const grants = await grantsForUser(db, userId);
      for (const g of grants) {
        entries.push({ id: `grant:${g.id}`, at: ISO_DATE(g.grantedAt), kind: 'grant', title: `${g.kind} grant`, detail: clip(`${g.reason}${g.expiresAt ? ` (ends ${g.expiresAt})` : ''}`), actor: g.grantedBy?.email || null, ref: g.id });
      }
      return [];
    });
    await run('adminNotes', async () => {
      const snap = await newest('adminNotes', 'createdAt', 'targetId', userId, ['targetType', 'user']);
      for (const d of snap.docs) {
        const row = d.data() || {};
        entries.push({ id: `note:${d.id}`, at: ISO_DATE(row.createdAt), kind: 'note', title: 'Admin note', detail: clip(row.reason, 200), actor: clip(row.authorEmail, 120) || null, ref: d.id });
      }
      return [];
    });
    await run('testerFeedback', async () => {
      const snap = await newest('testerFeedback', 'createdAt', 'uid', userId);
      for (const d of snap.docs) {
        const row = d.data() || {};
        entries.push({ id: `feedback:${d.id}`, at: ISO_DATE(row.createdAt), kind: 'feedback', title: `Tester feedback: ${clip(row.outcome, 40)}`, detail: clip(row.message), actor: clip((row.createdBy as { email?: string } | undefined)?.email, 120) || null, ref: d.id });
      }
      return [];
    });
    await run('dataRightsRequests', async () => {
      const snap = await newest('dataRightsRequests', 'createdAt', 'subjectUid', userId);
      for (const d of snap.docs) {
        const row = d.data() || {};
        entries.push({ id: `data_rights:${d.id}`, at: ISO_DATE(row.createdAt), kind: 'data_rights', title: `Data rights request: ${clip(row.type, 40)}`, detail: clip(row.status, 40), actor: clip((row.createdBy as { email?: string } | undefined)?.email, 120) || null, ref: d.id });
      }
      return [];
    });
    await run('adminInvitations', async () => {
      const profile = await db.collection('users').doc(userId).get();
      const email = profile.exists ? String(profile.data()?.email || '').toLowerCase() : '';
      if (!email) return [];
      const snap = await newest('adminInvitations', 'createdAt', 'email', email);
      for (const d of snap.docs) {
        const row = d.data() || {};
        entries.push({ id: `invitation:${d.id}`, at: ISO_DATE(row.createdAt), kind: 'invitation', title: `Staff invitation: ${clip(row.role, 40)}`, detail: clip(row.status, 40), actor: clip((row.invitedBy as { email?: string } | undefined)?.email, 120) || null, ref: d.id });
      }
      return [];
    });
  }

  const merged = entries
    .filter(e => e.at && (!before || e.at < before))
    .sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
  const seen = new Set<string>();
  const unique = merged.filter(e => (seen.has(e.id) ? false : (seen.add(e.id), true))).slice(0, limit);
  return { entries: unique, sourcesUnavailable, limit };
}

function runDetail(row: Record<string, unknown>): string {
  const counts = row.deleted && typeof row.deleted === 'object' ? row.deleted as Record<string, unknown> : {};
  const total = Object.values(counts).reduce((sum: number, n) => sum + (Number(n) || 0), 0);
  return clip(`Status ${String(row.status || 'unknown')}; removed ${total} test-environment row(s)`);
}

export interface MetricValue {
  value: number | null;
  note?: string;
}

export interface OperationalOverview {
  checkedAt: string;
  schedules: Array<{ id: string; path: string; schedule: string }>;
  jobs: Array<{ id: string; cron: string }>;
  lastDailyRun: { startedAt: string | null; finishedAt: string | null; status: string | null; failedJobs: string[] } | null;
  metrics: Record<string, MetricValue>;
  unavailable: string[];
}

async function countQuery(db: Firestore, sql: string, params: unknown[]): Promise<number> {
  const pool = (db as unknown as { pool?: { query: (q: string, p: unknown[]) => Promise<{ rows: Array<{ n?: number | string }> }> } }).pool;
  if (!pool) throw new Error('database pool unavailable');
  const result = await pool.query(sql, params);
  const n = Number(result.rows[0]?.n);
  if (!Number.isFinite(n)) throw new Error('unexpected count result');
  return n;
}

/** E10: platform operations health read model. Unavailable counts are null, never invented. */
export async function buildOperationalOverview(db: Firestore, now = new Date()): Promise<OperationalOverview> {
  const nowIso = now.toISOString();
  const weekAhead = new Date(now.getTime() + 7 * 86_400_000).toISOString();
  const metrics: Record<string, MetricValue> = {};
  const unavailable: string[] = [];
  const metric = async (name: string, sql: string, params: unknown[] = []) => {
    try {
      metrics[name] = { value: await countQuery(db, sql, params) };
    } catch {
      metrics[name] = { value: null, note: 'Query unavailable; not reported as zero.' };
      unavailable.push(name);
    }
  };

  const monthAgo = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  await metric('registeredAccounts', `select count(*)::int as n from auth.users where deleted_at is null`);
  await metric('verifiedAccounts', `select count(*)::int as n from auth.users where deleted_at is null and email_confirmed_at is not null`);
  await metric('signupsLast30Days', `select count(*)::int as n from auth.users where deleted_at is null and created_at >= $1::timestamptz`, [monthAgo]);
  await metric('accountsSignedInLast30Days', `select count(*)::int as n from auth.users where deleted_at is null and last_sign_in_at >= $1::timestamptz`, [monthAgo]);
  await metric('workspaces', `select count(*)::int as n from ${db.tableSource('workspaces')} where data->>'deletedAt' is null`);
  await metric('workspacesWithStripeSubscription', `select count(*)::int as n from ${db.tableSource('workspaces')} where data->>'deletedAt' is null and coalesce(data->>'stripeSubscriptionId', '') <> ''`);
  await metric('suspendedAccounts', `select count(*)::int as n from ${db.tableSource('users')} where data->>'accountStatus' = 'suspended'`);
  await metric('orphanedIdentities', `select count(*)::int as n from auth.users a where a.deleted_at is null and not exists (select 1 from ${db.tableSource('users')} u where u.id = a.id::text)`);
  await metric('activeGrants', `select count(*)::int as n from ${db.tableSource('platformGrants')} where data->>'status' = 'active'`);
  await metric('expiringGrantsNext7Days', `select count(*)::int as n from ${db.tableSource('platformGrants')} where data->>'status' = 'active' and data->>'expiresAt' is not null and data->>'expiresAt' > $1 and data->>'expiresAt' <= $2`, [nowIso, weekAhead]);
  await metric('expiredGrantsAwaitingSweep', `select count(*)::int as n from ${db.tableSource('platformGrants')} where data->>'status' = 'active' and data->>'expiresAt' is not null and data->>'expiresAt' <= $1`, [nowIso]);
  await metric('activeTesterGrants', `select count(*)::int as n from ${db.tableSource('platformGrants')} where data->>'status' = 'active' and data->>'kind' = 'tester' and (data->>'expiresAt' is null or data->>'expiresAt' > $1)`, [nowIso]);
  await metric('outboxPending', `select count(*)::int as n from ${db.tableSource('outboxEvents')} where data->>'status' in ('pending', 'retry', 'processing')`);
  await metric('outboxDeadLetter', `select count(*)::int as n from ${db.tableSource('outboxEvents')} where data->>'status' = 'dead_letter'`);
  await metric('failedEmailEvents', `select count(*)::int as n from ${db.tableSource('emailEvents')} where data->>'event' = 'failed'`);
  await metric('openDataRightsRequests', `select count(*)::int as n from ${db.tableSource('dataRightsRequests')} where data->>'status' in ('open', 'in_review')`);
  // Connect your AI: distinct people who saw it, copied the address to start, and finished a connection.
  await metric('connectAiSeenPeople', `select count(distinct data->>'personKey')::int as n from ${db.tableSource('connectAiEvents')} where data->>'stage' = 'seen'`);
  await metric('connectAiStartedPeople', `select count(distinct data->>'personKey')::int as n from ${db.tableSource('connectAiEvents')} where data->>'stage' = 'started'`);
  await metric('connectAiFinishedPeople', `select count(distinct data->>'personKey')::int as n from ${db.tableSource('connectAiEvents')} where data->>'stage' = 'finished'`);

  // #1470 H05: background queue, evidence work, partner evidence, review steps, usage and cost.
  const dayAgo = new Date(now.getTime() - 86_400_000).toISOString();
  await metric('backgroundJobsOpen', `select count(*)::int as n from ${db.tableSource('backgroundJobs')} where data->>'status' in ('queued', 'failed_retryable')`);
  await metric('backgroundJobsRunning', `select count(*)::int as n from ${db.tableSource('backgroundJobs')} where data->>'status' = 'running'`);
  await metric('backgroundJobsDeadLetter', `select count(*)::int as n from ${db.tableSource('backgroundJobs')} where data->>'status' = 'dead_letter'`);
  await metric('oldestOpenJobAgeSeconds', `select coalesce(max(greatest(0, floor(extract(epoch from ($1::timestamptz - (data->>'createdAt')::timestamptz)))))::bigint, 0) as n from ${db.tableSource('backgroundJobs')} where data->>'status' in ('queued', 'running', 'failed_retryable') and (data->>'createdAt') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?Z$'`, [nowIso]);
  await metric('agentRunsOpen', `select count(*)::int as n from ${db.tableSource('agentRuns')} where data->>'status' in ('queued', 'running', 'waiting_retry')`);
  await metric('agentRunsWaitingRetry', `select count(*)::int as n from ${db.tableSource('agentRuns')} where data->>'status' = 'waiting_retry'`);
  await metric('agentRunsFailedLastDay', `select count(*)::int as n from ${db.tableSource('agentRuns')} where data->>'status' = 'failed' and data->>'completedAt' >= $1`, [dayAgo]);
  for (const status of ['prepared', 'skipped_duplicate', 'needs_reading'] as const) {
    await metric(`agentRunSteps_${status}`, `select count(*)::int as n from ${db.tableSource('agentRuns')} r cross join lateral jsonb_array_elements(case when jsonb_typeof(r.data->'steps') = 'array' then r.data->'steps' else '[]'::jsonb end) s where s->>'status' = $1`, [status]);
  }
  await metric('agentEvidenceSubmitted', `select count(*)::int as n from ${db.tableSource('agentEvidence')} where data->>'status' = 'submitted'`);
  await metric('agentEvidenceProposed', `select count(*)::int as n from ${db.tableSource('agentEvidence')} where data->>'status' = 'proposed'`);
  await metric('agentEvidenceNeedsReview', `select count(*)::int as n from ${db.tableSource('agentEvidence')} where data->>'status' = 'needs_review'`);
  await metric('reviewStepsNeedsRecheck', `select count(*)::int as n from sandbox."sandboxSteps" where state = 'needs-recheck'`);
  await metric('reviewStepsFailed', `select count(*)::int as n from sandbox."sandboxSteps" where state = 'failed'`);
  // how often a person changes or refuses what an agent prepared, and takes back what one recorded alone (H05)
  const reviewed = (test: string) => `select count(*)::int as n from sandbox."sandboxSteps" st join sandbox.sandboxes s on s.id = st.sandbox_id where s.created_at >= $1::timestamptz and ${test}`;
  await metric('agentStepsAcceptedLast30Days', reviewed(`st.state = 'accepted'`), [monthAgo]);
  await metric('agentStepsCorrectedLast30Days', reviewed(`st.state = 'accepted' and st.preview ? 'beforePerson'`), [monthAgo]);
  await metric('agentStepsRefusedLast30Days', reviewed(`st.state = 'rejected'`), [monthAgo]);
  const alone = `select count(distinct coalesce(l.data->'details'->>'transactionId', l.data->>'entityId'))::int as n from ${db.tableSource('auditLogs')} l where l.data->>'timestamp' >= $1
    and l.data->'details'->'entryOrigin'->>'via' in ('app_record', 'flo_record', 'auto_match', 'auto_rule')`;
  await metric('agentRecordedAloneLast30Days', alone, [monthAgo]);
  const undone = ['transactions', 'payments', 'invoices', 'bills', 'creditNotes', 'vendorCredits'].map(table => `exists (select 1 from ${db.tableSource(table)} r
    where r.id in (l.data->'details'->>'transactionId', l.data->'details'->>'paymentId', l.data->>'entityId') and r.workspace_id = l.workspace_id
    and (r.data->>'status' = 'void' or coalesce(r.data->>'reversalEventId', '') <> '' or coalesce(r.data->>'deletedAt', '') <> '' or r.data->>'isDeleted' = 'true'))`);
  await metric('agentRecordedAloneUndoneLast30Days', `${alone} and (${undone.join(' or ')})`, [monthAgo]);
  await metric('assistantTurnsLastDay', `select count(*)::int as n from ${db.tableSource('billingLedgerTraces')} where data->>'algorithmName' in ('ASSISTANT_TURN', 'BUSINESS_SETUP') and data->>'timestamp' >= $1`, [dayAgo]);
  await metric('assistantModelTurnsLastDay', `select count(*)::int as n from ${db.tableSource('billingLedgerTraces')} where data->>'algorithmName' in ('ASSISTANT_TURN', 'BUSINESS_SETUP') and data->>'timestamp' >= $1 and coalesce((data->'assistantTurn'->>'modelCalls')::int, 0) > 0`, [dayAgo]);
  await metric('assistantCostCentsLastDay', `select coalesce(sum(case when jsonb_typeof(data->'assistantTurn'->'costCents') = 'number' then (data->'assistantTurn'->>'costCents')::numeric else 0 end), 0)::bigint as n from ${db.tableSource('billingLedgerTraces')} where data->>'algorithmName' in ('ASSISTANT_TURN', 'BUSINESS_SETUP') and data->>'timestamp' >= $1`, [dayAgo]);
  await metric('assistantUnpricedTurnsLastDay', `select count(*)::int as n from ${db.tableSource('billingLedgerTraces')} where data->>'algorithmName' in ('ASSISTANT_TURN', 'BUSINESS_SETUP') and data->>'timestamp' >= $1 and data->'assistantTurn'->'costCents' = 'null'::jsonb`, [dayAgo]);

  let lastDailyRun: OperationalOverview['lastDailyRun'] = null;
  try {
    const snap = await db.collection('jobRuns').doc('daily_latest').get();
    if (snap.exists) {
      const d = snap.data() || {};
      lastDailyRun = {
        startedAt: typeof d.startedAt === 'string' ? d.startedAt : null,
        finishedAt: typeof d.finishedAt === 'string' ? d.finishedAt : null,
        status: typeof d.status === 'string' ? d.status : null,
        failedJobs: Array.isArray(d.failedJobs) ? d.failedJobs.map(String) : [],
      };
    }
  } catch {
    unavailable.push('lastDailyRun');
  }

  return {
    checkedAt: nowIso,
    schedules: CRON_SCHEDULES.map(s => ({ id: s.id, path: s.path, schedule: s.schedule })),
    jobs: BACKGROUND_JOBS.map(j => ({ id: j.id, cron: j.cron })),
    lastDailyRun,
    metrics,
    unavailable,
  };
}
