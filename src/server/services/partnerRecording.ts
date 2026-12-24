/**
 * #1470 E14/E16/E19 (docs/PLAN.md §21, §22): an outside assistant records work inside the owner's limits.
 *
 * The switch, its amount and its marks are the same as §20 step 3 (`recordingLimitOn`): off at the start; the owner
 * picks an "always ask me above this" amount (and optional day total); anything LedgerFlow is not sure about waits for
 * a person. The allowed names, amount rules and exchange rate check live in one place that does not know who asks.
 *
 * This module only decides whether a prepared step is inside the owner's limits and fingerprints the prepared work.
 * Recording itself goes through `reviewSandbox` accept, the same path a person's yes takes.
 */
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import {
  AGENT_GRANTS_COLLECTION, AgentGrantRefused, grantEffectiveStatus, publicGrantView, requireWorkspaceOwner, type AgentGrantRecord,
} from '../auth/agentGrant';
import { writeServerAuditLog } from './auditLogService';
import type { SandboxReview } from '../commands/sandboxReview';
import { isUnresolved } from '../commands/sandboxReviewPlan';
import { parentsOf } from '../commands/sandboxRebuild';
import type { StoredStep } from '../db/pg/sandboxReviewStore';
import type { PartnerGrantPublic } from '../../lib/agentPartnerContract';
import type { RecordMatchesSwitchWithDaily, RecordingLimit } from '../../lib/scheduledWork';
import { recordingLimitOn } from '../../lib/scheduledWork';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { requestPayloadHash } from '../utils/idempotency';
import { summarizeAmounts, type PlanAccount } from '../commands/sandboxReviewPlan';
import { convertMinorUnits } from '../../lib/currencyMinorUnits';
import { dayRateOf } from './dayRateService';
import {
  DEFAULT_RECORDING_GROUPS, RECORDING_GROUPS, recordingCommandProblem, recordingGroupOf, recordingRuleOf, type RecordingGroup,
} from '../../lib/recordingRules';

export type PartnerRecordingMode = 'record_alone' | 'through_app';

/** The live switch for one mode, or null when it is off or not whole (same rule as §20 step 3). */
export function partnerRecordingLimit(grant: AgentGrantRecord, mode: PartnerRecordingMode, workspace: Record<string, unknown>): RecordingLimit | null {
  const home = bookCurrencyFrom(workspace as never) ?? '';
  return recordingLimitOn(mode === 'record_alone' ? grant.recordAlone : grant.throughApp, home);
}

/** The groups this connection may record; missing means the default everyday groups. */
export function partnerRecordingGroups(grant: AgentGrantRecord): readonly RecordingGroup[] {
  return grant.recordingGroups !== undefined ? grant.recordingGroups : DEFAULT_RECORDING_GROUPS;
}

export function recordingDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function recordedTodayCents(grant: AgentGrantRecord, now: number): number {
  return grant.recordingDaily?.day === recordingDay(now) ? grant.recordingDaily.acceptedCents : 0;
}

/** Only steps the review says are ready, and never a step whose earlier required step is not recorded with it. */
export function recordableIds(review: SandboxReview, allowed: ReadonlySet<string>): string[] {
  const ready = new Set(review.plan?.readyStepIds ?? []);
  const active = review.steps.filter(isUnresolved);
  // A changed draft is shown again with its refreshed revision. Confirming that revision accepts a step whose
  // effect changed, which the review marks needs-recheck until it is confirmed again.
  const reconfirmed = new Set(active.filter(step => step.state === 'needs-recheck').map(step => step.id));
  const kept = new Set([...allowed].filter(id => ready.has(id) || reconfirmed.has(id)));
  let dropped = true;
  while (dropped) {
    dropped = false;
    for (const id of [...kept]) {
      const step = active.find(row => row.id === id);
      if (!step || parentsOf(step, active).some(parent => !kept.has(parent))) { kept.delete(id); dropped = true; }
    }
  }
  return [...kept];
}

/** The part of the selection that fits under the optional per-day amount, counting what was already recorded today. */
export function dailyAllowedIds(ids: readonly string[], perDayCents: number | undefined, spentTodayCents: number,
  converted: ReadonlyMap<string, number>): string[] {
  if (!perDayCents) return [...ids];
  let spent = spentTodayCents;
  const kept: string[] = [];
  for (const id of ids) {
    const cents = converted.get(id) ?? 0;
    if (spent + cents > perDayCents) continue;
    spent += cents;
    kept.push(id);
  }
  return kept;
}

/** The name is on the allowed list, and its input does not turn it into paying, a paid document or a correction. */
export function partnerMayRecordCommand(command: string, input?: unknown): boolean {
  if (input === undefined) return recordingRuleOf(command) === 'amount' || recordingRuleOf(command) === 'no_amount';
  return recordingCommandProblem(command, input).ok;
}

/** The exact effect the app shows the person. Any change to a step's wording, posting, amounts or state changes it. */
export function draftEffectHash(draftId: string, steps: readonly StoredStep[]): string {
  return requestPayloadHash([draftId, steps.map(step => ({
    id: step.id, command: step.command, input: step.input, preview: step.preview, state: step.state,
    failureReason: step.failureReason, inverse: step.inverse,
  }))]);
}

const asObject = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const isoDate = (value: unknown): string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : '';

/** The customers and vendors a step depends on, when it names one. */
function partyRefs(step: StoredStep): Array<{ collection: 'customers' | 'vendors'; id?: string; name?: string }> {
  const input = asObject(step.input) ?? {};
  const doc = asObject(step.command === 'bill.create' ? input.bill
    : step.command === 'invoice.create' ? input.invoice
      : step.command === 'vendorcredit.create' ? input.vendorCredit
        : step.command === 'creditnote.create' ? input.creditNote : input) ?? {};
  const refs: Array<{ collection: 'customers' | 'vendors'; id?: string; name?: string }> = [];
  const vendorId = text(doc.vendorId); const vendorName = text(doc.vendorName);
  const customerId = text(doc.customerId); const customerName = text(doc.customerName);
  if (vendorId || vendorName) refs.push({ collection: 'vendors', ...(vendorId ? { id: vendorId } : {}), ...(vendorName ? { name: vendorName } : {}) });
  if (customerId || customerName) refs.push({ collection: 'customers', ...(customerId ? { id: customerId } : {}), ...(customerName ? { name: customerName } : {}) });
  return refs;
}

async function partyIsNew(db: Firestore, workspaceId: string, step: StoredStep): Promise<boolean> {
  if (step.command === 'customer.create' || step.command === 'vendor.create') return true;
  for (const ref of partyRefs(step)) {
    if (!ref.id || ref.id.startsWith('unverified:')) return true;
    const row = (await db.collection(ref.collection).doc(ref.id).get()).data();
    if (!row || row.workspaceId !== workspaceId) return true;
  }
  return false;
}

/** The workspace chart accounts the review plan uses to read cash and posting lines the same way. */
export async function partnerChartAccounts(db: Firestore, workspaceId: string): Promise<PlanAccount[]> {
  const snap = await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() }) as PlanAccount);
}

export interface RecordableAnswer { ok: boolean; reason?: string; convertedCents?: number }

interface StepMoneyFacts { amountCents?: number; currency: string; rate?: number; paymentRate?: number; date?: string; problem?: string }

/** Amount, currency, exchange rate and date of a prepared step, read from the same input the app sent. */
async function stepMoneyFacts(db: Firestore, workspaceId: string, step: StoredStep, home: string, accounts: readonly PlanAccount[]): Promise<StepMoneyFacts> {
  const wrapper = asObject(step.input) ?? {};
  const docKey = step.command === 'bill.create' ? 'bill'
    : step.command === 'invoice.create' || step.command === 'estimate.convert' ? 'invoice'
      : step.command === 'creditnote.create' ? 'creditNote'
        : step.command === 'vendorcredit.create' ? 'vendorCredit' : undefined;
  const doc = docKey ? asObject(wrapper[docKey]) : step.command === 'estimate.save' ? wrapper : undefined;
  const transaction = asObject(wrapper.transaction);
  let currency = text(doc?.currency) || text(transaction?.currency) || text(wrapper.currency) || home;
  const rawRate = doc?.exchangeRate ?? transaction?.exchangeRate ?? wrapper.exchangeRate;
  const validRate = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
  let rate = validRate(rawRate);
  let paymentRate: number | undefined;
  let problem: string | undefined;
  let documentDate = isoDate(doc?.date) || isoDate(transaction?.date);
  // A spread carries the currency and rate of the bill or invoice it names.
  if (step.command === 'bill.spread' || step.command === 'invoice.spread') {
    const collection = step.command === 'bill.spread' ? 'bills' : 'invoices';
    const documentId = text(step.command === 'bill.spread' ? wrapper.billId : wrapper.invoiceId);
    const named = documentId ? (await db.collection(collection).doc(documentId).get()).data() : undefined;
    if (!documentId || !named || named.workspaceId !== workspaceId) {
      problem = 'The currency of the bill or invoice being spread could not be read, so it waits for a person';
    } else {
      currency = text(named.currency) || home;
      rate = validRate(named.exchangeRate);
      documentDate = isoDate(named.date) || documentDate;
    }
  }
  // A customer payment has no currency of its own: it is in the currency and at the rate of the documents it pays.
  if (step.command === 'payment.receive' && !problem) {
    paymentRate = validRate(wrapper.paymentExchangeRate);
    const allocations = Array.isArray(wrapper.allocations) ? wrapper.allocations : [];
    if (allocations.length > 0) {
      let allocationCurrency: string | undefined;
      let allocationRate: number | undefined;
      for (const allocation of allocations) {
        const row = asObject(allocation);
        const documentType = text(row?.documentType);
        const documentId = text(row?.documentId);
        const collection = documentType === 'invoice' ? 'invoices' : documentType === 'bill' ? 'bills' : '';
        const document = collection && documentId ? (await db.collection(collection).doc(documentId).get()).data() : undefined;
        const docCurrency = text(document?.currency);
        if (!document || document.workspaceId !== workspaceId || !collection || (documentType !== 'invoice' && !docCurrency)) {
          problem = 'The currency of an allocation being paid could not be read, so it waits for a person';
          break;
        }
        const resolvedCurrency = docCurrency || home;
        const resolvedRate = validRate(document.exchangeRate);
        if (allocationCurrency !== undefined && (resolvedCurrency !== allocationCurrency || resolvedRate !== allocationRate)) {
          problem = 'One payment can only pay documents in the same currency and rate, so it waits for a person';
          break;
        }
        allocationCurrency = resolvedCurrency;
        allocationRate = resolvedRate;
      }
      if (!problem) {
        currency = allocationCurrency || home;
        rate = allocationRate;
        if (currency !== home && paymentRate === undefined) {
          problem = 'A payment in another currency needs its exchange rate, so it waits for a person';
        }
      }
    }
  }
  const date = documentDate || isoDate(wrapper.date) || isoDate(wrapper.paymentDate) || isoDate(step.preview.effectiveDate);
  let amount: number | undefined;
  const positive = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
  if (doc) amount = positive(doc.amountCents);
  if (amount === undefined && step.command === 'payment.receive') amount = positive(wrapper.amountCents);
  if (amount === undefined && step.command === 'estimate.save') amount = positive(wrapper.amountCents);
  if (amount === undefined && (step.command === 'bill.spread' || step.command === 'invoice.spread')) amount = positive(wrapper.amountCents);
  if (amount === undefined && step.command === 'reconciliations.banklinesplit' && Array.isArray(wrapper.splits)) {
    const total = wrapper.splits.reduce((sum, row) => sum + (positive(asObject(row)?.amountCents) ?? 0), 0);
    if (total > 0) amount = total;
  }
  if (amount === undefined) {
    const rows = summarizeAmounts([step], home, { accounts });
    const row = rows.find(item => item.currency === currency) ?? rows[0];
    if (row && row.acceptedCents > 0 && !row.unestablishedStepIds.includes(step.id)) {
      amount = row.acceptedCents;
      currency = row.currency;
    }
  }
  return { ...(amount === undefined ? {} : { amountCents: amount }), currency, ...(rate === undefined ? {} : { rate }),
    ...(paymentRate === undefined ? {} : { paymentRate }), ...(date ? { date } : {}), ...(problem ? { problem } : {}) };
}

export type DayRateLookup = (currency: string, home: string, date: string) => Promise<number | undefined>;
export interface RecordRuleOptions { now?: number; dayRate?: DayRateLookup; groups?: readonly RecordingGroup[] | null }

/**
 * Inside the owner's limits: an allowed name, an amount that is known (or a name in the no-amount list), a checked
 * exchange rate for work in another currency, an amount in the books' currency inside the limit, a known party and
 * nothing unsure. This function does not know who is asking, so Flo can call it later.
 */
export async function stepMayRecordAlone(db: Firestore, workspaceId: string, home: string, step: StoredStep, limit: RecordingLimit,
  accounts: readonly PlanAccount[], options: RecordRuleOptions = {}): Promise<RecordableAnswer> {
  if (!home || limit.currency !== home) return { ok: false, reason: 'The limit was set in another currency' };
  const group = recordingGroupOf(step.command);
  if (!group) return { ok: false, reason: 'This kind of work has no group, so it waits for a person' };
  const groups = options.groups ?? null;
  if (groups && !groups.includes(group)) return { ok: false, reason: 'This group of work waits for a person' };
  const rule = recordingRuleOf(step.command);
  if (!rule) return { ok: false, reason: 'This kind of work always waits for a person' };
  const problem = recordingCommandProblem(step.command, step.input);
  if (!problem.ok) return { ok: false, reason: problem.reason };
  if (rule === 'no_amount') {
    if (await partyIsNew(db, workspaceId, step)) return { ok: false, reason: 'A new customer or vendor always waits for a person' };
    return { ok: true, convertedCents: 0 };
  }
  const facts = await stepMoneyFacts(db, workspaceId, step, home, accounts);
  if (facts.problem) return { ok: false, reason: facts.problem };
  if (!facts.amountCents) return { ok: false, reason: 'No amount was found for this work, so it waits for a person' };
  let convertedCents = facts.amountCents;
  if (facts.currency && facts.currency !== home) {
    if (!facts.rate) return { ok: false, reason: 'Work in another currency without an exchange rate waits for a person' };
    const date = facts.date || recordingDay(options.now ?? Date.now());
    const lookup = options.dayRate ?? dayRateOf;
    let dayRate: number | undefined;
    try { dayRate = await lookup(facts.currency, home, date); } catch { dayRate = undefined; }
    if (!dayRate || !Number.isFinite(dayRate) || dayRate <= 0) {
      return { ok: false, reason: 'No exchange rate to compare with was found for that day, so it waits for a person' };
    }
    const rates = [facts.rate, ...(facts.paymentRate === undefined ? [] : [facts.paymentRate])];
    if (rates.some(rate => Math.abs(rate - dayRate) / dayRate > 0.05)) {
      return { ok: false, reason: 'The exchange rate is more than 5 percent from that day’s rate, so it waits for a person' };
    }
    convertedCents = convertMinorUnits(facts.amountCents, Math.max(...rates, dayRate), facts.currency, home);
  }
  if (convertedCents > limit.askAboveCents) return { ok: false, reason: 'Above the owner’s limit' };
  if (await partyIsNew(db, workspaceId, step)) return { ok: false, reason: 'A new customer or vendor always waits for a person' };
  return { ok: true, convertedCents };
}

export const agentRecordingSchema = z.object({
  mode: z.enum(['record_alone', 'through_app']),
  enabled: z.boolean(),
  /** required when turning on: the amount above which LedgerFlow always asks, in the books' own currency's smallest unit */
  askAboveCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  /** optional: everything this connection records in one day, in the books' currency's smallest unit */
  askAbovePerDayCents: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
  /** groups of work this connection may record; omitted means the default everyday groups */
  groups: z.array(z.enum(RECORDING_GROUPS)).max(RECORDING_GROUPS.length).optional(),
}).strict().superRefine((value, ctx) => {
  if (value.enabled && value.askAboveCents === undefined) ctx.addIssue({ code: 'custom', path: ['askAboveCents'], message: 'Give the amount above which it always asks' });
  if (value.groups && new Set(value.groups).size !== value.groups.length) ctx.addIssue({ code: 'custom', path: ['groups'], message: 'List each group once' });
});
export type AgentRecordingInput = z.infer<typeof agentRecordingSchema>;

/** The next recording switch: keep the day total on an omitted value, remove it on null, and never carry it to another currency. */
export function nextAgentRecordingSwitch(previous: RecordMatchesSwitchWithDaily | undefined, input: Pick<AgentRecordingInput, 'enabled' | 'askAboveCents' | 'askAbovePerDayCents'>,
  currency: string, byUid: string, at: string): RecordMatchesSwitchWithDaily {
  const { askAbovePerDayCents: _previousDay, ...rest } = previous ?? {};
  const priorPerDay = previous?.currency === currency ? previous.askAbovePerDayCents : undefined;
  const requested = input.askAbovePerDayCents === undefined ? priorPerDay : input.askAbovePerDayCents ?? undefined;
  const perDay = typeof requested === 'number' && Number.isSafeInteger(requested) && requested > 0 ? requested : undefined;
  return { ...rest, enabled: input.enabled, byUid, at,
    ...(input.enabled ? { askAboveCents: input.askAboveCents!, currency } : {}),
    ...(perDay ? { askAbovePerDayCents: perDay } : {}) };
}

/**
 * E14/E16 (docs/PLAN.md §21, §22): the owner sets, changes or turns off recording for one connection. Off at the start;
 * turning it on asks for one amount, with no built-in one. The same rule and limits as §20 step 3 (`recordingLimitOn`).
 */
export async function setAgentRecording(
  db: Firestore,
  workspaceId: string,
  grantId: string,
  actor: { uid: string; email?: string },
  input: AgentRecordingInput,
  now = Date.now(),
): Promise<PartnerGrantPublic> {
  const workspace = await requireWorkspaceOwner(db, workspaceId, actor.uid);
  const ref = db.collection(AGENT_GRANTS_COLLECTION).doc(grantId);
  const at = new Date(now).toISOString();
  let saved: AgentGrantRecord | undefined;
  await db.runTransaction(async tx => {
    const grant = (await tx.get(ref)).data() as AgentGrantRecord | undefined;
    if (!grant || grant.workspaceId !== workspaceId) throw new AgentGrantRefused('Connected app not found', 404, 'NOT_FOUND');
    if (grantEffectiveStatus(grant, now) === 'revoked') throw new AgentGrantRefused('This grant was revoked', 409, 'AGENT_GRANT_REVOKED');
    const currency = bookCurrencyFrom(workspace as never) ?? '';
    const key = input.mode === 'record_alone' ? 'recordAlone' : 'throughApp';
    if (input.enabled && !currency) throw new AgentGrantRefused('Set the currency of these books first', 409, 'CURRENCY_REQUIRED');
    if (input.enabled && (!grant.operations.includes('drafts.prepare') || !grant.operations.includes('drafts.record'))) {
      throw new AgentGrantRefused('Allow this connection to prepare and record drafts first', 409, 'OPERATION_NOT_GRANTED', { required: ['drafts.prepare', 'drafts.record'] });
    }
    const previous = grant[key];
    const next = nextAgentRecordingSwitch(previous, input, currency, actor.uid, at);
    const perDay = next.askAbovePerDayCents;
    const groups = input.groups ? RECORDING_GROUPS.filter(group => input.groups!.includes(group)) : grant.recordingGroups;
    const nextGrant: AgentGrantRecord = { ...grant, [key]: next, updatedAt: at, ...(groups ? { recordingGroups: groups } : {}) };
    saved = nextGrant;
    tx.set(ref, nextGrant, { merge: false });
    await writeServerAuditLog({
      workspaceId, uid: actor.uid, ...(actor.email ? { email: actor.email } : {}),
      action: 'AGENT_RECORDING_CHANGED', entityType: 'agentGrant', entityId: grantId,
      details: {
        description: `${input.enabled ? 'Turned on' : 'Turned off'} recording ${input.mode === 'record_alone' ? 'alone' : 'through the app'} for "${grant.clientName}"${input.enabled ? `, always asking above ${input.askAboveCents} ${currency}` : ''}${input.enabled && perDay ? `, and above ${perDay} ${currency} a day` : ''}`,
        mode: input.mode, enabled: input.enabled, askAboveCents: input.enabled ? input.askAboveCents : previous?.askAboveCents ?? null,
        ...(perDay ? { askAbovePerDayCents: perDay } : {}), ...(groups ? { groups } : {}),
        currency: input.enabled ? currency : previous?.currency ?? null, clientId: grant.clientId, clientName: grant.clientName,
      },
    }, { db, tx });
  });
  return publicGrantView(saved!, now);
}
