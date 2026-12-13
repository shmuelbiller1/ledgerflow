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
 *  - **Atomic with the save.** It is taken inside the same database transaction as the entry, so two requests
 *    holding the last slot cannot both pass: one loses the transaction (a serialization conflict on the
 *    counter) and is refused. A count read outside the transaction could not promise that.
 *  - **Immutable.** It never decreases, so editing an entry, removing the metadata an entry carries, or
 *    deleting the entry (none of which touches the counter) cannot give back quota a workspace already used,
 *    and no client-sent field decides whether an entry counts.
 *  - **The same figure everywhere.** The usage screen reads this counter, so the refusal and the screen can
 *    never disagree.
 */
import crypto from 'node:crypto';

/** `capacity: 'transactions'` refusals carry this code, as they did when the count was read before the write. */
export const QUOTA_REFUSED_CODE = 'PLAN_CAPACITY_EXCEEDED';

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

/** The cents each metered entry is charged: 100, so one entry reads as one whole dollar of the field. */
export const ENTRY_CHARGE_CENTS = 100;

/**
 * The limit an explicit `apiQuotaMonthlyLimitCents` sets, in entries; null when the workspace has none.
 *
 * Units: the field is cents, and the legacy convention this quota has always used (the usage screen and the
 * browser's gauge both did `floor(cents / 100)`, and a tenant "quota" is entered in whole dollars) is that ONE
 * metered entry costs $1 — 100 cents — of it. That is deliberately not the developer API's reading of the same
 * field, where it gates dollar spend as cents; the two are separate budgets and the entry unit is pinned here,
 * once, as `ENTRY_CHARGE_CENTS` so changing it is a one-line decision rather than a scattered constant.
 * See docs/runbooks/quota-units.md for the owner's decision record.
 */
export function monthlyEntryLimit(workspace: Record<string, unknown> | null | undefined): number | null {
  const cents = Number(workspace?.apiQuotaMonthlyLimitCents || 0);
  if (!(cents > 0)) return null;
  return Math.floor(cents / ENTRY_CHARGE_CENTS);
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
 * The refusal a client sees, from either gate: the middleware's early refusal and the in-transaction one answer
 * with the same body, so a caller cannot tell (or depend on) which of the two stopped it.
 */
export function quotaRefusalBody(error: QuotaRefused): { status: 'error'; message: string; code: string; cap: number; current: number } {
  return { status: 'error', message: error.message, code: error.code, cap: error.cap, current: error.current };
}

/** The write side of a transaction, as the meter needs it (a Firestore `Transaction`). */
interface MeterTransaction {
  get(ref: unknown): Promise<{ data(): Record<string, unknown> | undefined }>;
  set(ref: unknown, data: Record<string, unknown>): unknown;
}

/**
 * Take `amount` from this month's quota, inside the caller's transaction, and record it on the counter.
 * `workspace` is the workspace as the transaction read it (its limit is authoritative at commit).
 * Throws `QuotaRefused` when the month's entries would pass the limit; writes nothing in that case.
 */
export async function takeMonthlyQuotaEntries(
  tx: MeterTransaction,
  db: { collection(name: string): { doc(id: string): unknown } },
  workspaceId: string,
  workspace: Record<string, unknown> | null | undefined,
  amount: number,
  now: Date = new Date(),
): Promise<void> {
  // the workspace as the transaction read it: a workspace that no longer exists has nothing to meter (the
  // command's own access check refuses it), and a malformed id is not this gate's business either
  if (!workspace || typeof workspace !== 'object') return;
  // ACC-1: workspace access given by LedgerFlow lifts every gate, this one included — the middleware skips
  // bypassed workspaces before it reads a counter, and the in-transaction take must agree with it.
  if (workspace?.bypassBilling === true) return;
  const limit = monthlyEntryLimit(workspace);
  if (limit === null || amount <= 0) return;
  const month = quotaMonth(now);
  const ref = db.collection(QUOTA_METER_COLLECTION).doc(quotaMeterId(workspaceId, month));
  const existing = (await tx.get(ref)).data() as { count?: unknown; cutoverFrom?: unknown } | undefined;
  const used = Number(existing?.count || 0);
  if (used + amount > limit) throw new QuotaRefused(limit, used);
  // `cutoverFrom` is the first month this counter metered on its own: earlier months may hold entries saved
  // before the meter existed, so they are outside the reset policy (see docs/runbooks/quota-units.md).
  const cutoverFrom = typeof existing?.cutoverFrom === 'string' ? existing.cutoverFrom : month;
  tx.set(ref, { workspaceId, month, count: used + amount, cutoverFrom, updatedAt: new Date().toISOString() });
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
