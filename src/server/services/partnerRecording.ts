/**
 * #1470 E14/E16 (docs/PLAN.md §21, §22): an outside assistant records work inside the owner's limits.
 *
 * The switch, its amount and its marks are the same as §20 step 3 (`recordingLimitOn`): off at the start; the owner
 * picks an "always ask me above this" amount; a new customer or vendor, another currency and anything LedgerFlow is
 * not sure about always waits for a person. Never pay, send, file, delete, change a closed month or change access.
 *
 * This module only decides whether a prepared step is inside the owner's limits and fingerprints the prepared work.
 * Recording itself goes through `reviewSandbox` accept, the same path a person's yes takes.
 */
import type { Firestore } from '../db/firestore';
import type { AgentGrantRecord } from '../auth/agentGrant';
import type { StoredStep } from '../db/pg/sandboxReviewStore';
import type { RecordingLimit } from '../../lib/scheduledWork';
import { recordingLimitOn } from '../../lib/scheduledWork';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { requestPayloadHash } from '../utils/idempotency';
import { summarizeAmounts, type PlanAccount } from '../commands/sandboxReviewPlan';

export type PartnerRecordingMode = 'record_alone' | 'through_app';

/** The live switch for one mode, or null when it is off or not whole (same rule as §20 step 3). */
export function partnerRecordingLimit(grant: AgentGrantRecord, mode: PartnerRecordingMode, workspace: Record<string, unknown>): RecordingLimit | null {
  const home = bookCurrencyFrom(workspace as never) ?? '';
  return recordingLimitOn(mode === 'record_alone' ? grant.recordAlone : grant.throughApp, home);
}

/** Work that never records alone, whatever the limit: paying, sending, filing, deleting, closing and access. */
const NEVER_RECORD_ALONE = new Set([
  'payment.creditrefund', 'payment.creditapply', 'payment.creditsautoapply', 'payment.apply', 'payment.deposit', 'payment.void',
  'loan.payment', 'reconciliations.banklinepay',
]);
const NEVER_RECORD_PATTERN = /\.(delete|remove|send|file|void|pay|refund|close|reopen|closeperiod|closestatus|yearclose|invite|revokeinvite|updaterole|removemember|openingbalances|applytemplate)$/;

export function partnerMayRecordCommand(command: string): boolean {
  return !NEVER_RECORD_ALONE.has(command) && !NEVER_RECORD_PATTERN.test(command);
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

export interface RecordableAnswer { ok: boolean; reason?: string }

/** Inside the owner's limits: same currency, not above the amount, a known customer or vendor, and nothing unsure. */
export async function stepMayRecordAlone(db: Firestore, workspaceId: string, home: string, step: StoredStep, limit: RecordingLimit,
  accounts: readonly PlanAccount[]): Promise<RecordableAnswer> {
  if (!home || limit.currency !== home) return { ok: false, reason: 'The limit was set in another currency' };
  if (!partnerMayRecordCommand(step.command)) return { ok: false, reason: 'This kind of work always waits for a person' };
  for (const sum of summarizeAmounts([step], home, { accounts })) {
    if (sum.currency !== home) return { ok: false, reason: 'Another currency always waits for a person' };
    if (sum.unestablishedStepIds.includes(step.id)) return { ok: false, reason: 'The amount is not certain' };
    if (sum.acceptedCents > limit.askAboveCents) return { ok: false, reason: 'Above the owner’s limit' };
  }
  if (await partyIsNew(db, workspaceId, step)) return { ok: false, reason: 'A new customer or vendor always waits for a person' };
  return { ok: true };
}
