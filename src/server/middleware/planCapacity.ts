import { randomUUID } from 'node:crypto';
import { errorMessage, requestUser } from '../auth/requestUser';
import express from 'express';
import { PLANS, planFor, seatLimitFor, type PlanLimits } from '../../lib/plans';
import { aiCreditBalance, RESERVED_TURN_CREDITS, type AiCreditBalance } from '../../lib/aiCredits';
import { aiSpendBypassed, resolveEffectiveEntitlement, type PlatformGrantRecord } from '../../lib/entitlements';
import { getDb, requireLiveDb } from '../db/firestore';
import type { Firestore } from '../db/firestore';
import { monthlyEntriesUsed, monthlyEntryLimit } from '../quotaMeter';
import { paymentVolumeUsage, type PaymentVolumeUsage } from '../services/paymentVolumeUsage';
import { workspaceGrantState, workspaceOwnerUids } from '../services/platformGrantService';
import { effectiveGrantAiCredits } from '../services/platformGrantCredits';
import { pendingInviteSeats, resolveWorkspaceSeatPolicy } from '../services/workspaceSeatPolicy';

export type MeteredResource =
  | 'entities'
  | 'firmClients'
  | 'seats'
  | 'storage'
  | 'transactions';

// Derived from the single plan table (src/lib/plans.ts); 'sandbox' maps to 'free'.
export const PLAN_LIMITS: Record<string, PlanLimits> = Object.fromEntries([
  ...PLANS.map(p => [p.id, { ...p.limits }] as const),
  ['sandbox', { ...planFor('sandbox').limits }] as const,
]);

export function requirePlanCapacity(resource: MeteredResource, dbOverride?: unknown) {
  return async (req: express.Request, res: express.Response, next: express.NextFunction) => {
    try {
      const workspaceId =
        (req.params?.workspaceId as string) ||
        (req.body?.workspaceId as string) ||
        (req.body?.sourceWorkspaceId as string) ||
        (req.body?.transaction?.workspaceId as string) ||
        (req.query?.workspaceId as string) ||
        requestUser(req)?.developerWorkspaceId;

      if (!workspaceId) {
        return res.status(400).json({ status: 'error', message: 'Missing workspaceId parameter' });
      }

      const db = (dbOverride as Firestore | undefined) || getDb();
      const wsDoc = await db.collection('workspaces').doc(workspaceId).get();
      if (!wsDoc.exists) {
        return res.status(404).json({ status: 'error', message: 'Workspace not found' });
      }

      const wsData = wsDoc.data() || {};
      // #1335 A3: the one bypass answer — legacy flag or an active covering grant — so a revoked or
      // expired grant stops bypassing and a workspace created after the grant still bypasses. The
      // SAME state yields the plan to enforce (review P1): when a grant expires before the daily
      // sweep runs, the mirrored plan is stale and a Free workspace must not keep Enterprise
      // capacity because of it.
      const grantState = await workspaceGrantState(db, wsData, workspaceId);
      if (grantState.bypassed) {
        return next();
      }

      const plan = String(resolveEffectiveEntitlement(
        { ...wsData, id: workspaceId, ownerUids: workspaceOwnerUids(wsData), plan: String(wsData.plan ?? 'free').toLowerCase() },
        grantState.covering,
        new Date(),
      ).effectivePlan || 'free').toLowerCase();
      const limits = PLAN_LIMITS[plan] || PLAN_LIMITS.free;

      if (resource === 'transactions') {
        // Strategy 7: Ledger entries are uncapped on standard plans so automation is never penalized.
        // Only enforce if an explicit enterprise/API tenant quota (`apiQuotaMonthlyLimitCents`) is set.
        if (!wsData.apiQuotaMonthlyLimitCents) {
          return next();
        }
        const txCap = monthlyEntryLimit(wsData)!;
        // QT1: the quota meters the journal entries the gated paths save this UTC month, from an immutable
        // per-workspace counter — not the all-time count of every ledger entry (which counted invoice and
        // payment postings while only refusing manual journals). This is the friendly early refusal; the slot
        // itself is taken inside the save's own transaction (commandExecutor), which is what holds under
        // concurrency and cannot be undone by editing or deleting an entry afterwards.
        const txCount = await monthlyEntriesUsed(db, workspaceId);
        const adding = Array.isArray(req.body?.transactions) ? Math.max(1, req.body.transactions.length) : 1;
        if (txCount + adding > txCap) {
          return res.status(402).json({
            status: 'error',
            message: `Payment Required: Custom API transaction quota reached (${txCount}/${txCap}).`,
            code: 'PLAN_CAPACITY_EXCEEDED',
            cap: txCap,
            current: txCount,
          });
        }
      } else if (resource === 'entities') {
        const entityCap = Number(wsData.maxEntities || 0) || (limits.entities + Number(wsData.extraEntities || 0));
        const requestedEntities = Array.isArray(req.body?.workspaceIds)
          ? req.body.workspaceIds.length
          : Number(wsData.entityCount || 1) + 1;
        if (requestedEntities > entityCap) {
          return res.status(402).json({
            status: 'error',
            message: `Payment Required: Plan company/entity limit reached (${requestedEntities}/${entityCap}). Review your plan in Settings → Billing & Plan.`,
            code: 'ENTITY_CAPACITY_EXCEEDED',
            cap: entityCap,
            current: requestedEntities,
          });
        }
      } else if (resource === 'firmClients') {
        const clientCap = Number(wsData.maxFirmClients || 0) || (limits.firmClients + Number(wsData.extraFirmClients || 0));
        const currentClients = Number(wsData.firmClientCount ?? (Array.isArray(req.body?.clientWorkspaceIds) ? req.body.clientWorkspaceIds.length : 0));
        if (currentClients >= clientCap) {
          return res.status(402).json({
            status: 'error',
            message: `Payment Required: Plan accounting-firm client limit reached (${currentClients}/${clientCap}). Review your plan in Settings → Billing & Plan.`,
            code: 'FIRM_CLIENT_CAPACITY_EXCEEDED',
            cap: clientCap,
            current: currentClients,
          });
        }
      } else if (resource === 'seats') {
        // CR5 + #1335 B7: the one seat-policy answer shared with workspace.invite,
        // invite.accept, workspace.addmember and the billing/usage screens. The plan limit (1 on
        // Free), an explicit maxSeats, the effective plan (expired/revoked grants stop widening),
        // the creator counted once and pending invitations all come from the same helper.
        const seat = await resolveWorkspaceSeatPolicy(db, workspaceId, wsData);
        if (!seat.bypassed && seat.usedSeats >= seat.maxSeats) {
          return res.status(402).json({
            status: 'error',
            message: `Payment Required: Plan user seat limit reached (${seat.usedSeats}/${seat.maxSeats}). Upgrade workspace plan to invite more team members.`,
            code: 'SEAT_CAPACITY_EXCEEDED',
            cap: seat.maxSeats,
            current: seat.usedSeats,
          });
        }
      } else if (resource === 'storage') {
        const storageCapMb = wsData.maxStorageMb || planFor(plan).limits.storageMb;
        const currentStorageMb = wsData.currentStorageMb || 0;
        if (currentStorageMb >= storageCapMb) {
          return res.status(402).json({
            status: 'error',
            message: `Payment Required: Plan storage limit reached (${currentStorageMb}/${storageCapMb} MB). Upgrade workspace plan for additional document storage.`,
            code: 'STORAGE_CAPACITY_EXCEEDED',
            cap: storageCapMb,
            current: currentStorageMb,
          });
        }
      }

      next();
    } catch (err) {
      console.error('[requirePlanCapacity] Quota check error:', err);
      return res.status(500).json({ status: 'error', message: errorMessage(err) || 'Capacity verification failed' });
    }
  };
}

export interface WorkspaceUsage {
  plan: string;
  /** Why the effective plan applies; resolved from the same grant and subscription facts as enforcement. */
  planSource: string;
  grantExpiresAt: string | null;
  tester: boolean;
  hasSubscription: boolean;
  paymentStatus: string | null;
  /** billing is not enforced for this workspace (no limits apply) */
  unlimited: boolean;
  /**
   * This month's manual journal entries saved through the API, the figure the API quota enforces
   * (QT1; limit is null when uncapped, so automation is never penalized). Document postings and the
   * other automated entries are not counted.
   */
  entries: { used: number; limit: number | null };
  entities: { used: number; limit: number };
  firmClients: { used: number; limit: number };
  paymentVolumeCents: PaymentVolumeUsage & { platformFeeBps: number; reliable: true };
  seats: { used: number; limit: number };
  storageMb: { used: number; limit: number };
  /** SBX-2 Part 7: the in-app assistant this month */
  assistant: AssistantUsage;
  /** D14: what outside apps did today (UTC, the day their own limits count). Kept apart: it costs no AI credits. */
  connectedApps: { apps: number; requests: number; proposals: number };
}

/**
 * SBX-2 Part 7: what the in-app assistant used this calendar month (UTC), from the per-turn metrics
 * (services/assistantTurn.ts `recordAssistantTurn`; counts, tokens and cost only, never text).
 * `modelTurns` and `costCents` are held against the plan; code and cache answers are shown but free.
 * A turn whose model has no price row counts its tokens and adds to `unpricedTurns`, never a guessed cost.
 */
export interface AssistantUsage {
  month: string;
  turns: number;
  modelTurns: number;
  inputTokens: number;
  outputTokens: number;
  costCents: number;
  /** Provider-reported API cost this month in US cents, including failed calls; separate from charged credits. */
  providerCostCents: number;
  unpricedTurns: number;
  /** null when billing is not enforced for the workspace */
  limits: { /** only when an administrator set one; the plans limit AI by credits alone (owner, 24 Dec) */ modelTurns: number | null; costCents: number; /** a Free business only (owner, 24 Dec) */ failedPerDay?: number } | null;
  /** AI uses that failed today (UTC): free for the customer, but the AI company may bill them. */
  failedToday?: number;
  /** AI credits (docs/design/AI-CREDITS.md): this month's cost plus markup against the plan's credits. */
  credits?: AiCreditBalance;
}

/** What a customer's browser and a connected app may see: credits and counts, never cost or markup. */
export type PublicAiCreditBalance = Omit<AiCreditBalance, 'markup'>;
export type PublicAssistantUsage = Omit<AssistantUsage, 'costCents' | 'providerCostCents' | 'limits' | 'credits'> & {
  limits: Omit<NonNullable<AssistantUsage['limits']>, 'costCents'> | null;
  credits?: PublicAiCreditBalance;
};
export type PublicWorkspaceUsage = Omit<WorkspaceUsage, 'assistant'> & { assistant: PublicAssistantUsage };

/** Remove provider cost, estimated cost, the cost limit and the markup from one usage answer. */
export function publicAssistantUsage(usage: AssistantUsage): PublicAssistantUsage {
  const { costCents: _costCents, providerCostCents: _providerCostCents, limits, credits, ...rest } = usage;
  const publicLimits = limits ? (({ costCents: _limitCostCents, ...shown }) => shown)(limits) : limits;
  let publicCredits: PublicAiCreditBalance | undefined;
  if (credits) { const { markup: _markup, ...shown } = credits; publicCredits = shown; }
  return { ...rest, limits: publicLimits, ...(publicCredits ? { credits: publicCredits } : {}) };
}

/** Remove every cost field from the workspace usage answer a customer receives. */
export function publicWorkspaceUsage(usage: WorkspaceUsage): PublicWorkspaceUsage {
  return { ...usage, assistant: publicAssistantUsage(usage.assistant) };
}

/** So nobody can run up our AI bill for nothing with uses that fail again and again. A paid plan has no such limit. */
export const FREE_FAILED_AI_A_DAY = 50;

type Runner = Pick<Firestore['pool'], 'query'>;
/** How long an unsettled credit hold counts before it lapses (a turn is far shorter than this). */
export const ASSISTANT_HOLD_MS = 600_000;

export async function assistantUsage(db: Firestore, workspaceId: string, ws?: Record<string, unknown>, now = new Date(), runner: Runner = db.pool, spendBypassed?: boolean, testerGrant = false, coveringGrants?: PlatformGrantRecord[]): Promise<AssistantUsage | null> {
  requireLiveDb(db, 'Assistant usage');
  const workspace = ws ?? (await db.collection('workspaces').doc(workspaceId).get()).data();
  if (!workspace) return null;
  // #1335 A3: same bypass answer as every other gate, and the plan meter resolves from the SAME
  // covering grants (review P1: expiry must end the granted allowances — a Free workspace must not
  // keep Enterprise limits or its 125k AI credits because the sweep has not run yet). Callers that
  // already hold a dedicated connection (reserveAssistantModelTurn) pass the resolved spend-bypass
  // and tester answers in so no second pool slot is needed.
  let bypassed: boolean;
  let isTesterGrant = testerGrant;
  let covering: PlatformGrantRecord[];
  if (spendBypassed !== undefined) {
    bypassed = spendBypassed;
    // Credits still follow the active covering grants (B3): when the caller already resolved
    // them, reuse that answer; otherwise resolve only the grants (one read) for expiry accuracy.
    covering = coveringGrants ?? (await workspaceGrantState(db, workspace, workspaceId, now)).covering;
  } else {
    const state = await workspaceGrantState(db, workspace, workspaceId, now);
    bypassed = state.bypassed;
    isTesterGrant = state.tester;
    covering = state.covering;
  }
  // Tester access waives ordinary workspace billing, but must not erase the hard AI spend/turn
  // ceilings: third-party model use is still bounded for test cohorts (#1335 A5).
  const assistantSpendBypassed = aiSpendBypassed(bypassed, isTesterGrant);
  const month = now.toISOString().slice(0, 7);
  const { rows } = await runner.query<{ turns: number; model_turns: number; input: string; output: string; cents: string | null; provider_cents: string | null; unpriced: number; credits: string; legacy_cents: string; failed_today: number }>(
    `select count(*)::int as turns,
            count(*) filter (where (data->'assistantTurn'->>'modelCalls')::int > 0)::int as model_turns,
            coalesce(sum((data->'assistantTurn'->>'inputTokens')::bigint), 0)::text as input,
            coalesce(sum((data->'assistantTurn'->>'outputTokens')::bigint), 0)::text as output,
            coalesce(sum((data->'assistantTurn'->>'costCents')::numeric), 0)::text as cents,
            coalesce(sum(case when jsonb_typeof(data->'assistantTurn'->'providerCostCents') = 'number'
              then (data->'assistantTurn'->>'providerCostCents')::numeric else 0 end), 0)::text as provider_cents,
            count(*) filter (where (data->'assistantTurn'->>'modelCalls')::int > 0 and data->'assistantTurn'->'costCents' = 'null'::jsonb)::int as unpriced,
            -- AI credits: what each settled successful call was charged for its real API cost; failed calls
            -- and no-model answers cost nothing. Older rows (before credits) are priced at today's markup.
            -- a hold whose turn never settled (the server stopped, or the settling write failed) lapses after 10 minutes
            -- a reply that came without its token counts keeps the rest of its hold: credits are the only monthly limit,
            -- and work of unknown cost would otherwise be free
            (coalesce(sum((data->>'aiCredits')::numeric) filter (where data ? 'aiCredits'
              and not (coalesce(data->'assistantTurn'->>'reserved', '') = 'true' and data->>'timestamp' < $3)), 0)
              + coalesce(sum((data->>'creditHold')::numeric) filter (where data->>'settlementState' = 'partial'), 0))::text as credits,
            coalesce(sum((data->'assistantTurn'->>'costCents')::numeric) filter (where not data ? 'aiCredits'
              and coalesce((data->'assistantTurn'->>'ok')::boolean, true)), 0)::text as legacy_cents,
            count(*) filter (where left(data->>'timestamp', 10) = $4 and (data->'assistantTurn'->>'modelCalls')::int > 0
              and data->'assistantTurn'->>'ok' = 'false' and coalesce(data->'assistantTurn'->>'reserved', '') <> 'true')::int as failed_today
       from ${db.tableSource('billingLedgerTraces')}
      where workspace_id = $1 and data->>'algorithmName' = 'ASSISTANT_TURN' and left(data->>'timestamp', 7) = $2`,
    [workspaceId, month, new Date(now.getTime() - ASSISTANT_HOLD_MS).toISOString(), now.toISOString().slice(0, 10)]);
  const row = rows[0];
  const normalizedStoredPlan = String(workspace.plan ?? 'free').toLowerCase();
  const enforcedPlan = bypassed
    ? normalizedStoredPlan
    : String(resolveEffectiveEntitlement(
        { ...workspace, id: workspaceId, plan: normalizedStoredPlan },
        covering,
        now,
      ).effectivePlan || normalizedStoredPlan).toLowerCase();
  const plan = String(workspace.aiCreditsPlanOverride || enforcedPlan || 'free').toLowerCase();
  const limits = PLAN_LIMITS[plan] || PLAN_LIMITS.free;
  return {
    month,
    turns: row?.turns ?? 0,
    modelTurns: row?.model_turns ?? 0,
    inputTokens: Number(row?.input ?? 0),
    outputTokens: Number(row?.output ?? 0),
    costCents: Number(row?.cents ?? 0),
    providerCostCents: Number(row?.provider_cents ?? 0),
    unpricedTurns: row?.unpriced ?? 0,
    failedToday: row?.failed_today ?? 0,
    limits: assistantSpendBypassed || workspace.aiUnlimited === true ? null : {
      modelTurns: Number(workspace.maxAssistantModelTurns || 0) || null,
      costCents: Number(workspace.maxAssistantCents || 0) || limits.assistantCentsPerMonth,
      ...(plan === 'free' ? { failedPerDay: FREE_FAILED_AI_A_DAY } : {}),
    },
    // The balance must see the ONE bypass answer (A3), not the raw mirror: a stale
    // `bypassBilling: true` left behind by an expired grant would keep credits unlimited (review).
    // Its plan is the same enforced plan the limits above use (review P1).
    credits: withBypassUnlimited(
      aiCreditBalance(
        { ...workspace, ...grantCreditsFields(workspace, covering, now), plan: enforcedPlan, bypassBilling: assistantSpendBypassed },
        Number(row?.legacy_cents ?? 0), now, Number(row?.credits ?? 0),
      ),
      assistantSpendBypassed),
  };
}

/** The balance's `unlimited` flag follows the one bypass answer (A3), whatever set it. */
function withBypassUnlimited(balance: AiCreditBalance, bypassed: boolean): AiCreditBalance {
  return bypassed && !balance.unlimited ? { ...balance, unlimited: true } : balance;
}

/** B3: an active grant's explicit credits are the authority; expired grants stop counting before the sweep. */
function grantCreditsFields(workspace: Record<string, unknown>, covering: PlatformGrantRecord[], now: Date): Record<string, unknown> {
  const mirror = effectiveGrantAiCredits(workspace, covering, now);
  return mirror.owned ? { aiCreditsGranted: mirror.granted, aiCreditsGrantedMonth: mirror.month } : {};
}

/** The polite refusal when this month's assistant allowance is used up, or null while there is room. */
export function assistantLimitRefusal(usage: AssistantUsage): { code: 'ASSISTANT_LIMIT_REACHED' | 'ASSISTANT_FAILED_TODAY'; message: string; usage: AssistantUsage } | null {
  if (!usage.limits) return null;
  // With AI credits the credit balance replaces the cost cap, so an admin's grant really permits more
  // use. Turns arriving together cannot overspend: each holds credits before the model is called. A cap on
  // the number of turns exists only where an administrator set one.
  const credits = usage.credits;
  const turnsOut = usage.limits.modelTurns !== null && usage.modelTurns >= usage.limits.modelTurns;
  const centsOut = !credits && usage.costCents >= usage.limits.costCents;
  const creditsOut = !!credits && !credits.unlimited && credits.included + credits.granted - credits.used <= 0;
  if (!turnsOut && !centsOut && !creditsOut) {
    if (!usage.limits.failedPerDay || (usage.failedToday ?? 0) < usage.limits.failedPerDay) return null;
    return {
      code: 'ASSISTANT_FAILED_TODAY',
      message: `The assistant failed ${usage.limits.failedPerDay} times today in this workspace, so it rests until tomorrow. Nothing was charged for those. Questions the books answer directly (balances, totals, an invoice by number) still work.`,
      usage,
    };
  }
  const what = turnsOut ? `all ${usage.limits.modelTurns} assistant answers` : creditsOut ? 'this month’s AI credits' : 'the assistant allowance';
  return {
    code: 'ASSISTANT_LIMIT_REACHED',
    message: `This workspace has used ${what} included in its plan for ${usage.month}. Questions the books answer directly (balances, totals, an invoice by number) still work. To ask the assistant more this month, upgrade the plan in Settings → Billing & Plan; the allowance resets on the 1st.`,
    usage,
  };
}

/**
 * Strategy 7 + L-15: what a workspace uses against its value-aligned plan meters:
 * companies/entities, accounting-firm clients, monthly payment volume,
 * people with access, and document storage — while entries are counted for visibility without a cap.
 */
export async function workspaceUsage(db: Firestore, workspaceId: string): Promise<WorkspaceUsage | null> {
  requireLiveDb(db, 'Workspace usage');
  const ws = (await db.collection('workspaces').doc(workspaceId).get()).data();
  if (!ws) return null;
  // The meter shown here is the one enforcement uses (review P1): with a grant that expired before
  // the sweep, the stored plan is still the grant's mirror and would overstate the allowance.
  const grantState = await workspaceGrantState(db, ws, workspaceId);
  const effective = resolveEffectiveEntitlement(
    { ...ws, id: workspaceId, ownerUids: workspaceOwnerUids(ws), plan: String(ws.plan ?? 'free').toLowerCase() },
    grantState.covering,
    new Date(),
  );
  const plan = String(effective.effectivePlan || 'free').toLowerCase();
  const limits = PLAN_LIMITS[plan] || PLAN_LIMITS.free;
  const ownerUid = String(ws.uid || '');
  const currentMonth = new Date().toISOString().slice(0, 7);

  const [txRes, entityRes, clientRes, paymentVolume, appsRes] = await Promise.all([
    // QT1: the same immutable counter the quota takes from, so the screen cannot show a workspace "over" a
    // limit while its next journal is accepted (or the other way round)
    db.pool.query(
      `select coalesce(max((data->>'count')::int), 0) as n
         from ${db.tableSource('quotaMeters')}
        where workspace_id = $1 and data->>'month' = $2`,
      [workspaceId, currentMonth],
    ),
    // Same counting rule as assertEntityCapacity: owned, non-seller-provisioned, non-deleted books.
    ownerUid
      ? db.pool.query(
          `select count(*)::int as n
             from ${db.tableSource('workspaces')}
            where data->>'uid' = $1
              and (data->'deletedAt' is null or data->'deletedAt' = 'null'::jsonb)
              and (data->'provisionedBySeller' is null or data->'provisionedBySeller' = 'null'::jsonb)`,
          [ownerUid],
        )
      : Promise.resolve({ rows: [{ n: 0 }] }),
    // Same counting rule as assertFirmClientCapacity: durable seller-provisioned markers, not deleted.
    db.pool.query(
      `select count(*)::int as n
         from ${db.tableSource('workspaces')}
        where data->'provisionedBySeller'->>'sellerWorkspaceId' = $1
          and (data->'deletedAt' is null or data->'deletedAt' = 'null'::jsonb)`,
      [workspaceId],
    ),
    paymentVolumeUsage(db, workspaceId, ws, limits.paymentVolumeCents),
    // D14: a connection revoked today still did what it did today
    db.pool.query(
      `select count(*)::int as apps, coalesce(sum((data->'usage'->>'requests')::int), 0)::int as requests,
              coalesce(sum((data->'usage'->>'proposals')::int), 0)::int as proposals
         from ${db.tableSource('agentGrants')}
        where workspace_id = $1 and data->'usage'->>'day' = $2 and (data->'usage'->>'requests')::int > 0`,
      [workspaceId, new Date().toISOString().slice(0, 10)],
    ),
  ]);

  const assistant = (await assistantUsage(db, workspaceId, ws))!;
  const pendingInvites = await pendingInviteSeats(db, workspaceId, query => query.get());
  const memberSet = new Set<string>([
    ...(Array.isArray(ws.members) ? ws.members.map(String) : []),
    String(ws.uid || 'owner'),
  ]);

  return {
    plan,
    planSource: effective.planSource,
    grantExpiresAt: effective.grant?.expiresAt ?? null,
    tester: effective.tester,
    hasSubscription: Boolean(ws.stripeSubscriptionId),
    paymentStatus: typeof ws.paymentStatus === 'string' ? ws.paymentStatus : null,
    unlimited: grantState.bypassed,
    entries: {
      used: txRes.rows[0]?.n || 0,
      limit: monthlyEntryLimit(ws),
    },
    entities: {
      used: Number(entityRes.rows[0]?.n || 0),
      limit: Number(ws.maxEntities || 0) || (limits.entities + Number(ws.extraEntities || 0)),
    },
    firmClients: {
      used: Number(clientRes.rows[0]?.n || 0),
      limit: Number(ws.maxFirmClients || 0) || (limits.firmClients + Number(ws.extraFirmClients || 0)),
    },
    // money that really moved online, in the books' currency; passing the limit only warns (CR6)
    paymentVolumeCents: { ...paymentVolume, platformFeeBps: limits.platformFeeBps, reliable: true },
    seats: {
      // CR5: the same occupied-seat count as the invitation command, member-add gate and billing
      // status: unique members plus the creator plus pending, unexpired invitations.
      used: memberSet.size + pendingInvites,
      // the same seat-limit rule the invite command and the billing status payload resolve
      // (B7 review P1): the effective plan's limit, with the raw fields only as a floor
      limit: seatLimitFor(plan, ws.maxSeats),
    },
    storageMb: {
      used: Number(ws.currentStorageMb) || 0,
      limit: Number(ws.maxStorageMb) || planFor(plan).limits.storageMb,
    },
    assistant,
    connectedApps: { apps: Number(appsRes.rows[0]?.apps || 0), requests: Number(appsRes.rows[0]?.requests || 0), proposals: Number(appsRes.rows[0]?.proposals || 0) },
  };
}

/** G-27: one recent assistant turn as the usage screen may show it. Only these fields; never text, tokens, cost or who asked. */
export interface RecentAssistantTurn {
  at: string;
  path: string;
  model: string | null;
  /** model calls the turn made */
  steps: number;
  /** Credits charged for this settled turn; 0 for a failed turn or a no-model answer; null for older rows without a settled credit value. */
  chargedCredits: number | null;
  ok: boolean;
}

export const RECENT_TURNS_MAX = 50;

/**
 * G-27 (#1205): this workspace's latest settled assistant turns, newest first, at most `limit` (1–50).
 * The traces table also holds other AI traces and unsettled reservations: only `ASSISTANT_TURN` rows
 * are read, and reservations (still running, or lapsed) are left out.
 */
export async function recentAssistantTurns(db: Firestore, workspaceId: string, limit = 20): Promise<RecentAssistantTurn[]> {
  requireLiveDb(db, 'Assistant usage');
  const { rows } = await db.pool.query<{ at: string; t: Record<string, unknown>; credits: unknown }>(
    `select data->>'timestamp' as at, data->'assistantTurn' as t, data->'aiCredits' as credits from ${db.tableSource('billingLedgerTraces')} where workspace_id=$1 and data->>'algorithmName'='ASSISTANT_TURN' and data->'assistantTurn'->>'reserved' is distinct from 'true' order by 1 desc limit $2`,
    [workspaceId, Math.min(RECENT_TURNS_MAX, Math.max(1, Math.trunc(limit) || 20))]);
  const nonNegative = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  // only these fields leave the server; provider cost and estimated cost stay inside the server
  return rows.map(({ at, t, credits }) => ({ at, path: String(t.path ?? 'unknown'), model: (t.model as string) ?? null, steps: Number(t.modelCalls) || 0,
    chargedCredits: nonNegative(credits), ok: t.ok !== false }));
}

/**
 * Takes one model turn from this month's allowance before the model is called, so turns that arrive
 * together cannot all pass the check and overspend it. In one transaction holding a per-workspace
 * advisory lock (it holds across server instances, and is released by commit or rollback) it reads the
 * usage, refuses at the limit, or stores a reservation row that counts as a model turn at once;
 * `recordAssistantTurn(..., id)` later replaces it with the real metric. The read and the write use
 * the connection that holds the lock, so the holder never needs a second pool slot and waiters (who
 * wait inside PostgreSQL, up to `lock_timeout`) cannot starve it. The turn count is exact; the cents
 * limit can be passed by the cost of the turns that were already running when it was reached.
 */
export async function reserveAssistantModelTurn(db: Firestore, workspaceId: string, uid: string, ws: Record<string, unknown>, now = new Date()):
  Promise<{ id: string; usage: AssistantUsage | null } | { refusal: NonNullable<ReturnType<typeof assistantLimitRefusal>> }> {
  requireLiveDb(db, 'Assistant allowance');
  // resolved before the dedicated connection is taken, so the holder never needs a second pool slot (#1335 A3)
  const grantState = await workspaceGrantState(db, ws, workspaceId, now);
  const client = await db.pool.connect();
  try {
    await client.query('begin');
    await client.query(`set local lock_timeout = '5s'`);
    await client.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [`assistant-allowance:${workspaceId}`]);
    const usage = await assistantUsage(db, workspaceId, ws, now, client, grantState.bypassed, grantState.tester, grantState.covering);
    const refusal = usage ? assistantLimitRefusal(usage) : null;
    if (refusal) {
      await client.query('rollback');
      return { refusal };
    }
    const id = `trace-${randomUUID()}`;
    // hold at most what is left, so turns asked together can never hold more than the balance between them
    const c = usage?.credits;
    const hold = c && !c.unlimited ? Math.min(RESERVED_TURN_CREDITS, Math.max(0, c.included + c.granted - c.used)) : RESERVED_TURN_CREDITS;
    const row = {
      id, workspaceId, uid, algorithmName: 'ASSISTANT_TURN', timestamp: now.toISOString(), calls: [],
      // counts as one model turn until the turn's own metric replaces it
      assistantTurn: { reserved: true, path: 'model', modelCalls: 1, inputTokens: 0, outputTokens: 0, costCents: 0, ok: false },
      // credits held until settlement, so a turn asked at the same moment sees them as spent
      aiCredits: hold,
    };
    await client.query(`insert into ${db.tableSource('billingLedgerTraces')} (id, data) values ($1, $2::jsonb)`, [id, JSON.stringify(row)]);
    await client.query('commit');
    return { id, usage };
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
