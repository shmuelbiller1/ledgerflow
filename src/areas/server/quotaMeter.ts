/**
 * QT1 (#1337 / FINDINGS PR-017): the API transaction quota's meter.
 *
 * The quota (`apiQuotaMonthlyLimitCents`) used to be enforced as `count(*)` of every `transactions` row in the
 * workspace, ever: invoice accruals, payments, cost of goods sold and reversals were counted while only the
 * manual journal paths were refused, so a workspace that had posted 30 invoices was refused its first manual
 * journal. It now meters what it refuses — the journal entries saved by the paths the quota gates
 * (`journal.create`, `POST /transactions`, `POST /transactions/batch-create`, and the sandbox steps that
 * replay them) — for the current UTC month.
 *
 * The meter is a counter document, one per workspace per month, not a count of the ledger:
 *
 *  - **Atomic with the save.** `withMonthlyQuota` reads the counter, runs the save and writes the counter, all
 *    inside the save's own transaction (reads before writes, as the database layer requires), so two requests
 *    holding the last slot read the same count and only one commits: the other loses the serialization and is
 *    refused, having written nothing. A count read outside the transaction could not promise that.
 *  - **Immutable.** It never decreases, so editing an entry, removing the metadata an entry carries, or
 *    deleting the entry (none of which touches the counter) cannot give back quota a workspace already used,
 *    and no client-sent field decides whether an entry counts.
 *  - **The same figure everywhere.** The usage screen reads this counter, so the refusal and the screen can
 *    never disagree. The month is recorded for every gated save — a workspace with no quota configured, or one
 *    whose billing is covered by a grant — so the uncapped workspace's screen still shows how many journal
 *    entries it saved this month; the entitlement only decides whether the quota may refuse, not whether use
 *    is counted.
 *  - **The same entitlement answer as every other gate.** Whether this entry is charged is decided by
 *    `billedWorkspaceBypass` (#1335 A3's rule) *inside the save's transaction*, never by the `bypassBilling`
 *    mirror: a grant revoked or expired before the commit is honoured, and a workspace that a grant covers
 *    without ever having had the mirror written on it is not wrongly charged.
 *  - **Fail closed.** A metered save whose workspace policy snapshot is missing (no workspace document, a
 *    failed read, a non-object) is refused, never saved unmetered: an absent policy is not the same thing as a
 *    plan with no quota, which is a workspace document whose limit is `null`.
 */
import crypto from 'node:crypto';
import { monthlyEntryLimit } from '../lib/quotaLimit';
import { billedWorkspaceBypass } from './entitlementGate';

// the unit and the limit live in src/lib/quotaLimit.ts: the browser's hint reads the same definition
export { ENTRY_CHARGE_CENTS, monthlyEntryLimit } from '../lib/quotaLimit';

/** `capacity: 'transactions'` refusals carry this code, as they did when the count was read before the write. */
export const QUOTA_REFUSED_CODE = 'PLAN_CAPACITY_EXCEEDED';

/** Refusal code when the workspace policy the gate must read is unavailable (D5BW1: fail closed, never unmetered). */
export const QUOTA_POLICY_UNAVAILABLE_CODE = 'QUOTA_POLICY_UNAVAILABLE';

/** Where the monthly counters live; one row per workspace per month, written only by the quota gate. */
export const QUOTA_METER_COLLECTION = 'quotaMeters';

/** The current UTC month, `YYYY-MM`, the window a `monthly` quota counts. */
export function quotaMonth(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

/** The document key of a workspace's counter for one month. Hashed so the id is a plain token. */
export function quotaMeterId(workspaceId: string, month: string): string {
  const token = crypto.createHash('sha256').update(`${workspaceId}\u0000${month}`).digest('hex').slice(0, 32);
  return `qm_${month}_${token}`;
}

/** A quota refusal the command runner understands: status 402 and the code the API always answered with. */
export class QuotaRefused extends Error {
  readonly status = 402;
  readonly code = QUOTA_REFUSED_CODE;
  readonly details: { code: string; cap: number; current: number };
  constructor(readonly cap: number, readonly current: number) {
    super(`Payment Required: Custom API transaction quota reached (${current}/${cap}).`);
    this.name = 'QuotaRefused';
    this.details = { code: QUOTA_REFUSED_CODE, cap, current };
  }
}

/**
 * D5BW1: the workspace document a metered save needs could not be read (missing, or not a document at all). The
 * save is refused rather than run unmetered — an unavailable policy is not an unlimited plan. A legitimately
 * unlimited workspace is a document whose `monthlyEntryLimit()` is `null`, and still saves (and is counted).
 */
export class QuotaPolicyUnavailable extends Error {
  readonly status = 503;
  readonly code = QUOTA_POLICY_UNAVAILABLE_CODE;
  constructor() {
    super('The workspace\'s plan could not be read, so the entry was not saved. Try again.');
    this.name = 'QuotaPolicyUnavailable';
  }
}

/**
 * The refusal a client sees, from either gate: the middleware's early refusal and the in-transaction one answer
 * with the same body, so a caller cannot tell (or depend on) which of the two stopped it.
 */
export function quotaRefusalBody(error: QuotaRefused): { status: 'error'; message: string; code: string; cap: number; current: number } {
  return { status: 'error', message: error.message, code: error.code, cap: error.cap, current: error.current };
}

/**
 * D5BW1: the body for either meter refusal — the limit reached (402, `quotaRefusalBody`) or the unreadable
 * workspace policy (503). `undefined` for any other error.
 */
export function quotaFailureBody(error: unknown): Record<string, unknown> | undefined {
  if (error instanceof QuotaRefused) return quotaRefusalBody(error);
  if (error instanceof QuotaPolicyUnavailable) return { status: 'error', message: error.message, code: error.code };
  return undefined;
}

/** The write side of a transaction, as the meter needs it (a Firestore `Transaction`). */
interface MeterTransaction {
  get(ref: unknown): Promise<{ data(): Record<string, unknown> | undefined }>;
  set(ref: unknown, data: Record<string, unknown>): unknown;
}

/**
 * Run `save` inside the caller's transaction under this month's quota: refuse before it runs when the month has
 * no room for `amount` entries (and no covering grant lifts the quota), otherwise record `amount` in the month's
 * counter, then return what `save` returned. The counter is recorded even when the workspace is uncapped or
 * covered by a grant; only the refusal depends on the entitlement. A missing workspace policy refuses outright.
 *
 * The counter's read happens BEFORE `save` and its write AFTER, and both are in `save`'s transaction. That order
 * is what a Firestore-shaped transaction requires (every read before every write) and it is also what makes the
 * gate atomic: two requests holding the last slot read the same count, and the serializable transaction lets
 * exactly one of them commit both the entry and the counter — the other is refused, having written nothing.
 */
export async function withMonthlyQuota<T>(
  tx: MeterTransaction,
  db: { collection(name: string): { doc(id: string): unknown } } & Parameters<typeof billedWorkspaceBypass>[0],
  workspaceId: string,
  workspace: Record<string, unknown> | null | undefined,
  amount: number,
  save: () => Promise<T>,
  now: Date = new Date(),
  /**
   * How to spend the slot once `save` has run. The counter write is the last write of the transaction, so nothing
   * after it may write again: a caller whose own writes are ordered differently passes `reserve` and makes the
   * counter the first write instead (the sandbox step does).
   */
  reserve?: (spend: () => void) => void,
): Promise<T> {
  // D5BW1: a missing policy snapshot is refused, never treated as unlimited: the save must not run unmetered.
  if (!workspace || typeof workspace !== 'object' || Array.isArray(workspace)) throw new QuotaPolicyUnavailable();
  if (amount <= 0) return save();
  const limit = monthlyEntryLimit(workspace);

  // The month's counter is read (and later written) for every gated save, whether or not a quota can refuse it:
  // the usage screen reads this counter, and an uncapped or grant-covered workspace's journal entries must stay
  // visible there (D5DHn). The read happens before `save` and the write after, inside `save`'s transaction.
  const month = quotaMonth(now);
  const ref = db.collection(QUOTA_METER_COLLECTION).doc(quotaMeterId(workspaceId, month));
  const existing = (await tx.get(ref)).data() as { count?: unknown; cutoverFrom?: unknown } | undefined;
  const used = Number(existing?.count || 0);

  if (limit !== null) {
    // QT1 × #1335 A3: free access given by LedgerFlow lifts this gate too — but the answer is the grant's, not
    // the `bypassBilling` mirror's, and it is read **inside this save's transaction** (see entitlementGate.ts). A
    // grant revoked or expired between the middleware and this commit therefore charges the entry, and a
    // workspace created after a grant is covered even though no mirror was ever written on it (#1339 A4). The
    // read happens before the save's writes, so the transaction keeps its all-reads-then-all-writes order.
    // A workspace with no quota has nothing to lift, so no grant read is spent on it.
    if (!(await billedWorkspaceBypass(db, workspace, workspaceId, now, tx)) && used + amount > limit) {
      throw new QuotaRefused(limit, used);
    }
  }
  // `cutoverFrom` is the first month this counter metered on its own: earlier months may hold entries saved
  // before the meter existed, so they are outside the reset policy (see docs/runbooks/quota-units.md).
  const cutoverFrom = typeof existing?.cutoverFrom === 'string' ? existing.cutoverFrom : month;

  const result = await save();
  const spend = () => tx.set(ref, { workspaceId, month, count: used + amount, cutoverFrom, updatedAt: new Date().toISOString() });
  if (reserve) reserve(spend);
  else spend();
  return result;
}

/**
 * What one request of a gated path will add to the month's count. A batch is judged in full: the whole
 * request is saved or refused, so every entry it names counts. `input.transactions` is the array the legacy
 * batch route sends and `journal.bulk`'s own input shape.
 */
export function pendingEntries(input: unknown): number {
  const rows = (input as { transactions?: unknown } | null | undefined)?.transactions;
  return Array.isArray(rows) ? Math.max(1, rows.length) : 1;
}

/** This month's entries used, read outside any transaction (the usage screen, the pre-write admission check). */
export async function monthlyEntriesUsed(
  db: { collection(name: string): { doc(id: string): { get(): Promise<{ data(): Record<string, unknown> | undefined }> } } },
  workspaceId: string,
  now: Date = new Date(),
): Promise<number> {
  const month = quotaMonth(now);
  const snap = await db.collection(QUOTA_METER_COLLECTION).doc(quotaMeterId(workspaceId, month)).get();
  return Number(snap.data()?.count || 0);
}
