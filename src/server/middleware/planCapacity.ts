import { randomUUID } from 'node:crypto';
import { errorMessage, requestUser } from '../auth/requestUser';
import express from 'express';
import { PLANS, planFor, seatLimitFor, type PlanLimits } from '../../lib/plans';
import { aiCreditBalance, RESERVED_TURN_CREDITS, type AiCreditBalance } from '../../lib/aiCredits';
import { aiSpendBypassed, resolveEffectiveEntitlement, type PlatformGrantRecord } from '../../lib/entitlements';
import { getDb, requireLiveDb } from '../db/firestore';
import type { Firestore } from '../db/firestore';
import { monthlyEntriesUsed, monthlyEntryLimit } from '../quotaMeter';
import { workspaceGrantState, workspaceOwnerUids } from '../services/platformGrantService';
import { effectiveGrantAiCredits } from '../services/platformGrantCredits';
import { pendingInviteSeats, resolveWorkspaceSeatPolicy } from '../services/workspaceSeatPolicy';

export type MeteredResource =
  | 'entities'
  | 'firmClients'
  | 'paymentVolume'
  | 'seats'
  | 'storage'
  | 'transactions';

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
        if (!wsData.apiQuotaMonthlyLimitCents) {
          return next();
        }
        const txCap = monthlyEntryLimit(wsData)!;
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
      } else if (resource === 'paymentVolume') {
        if (wsData.maxMonthlyPaymentVolumeCents && Number(wsData.currentMonthPaymentVolumeCents || 0) >= Number(wsData.maxMonthlyPaymentVolumeCents)) {
          return res.status(402).json({
            status: 'error',
            message: 'Payment Required: Monthly payment volume limit reached.',
            code: 'PAYMENT_VOLUME_CAPACITY_EXCEEDED',
            cap: Number(wsData.maxMonthlyPaymentVolumeCents),
            current: Number(wsData.currentMonthPaymentVolumeCents || 0),
          });
        }
      } else if (resource === 'seats') {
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
  planSource: string;
  grantExpiresAt: string | null;
  tester: boolean;
  hasSubscription: boolean;
  paymentStatus: string | null;
  unlimited: boolean;
  entries: { used: number; limit: number | null };
  entities: { used: number; limit: number };
  firmClients: { used: number; limit: number };
  paymentVolumeCents: { used: number; limit: number; platformFeeBps: number; reliable: false };
  seats: { used: number; limit: number };
  storageMb: { used: number; limit: number };
  assistant: AssistantUsage;
}

export interface AssistantUsage {
  month: string;
  turns: number;
  modelTurns: number;
  inputTokens: number;
  outputTokens: number;
  costCents: number;
  unpricedTurns: number;
  limits: { modelTurns: number; costCents: number } | null;
  credits?: AiCreditBalance;
}

type Runner = Pick<Firestore['pool'], 'query'>;
const HOLD_LAPSES_AFTER_MS = 10 * 60 * 1000;

export async function assistantUsage(db: Firestore, workspaceId: string, ws?: Record<string, unknown>, now = new Date(), runner: Runner = db.pool, spendBypassed?: boolean, testerGrant = false, coveringGrants?: PlatformGrantRecord[]): Promise<AssistantUsage | null> {
  requireLiveDb(db, 'Assistant usage');
  const workspace = ws ?? (await db.collection('workspaces').doc(workspaceId).get()).data();
  if (!workspace) return null;
  let bypassed: boolean;
  let isTesterGrant = testerGrant;
  let covering: PlatformGrantRecord[];
  if (spendBypassed !== undefined) {
    bypassed = spendBypassed;
    covering = coveringGrants ?? (await workspaceGrantState(db, workspace, workspaceId, now)).covering;
  } else {
    const state = await workspaceGrantState(db, workspace, workspaceId, now);
    bypassed = state.bypassed;
    isTesterGrant = state.tester;
    covering = state.covering;
  }
  const assistantSpendBypassed = aiSpendBypassed(bypassed, isTesterGrant);
  const month = now.toISOString().slice(0, 7);
  const { rows } = await runner.query<{ turns: number; model_turns: number; input: string; output: string; cents: string | null; unpriced: number; credits: string; legacy_cents: string }>(
    `select count(*)::int as turns,
            count(*) filter (where (data->'assistantTurn'->>'modelCalls')::int > 0)::int as model_turns,
            coalesce(sum((data->'assistantTurn'->>'inputTokens')::bigint), 0)::text as input,
            coalesce(sum((data->'assistantTurn'->>'outputTokens')::bigint), 0)::text as output,
            coalesce(sum((data->'assistantTurn'->>'costCents')::numeric), 0)::text as cents,
            count(*) filter (where (data->'assistantTurn'->>'modelCalls')::int > 0 and data->'assistantTurn'->'costCents' = 'null'::jsonb)::int as unpriced,
            -- AI credits: what each successful turn was charged when settled; older rows (before credits)
            -- are priced at today's markup. A failed turn is never charged.
            -- a hold whose turn never settled (the server stopped, or the settling write failed) lapses after 10 minutes
            (coalesce(sum((data->>'aiCredits')::numeric) filter (where data ? 'aiCredits'
              and not (coalesce(data->'assistantTurn'->>'reserved', '') = 'true' and data->>'timestamp' < $3)), 0)
              + coalesce(sum((data->>'creditHold')::numeric) filter (where data->>'settlementState' = 'partial'
                and data->>'timestamp' >= $3), 0))::text as credits,
            coalesce(sum((data->'assistantTurn'->>'costCents')::numeric) filter (where not data ? 'aiCredits'
              and coalesce((data->'assistantTurn'->>'ok')::boolean, true)), 0)::text as legacy_cents
       from ${db.tableSource('billingLedgerTraces')}
      where workspace_id = $1 and data->>'algorithmName' = 'ASSISTANT_TURN' and left(data->>'timestamp', 7) = $2`,
    [workspaceId, month, new Date(now.getTime() - HOLD_LAPSES_AFTER_MS).toISOString()]);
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
    unpricedTurns: row?.unpriced ?? 0,
    limits: assistantSpendBypassed || workspace.aiUnlimited === true ? null : {
      modelTurns: Number(workspace.maxAssistantModelTurns || 0) || limits.assistantModelTurnsPerMonth,
      costCents: Number(workspace.maxAssistantCents || 0) || limits.assistantCentsPerMonth,
    },
    credits: withBypassUnlimited(
      aiCreditBalance(
        { ...workspace, ...grantCreditsFields(workspace, covering, now), plan: enforcedPlan, bypassBilling: assistantSpendBypassed },
        Number(row?.legacy_cents ?? 0), now, Number(row?.credits ?? 0),
      ),
      assistantSpendBypassed),
  };
}

function withBypassUnlimited(balance: AiCreditBalance, bypassed: boolean): AiCreditBalance {
  return bypassed && !balance.unlimited ? { ...balance, unlimited: true } : balance;
}

function grantCreditsFields(workspace: Record<string, unknown>, covering: PlatformGrantRecord[], now: Date): Record<string, unknown> {
  const mirror = effectiveGrantAiCredits(workspace, covering, now);
  return mirror.owned ? { aiCreditsGranted: mirror.granted, aiCreditsGrantedMonth: mirror.month } : {};
}

export function assistantLimitRefusal(usage: AssistantUsage): { code: 'ASSISTANT_LIMIT_REACHED'; message: string; usage: AssistantUsage } | null {
  if (!usage.limits) return null;
  const credits = usage.credits;
  const turnsOut = usage.modelTurns >= usage.limits.modelTurns;
  const centsOut = !credits && usage.costCents >= usage.limits.costCents;
  const creditsOut = !!credits && !credits.unlimited && credits.included + credits.granted - credits.used <= 0;
  if (!turnsOut && !centsOut && !creditsOut) return null;
  const what = turnsOut ? `all ${usage.limits.modelTurns} assistant answers` : creditsOut ? 'this month’s AI credits' : 'the assistant allowance';
  return {
    code: 'ASSISTANT_LIMIT_REACHED',
    message: `This workspace has used ${what} included in its plan for ${usage.month}. Questions the books answer directly (balances, totals, an invoice by number) still work. To ask the assistant more this month, upgrade the plan in Settings → Billing & Plan; the allowance resets on the 1st.`,
    usage,
  };
}

export async function workspaceUsage(db: Firestore, workspaceId: string): Promise<WorkspaceUsage | null> {
  requireLiveDb(db, 'Workspace usage');
  const ws = (await db.collection('workspaces').doc(workspaceId).get()).data();
  if (!ws) return null;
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

  const [txRes, groupRes, clientRes, payRes] = await Promise.all([
    db.pool.query(
      `select coalesce(max((data->>'count')::int), 0) as n
         from ${db.tableSource('quotaMeters')}
        where workspace_id = $1 and data->>'month' = $2`,
      [workspaceId, currentMonth],
    ),
    ownerUid
      ? db.pool.query(
          `select coalesce(max(jsonb_array_length(coalesce(data->'workspaceIds', '[]'::jsonb))), 1)::int as n
             from ${db.tableSource('workspaceGroups')}
            where data->>'ownerUid' = $1`,
          [ownerUid],
        )
      : Promise.resolve({ rows: [{ n: 1 }] }),
    ownerUid
      ? db.pool.query(
          `select count(*)::int as n
             from ${db.tableSource('workspaces')}
            where data->>'uid' = $1
               or coalesce(data->'members', '[]'::jsonb) ? $1
               or (data->'roles' ? $1)`,
          [ownerUid],
        )
      : Promise.resolve({ rows: [{ n: 1 }] }),
    db.pool.query(
      `select coalesce(sum((data->>'amountCents')::bigint), 0)::bigint as vol
         from ${db.tableSource('payments')}
        where workspace_id = $1
          and coalesce(data->>'status', 'completed') not in ('void', 'failed')
          and left(coalesce(data->>'paymentDate', data->>'date', ''), 7) = $2`,
      [workspaceId, currentMonth],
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
      used: Math.max(1, Number(groupRes.rows[0]?.n || 1)),
      limit: Number(ws.maxEntities || 0) || (limits.entities + Number(ws.extraEntities || 0)),
    },
    firmClients: {
      used: Math.max(1, Number(clientRes.rows[0]?.n || 1)),
      limit: Number(ws.maxFirmClients || 0) || (limits.firmClients + Number(ws.extraFirmClients || 0)),
    },
    paymentVolumeCents: {
      used: Number(payRes.rows[0]?.vol || 0),
      limit: Number(ws.maxMonthlyPaymentVolumeCents || 0) || limits.paymentVolumeCents,
      platformFeeBps: limits.platformFeeBps,
      reliable: false,
    },
    seats: {
      used: memberSet.size + pendingInvites,
      limit: seatLimitFor(plan, ws.maxSeats),
    },
    storageMb: {
      used: Number(ws.currentStorageMb) || 0,
      limit: Number(ws.maxStorageMb) || planFor(plan).limits.storageMb,
    },
    assistant,
  };
}

export interface RecentAssistantTurn {
  at: string;
  path: string;
  model: string | null;
  steps: number;
  costCents: number | null;
  ok: boolean;
}

export const RECENT_TURNS_MAX = 50;

export async function recentAssistantTurns(db: Firestore, workspaceId: string, limit = 20): Promise<RecentAssistantTurn[]> {
  requireLiveDb(db, 'Assistant usage');
  const { rows } = await db.pool.query<{ at: string; t: Record<string, unknown> }>(
    `select data->>'timestamp' as at, data->'assistantTurn' as t from ${db.tableSource('billingLedgerTraces')} where workspace_id=$1 and data->>'algorithmName'='ASSISTANT_TURN' and data->'assistantTurn'->>'reserved' is distinct from 'true' order by 1 desc limit $2`,
    [workspaceId, Math.min(RECENT_TURNS_MAX, Math.max(1, Math.trunc(limit) || 20))]);
  return rows.map(({ at, t }) => ({ at, path: String(t.path ?? 'unknown'), model: (t.model as string) ?? null, steps: Number(t.modelCalls) || 0, costCents: typeof t.costCents == 'number' ? t.costCents : null, ok: t.ok !== false }));
}

export async function reserveAssistantModelTurn(db: Firestore, workspaceId: string, uid: string, ws: Record<string, unknown>):
  Promise<{ id: string; usage: AssistantUsage | null } | { refusal: NonNullable<ReturnType<typeof assistantLimitRefusal>> }> {
  requireLiveDb(db, 'Assistant allowance');
  const grantState = await workspaceGrantState(db, ws, workspaceId);
  const client = await db.pool.connect();
  try {
    await client.query('begin');
    await client.query(`set local lock_timeout = '5s'`);
    await client.query(`select pg_advisory_xact_lock(hashtextextended($1, 0))`, [`assistant-allowance:${workspaceId}`]);
    const usage = await assistantUsage(db, workspaceId, ws, new Date(), client, grantState.bypassed, grantState.tester, grantState.covering);
    const refusal = usage ? assistantLimitRefusal(usage) : null;
    if (refusal) {
      await client.query('rollback');
      return { refusal };
    }
    const id = `trace-${randomUUID()}`;
    const c = usage?.credits;
    const hold = c && !c.unlimited ? Math.min(RESERVED_TURN_CREDITS, Math.max(0, c.included + c.granted - c.used)) : RESERVED_TURN_CREDITS;
    const row = {
      id, workspaceId, uid, algorithmName: 'ASSISTANT_TURN', timestamp: new Date().toISOString(), calls: [],
      assistantTurn: { reserved: true, path: 'model', modelCalls: 1, inputTokens: 0, outputTokens: 0, costCents: 0, ok: false },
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
