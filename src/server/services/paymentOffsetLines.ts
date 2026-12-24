/** PM-04: the offset lines a payment's transaction posts. Without allocations (or without any
 *  retainage), the whole offset goes to the single resolved control account, exactly as before. */
import type { RateUsed } from '../../lib/rateUsed';
import type { ChartAccount, Transaction as LedgerEntry } from '../../types';
import { liveDocumentPostings } from '../../services/ledgerPost/postingCore';
import { findRetainageReceivable } from '../../lib/retainageAccount';
import { minorUnitRate } from '../../lib/currencyMinorUnits';
import { calculateAmountDue, depositAppliedCents } from '../../lib/documentMath';
import { inChartOrder, resolveAccountRole } from '../../lib/accountUtils';
import { postedControl } from '../../lib/postedControl';
import type { DocumentData, Firestore, Transaction } from '../db/firestore';
import { liveStoredRowsOf } from './allocationLedger';
import { labelKey, shareOverLines, spreadLabels, type LineAccountWeight } from '../../kernel/templates/TransactionTemplates';

export type LabelShare = { cents: number; dimensions?: Record<string, string> };

interface RetainageSplit { tradePartDoc: number; retainagePartDoc: number; documentType: 'invoice' | 'bill' }
interface RetainageAccount { trade?: { accountId: string; name: string }; retainage?: { accountId: string; name: string } }

/** Whether what a payment settles stands on more than one account: a part kept back, or documents posted to different ones. */
export const splitsByAccount = (splits: RetainageSplit[], controls: Array<string | undefined>, offsetAccountId: string) =>
  splits.some(r => r.retainagePartDoc > 0) || controls.some(id => id !== undefined && id !== offsetAccountId);

interface ClearedPart { accountId: string; amountCents: number; dimensions?: Record<string, string> }

/** For a settlement's row: what it clears under each label, or nothing when the document has none. */
export const clearedLabelsOf = (weights: LabelShare[]) => (weights.some(w => w.dimensions) ? { clearedLabels: weights } : {});

export const hasLabels = (weightsByAlloc: LabelShare[][]) => weightsByAlloc.some(weights => weights.some(w => w.dimensions));

/** One document's cleared amount on an account, shared over that document's own labels. */
export function underLabels(part: { accountId: string; amountCents: number }, weights: LabelShare[] = []): ClearedPart[] {
  if (!weights.length) return [part];
  return shareOverLines(part.amountCents, weights.map(w => w.cents)).map((amountCents, i) => ({ ...part, amountCents, ...(weights[i].dimensions ? { dimensions: weights[i].dimensions } : {}) }));
}

/** The parts of several documents on the same account with the same labels, as one line. */
export function addedUp(parts: ClearedPart[]): ClearedPart[] {
  const lines = new Map<string, ClearedPart>();
  for (const part of parts) {
    const key = `${part.accountId}|${labelKey(part.dimensions)}`;
    lines.set(key, { ...part, amountCents: (lines.get(key)?.amountCents || 0) + part.amountCents });
  }
  return [...lines.values()].filter(l => l.amountCents !== 0);
}

export function buildOffsetLines(opts: {
  isReceipt: boolean;
  paymentId: string;
  offsetAccountId: string;
  offsetBaseCents: number;
  hasAdvance: boolean;
  retainageSplits: RetainageSplit[];
  retainageAccounts: RetainageAccount[];
  /** each allocation's cleared amount in the books' cents (documentClearing: rate, currency exponent and
   * the final-settlement rounding already applied), in the same order as `retainageSplits` */
  clearedBaseByAlloc?: number[];
  /** each allocation's labels, in the same order: a document is cleared under its own labels, on its own account */
  weightsByAlloc?: LabelShare[][];
  rateOn: (r: RateUsed | null) => { rateUsedId?: string };
  bookedRate: RateUsed | null;
}): Array<{ accountId: string; amountCents: number; description?: string; rateUsedId?: string; dimensions?: Record<string, string> }> {
  const { isReceipt, paymentId, offsetAccountId, offsetBaseCents, hasAdvance, retainageSplits, retainageAccounts, clearedBaseByAlloc, weightsByAlloc = [], rateOn, bookedRate } = opts;
  const labelled = hasLabels(weightsByAlloc);
  const desc = `Offset ${isReceipt ? 'Credit' : 'Debit'} for Payment ${paymentId}`;
  const signed = (l: ClearedPart) => ({ accountId: l.accountId, amountCents: isReceipt ? -l.amountCents : l.amountCents, description: desc, ...rateOn(bookedRate), ...(l.dimensions ? { dimensions: l.dimensions } : {}) });
  if (labelled || splitsByAccount(retainageSplits, retainageAccounts.map(a => a.trade?.accountId), offsetAccountId)) {
    // each document's cleared base amount is divided between its trade and retainage control accounts
    // in the proportion of the document-currency parts, so the lines add up to exactly what clears
    // (never document minor units × a major-unit rate)
    const lines: ClearedPart[] = [];
    let allocated = 0;
    retainageSplits.forEach((split, i) => {
      const accs = retainageAccounts[i] || {};
      const cleared = clearedBaseByAlloc?.[i] ?? Math.round((split.tradePartDoc + split.retainagePartDoc) * Number(bookedRate?.rate ?? 1));
      const docTotal = split.tradePartDoc + split.retainagePartDoc;
      const tradePart = docTotal > 0 ? Math.round(cleared * split.tradePartDoc / docTotal) : cleared;
      allocated += cleared;
      const parts = [
        { accountId: accs.trade?.accountId ?? offsetAccountId, amountCents: tradePart },
        { accountId: accs.retainage?.accountId ?? accs.trade?.accountId ?? offsetAccountId, amountCents: cleared - tradePart },
      ];
      lines.push(...(labelled ? parts.flatMap(part => underLabels(part, weightsByAlloc[i])) : parts));
    });
    // what the allocations do not cover (an unmatched part with no advance account) still offsets on
    // the resolved control account, as it does without retainage
    const rest = offsetBaseCents - allocated;
    if (rest !== 0) lines.push({ accountId: offsetAccountId, amountCents: rest });
    return (labelled ? addedUp(lines) : lines).filter(l => l.amountCents).map(signed);
  }
  return offsetBaseCents !== 0 || !hasAdvance ? [signed({ accountId: offsetAccountId, amountCents: offsetBaseCents })] : [];
}

/**
 * PM-04: for each allocation's retainage split, the trade and retainage control accounts the document
 * was posted to: the trade part clears the receivable the payment already settles (`tradeAccountId`, the
 * document's own A/R), the retained part clears the Retainage Receivable resolved exactly as invoice
 * posting resolves it (workspace mapping first, then an asset Receivables account named for retainage) —
 * never by a name-only search that could land on Retainage Payable.
 */
export async function buildRetainageAccounts(
  splits: Array<{ retainagePartDoc: number; documentType: 'invoice' | 'bill' }>,
  chart: ChartAccount[],
  opts: { tradeAccountId?: string; tradeAccountIds?: Array<string | undefined>; mappings?: Record<string, string> } = {},
): Promise<Array<{ trade?: { accountId: string; name: string }; retainage?: { accountId: string; name: string } }>> {
  const tradeOf = (i: number) => {
    const found = chart.find(a => a.id === opts.tradeAccountIds?.[i]) || chart.find(a => a.id === opts.tradeAccountId);
    return found ? { accountId: found.id, name: found.name } : undefined;
  };
  const retAcc = findRetainageReceivable(chart, opts.mappings);
  const retainage = retAcc ? { accountId: retAcc.id, name: retAcc.name } : undefined;
  // only invoices post a retained part (bill posting credits the whole bill to A/P)
  return splits.map((split, i) => (split.retainagePartDoc > 0 && split.documentType === 'invoice' ? { trade: tradeOf(i), retainage } : { trade: tradeOf(i) }));
}

/** PM-04: split an allocation between the trade and retainage control accounts. */
export function computeRetainageSplit(docData: { retainageCents?: number; amountCents?: number; amountPaidCents?: number }, allocAmountCents: number, documentType: 'invoice' | 'bill' = 'invoice'): { tradePartDoc: number; retainagePartDoc: number } {
  // bill posting credits the whole bill to ordinary A/P (no retainage line), so paying a bill clears A/P
  // in full: splitting part of it to Retainage Payable would leave A/P open on a fully paid bill
  if (documentType === 'bill') return { tradePartDoc: allocAmountCents, retainagePartDoc: 0 };
  const retainageDocCents = Math.max(0, Number(docData.retainageCents) || 0);
  const tradeDocCents = Math.max(0, (Number(docData.amountCents) || 0) - retainageDocCents);
  const tradeOutstandingDoc = Math.max(0, tradeDocCents - (Number(docData.amountPaidCents) || 0));
  const tradePartDoc = Math.min(allocAmountCents, tradeOutstandingDoc);
  return { tradePartDoc, retainagePartDoc: allocAmountCents - tradePartDoc };
}
/** PM-01/02: a payment settles one document kind, and its own party owns every document it settles. */
export function assertPaymentAllocation(opts: { seenDocumentType: 'invoice' | 'bill' | undefined; customerId: string | undefined; vendorId: string | undefined; documentType: 'invoice' | 'bill'; docCustomerId?: string; docVendorId?: string }): void {
  if (opts.seenDocumentType && opts.seenDocumentType !== opts.documentType) {
    throw new Error('One payment can only settle invoices or only bills: record separate payments for each kind');
  }
  if (opts.customerId && opts.documentType === 'bill') throw new Error('This is a customer payment: it cannot settle a bill. Record a vendor payment for the bill');
  if (opts.vendorId && opts.documentType === 'invoice') throw new Error('This is a vendor payment: it cannot settle an invoice. Record a customer receipt for the invoice');
  const docPartyId = (opts.documentType === 'invoice' ? opts.docCustomerId : opts.docVendorId) || null;
  if (opts.customerId && opts.documentType === 'invoice' && docPartyId && docPartyId !== opts.customerId)
    throw new Error(`This payment identifies a different customer than the invoice it settles (${docPartyId})`);
  if (opts.vendorId && opts.documentType === 'bill' && docPartyId && docPartyId !== opts.vendorId)
    throw new Error(`This payment identifies a different vendor than the bill it settles (${docPartyId})`);
}

/**
 * DIM-1: the labels of a paid invoice's items (or a bill's splits), as weights that add up to the
 * amount this payment puts on it. Unlabelled lines keep an unlabelled share.
 */
export function documentLabelWeights(doc: Record<string, unknown>, type: string, paidCents: number): Array<{ cents: number; dimensions?: Record<string, string> }> {
  const lines = (type === 'invoice' ? doc.items : doc.splits) as Array<{ amountCents?: number; dimensions?: Record<string, string> }> | undefined;
  if (!Array.isArray(lines) || lines.length === 0) return [{ cents: paidCents }];
  const amounts = lines.map(l => Number(l.amountCents) || 0);
  const labelsOf = (l: { dimensions?: Record<string, string> }) => Object.fromEntries(Object.entries(l.dimensions || {}).filter(([k, v]) => k && typeof v === 'string' && v.trim() !== '').map(([k, v]) => [k, String(v).trim()]));
  if (amounts.some(a => a < 0)) {
    // a line below zero lowers what its own labels owe, so what is owed is added up for each set of labels first
    const owed = new Map<string, LabelShare>();
    lines.forEach((l, i) => {
      const dimensions = labelsOf(l);
      const key = labelKey(dimensions);
      owed.set(key, { cents: (owed.get(key)?.cents || 0) + amounts[i], ...(key ? { dimensions } : {}) });
    });
    const shares = [...owed.values()];
    return shareOverLines(paidCents, shares.map(s => s.cents)).map((cents, i) => ({ ...shares[i], cents })).filter(w => w.cents !== 0);
  }
  const parts = shareOverLines(paidCents, amounts);
  return lines.map((l, i) => {
    const labels = labelsOf(l);
    return { cents: parts[i], ...(Object.keys(labels).length ? { dimensions: labels } : {}) };
  }).filter(w => w.cents > 0);
}

/** Takes `cents` off the shares: from those with the credit's own labels first, the rest from what is left of the others. */
function takeOff(open: LabelShare[], cents: number, credit: LabelShare[] = []): LabelShare[] {
  const left = open.map(s => ({ ...s }));
  let rest = cents;
  const take = (from: LabelShare[], amount: number) => {
    const most = Math.min(amount, from.reduce((sum, s) => sum + s.cents, 0));
    if (most <= 0) return;
    shareOverLines(most, from.map(s => s.cents)).forEach((part, i) => { from[i].cents -= part; });
    rest -= most;
  };
  const parts = credit.some(s => s.cents > 0) ? shareOverLines(cents, credit.map(s => s.cents)) : [];
  credit.forEach((share, i) => { if (parts[i]) take(left.filter(s => labelKey(s.dimensions) === labelKey(share.dimensions)), parts[i]); });
  take(left, rest);
  return left;
}

/** What a credit clears of each label a document has open: the labels both have first, the rest shared over what is left. */
export function clearedByCredit(open: LabelShare[], cents: number, credit: LabelShare[]): LabelShare[] {
  const left = takeOff(open, cents, credit);
  return open.map((s, i) => ({ ...s, cents: s.cents - left[i].cents })).filter(s => s.cents !== 0);
}

/**
 * #1319 ANY-11: what settles a document is shared by what each label still has open, not by its original lines: after
 * North's goods came back on a credit, the rest of the invoice is South's. The settlements before this one are taken off
 * as they were posted, whatever their dates: a payment what its row says it cleared under each label (one from before rows
 * said so was shared over the document's lines), then a credit from the labels it was issued with. A document that no
 * credit has touched is shared as before.
 */
export async function openLabelWeights(
  db: Firestore, tx: Transaction, workspaceId: string, doc: Record<string, unknown>,
  alloc: { documentId: string; documentType: 'invoice' | 'bill'; amountCents: number }, ledgerReady: boolean,
): Promise<LabelShare[]> {
  const plain = documentLabelWeights(doc, alloc.documentType, alloc.amountCents);
  if (!ledgerReady || !(Number(doc.amountPaidCents) > 0) || !plain.some(w => w.dimensions)) return plain;
  const rows = (await liveStoredRowsOf(db, tx, workspaceId, alloc.documentId)).filter(r => r.data.documentType === alloc.documentType)
    .sort((a, b) => String(a.data.createdAt || '').localeCompare(String(b.data.createdAt || '')) || a.id.localeCompare(b.id));
  const credits = rows.filter(r => r.data.kind === 'credit');
  if (!credits.length) return plain;
  let open = documentLabelWeights(doc, alloc.documentType, Number(doc.amountCents) || 0);
  // settled before the payment ledger kept rows: shared over the lines, as it was then
  const recorded = rows.reduce((sum, r) => sum + Number(r.data.amountCents), 0);
  open = takeOff(open, Math.max(0, Number(doc.amountPaidCents) - recorded));
  for (const { data } of rows.filter(r => r.data.kind !== 'credit')) {
    const cents = Number(data.amountCents) || 0;
    open = takeOff(open, cents, (data.clearedLabels as LabelShare[] | undefined) ?? documentLabelWeights(doc, alloc.documentType, cents));
  }
  const [key, type] = alloc.documentType === 'invoice' ? ['creditNoteId', 'credit-note-issuance'] : ['vendorCreditId', 'vendor-credit-issuance'];
  let chart: ChartAccount[] | undefined;
  for (const row of credits) {
    let credit: LabelShare[];
    const cleared = row.data.clearedLabels as LabelShare[] | undefined;
    if (cleared) {
      // #1319 ANY-17: its row says what it cleared, whether or not it needed an entry
      credit = cleared;
    } else {
      const entries = (await tx.get(db.collection('transactions').where('workspaceId', '==', workspaceId).where(`metadata.${key}`, '==', String(row.data.sourceId)))).docs.map(d => ({ ...d.data(), id: d.id }) as LedgerEntry);
      const issued = liveDocumentPostings(entries, () => true).filter(t => t.metadata?.type === type);
      // only its lines on the receivable (payable) say whose it is: goods sent back at a standard cost add lines on other accounts
      chart ??= inChartOrder((await tx.get(db.collection('chartAccounts').where('workspaceId', '==', workspaceId))).docs.map(d => ({ ...d.data(), id: d.id }) as ChartAccount));
      const controlId = postedControl(issued, chart)?.id;
      const sign = alloc.documentType === 'invoice' ? -1 : 1;
      const byLabel = new Map<string, LabelShare>();
      for (const line of issued.flatMap(t => t.lines || [])) {
        if (controlId ? line.accountId !== controlId : line.amountCents * sign <= 0) continue;
        const at = byLabel.get(labelKey(line.dimensions)) || { cents: 0, ...(line.dimensions ? { dimensions: line.dimensions } : {}) };
        byLabel.set(labelKey(line.dimensions), { ...at, cents: at.cents + line.amountCents * sign });
      }
      credit = [...byLabel.values()];
    }
    open = takeOff(open, Number(row.data.amountCents) || 0, credit);
  }
  if (!open.some(s => s.cents > 0)) return plain;
  const parts = shareOverLines(alloc.amountCents, open.map(s => s.cents));
  return open.map((s, i) => ({ ...s, cents: parts[i] })).filter(s => s.cents !== 0);
}

/**
 * DIM-1: spreads a separately recorded payment's lines (bank, offset, deposit, withholding, FX) over the paid
 * documents' labels in proportion, so each label's part of the entry balances; the part not applied to a
 * document stays unlabelled. `labelledAlready`: the lines among them that keep their labels as they are (what clears
 * each document, see `buildOffsetLines`). Amounts are in the payment's currency; only the proportions matter.
 */
export function payeeLabels<T extends { accountId: string; amountCents: number }>(weights: Array<{ cents: number; dimensions?: Record<string, string> }>, paymentCents: number, lines: T[], labelledAlready: readonly T[] = []): T[] {
  const applied = weights.reduce((s, w) => s + w.cents, 0);
  const all: LineAccountWeight[] = [
    ...weights.map(w => ({ account: { id: '', name: '' }, weightCents: w.cents, ...(w.dimensions ? { dimensions: w.dimensions } : {}) })),
    ...(paymentCents > applied ? [{ account: { id: '', name: '' }, weightCents: paymentCents - applied }] : []),
  ];
  return spreadLabels(lines as never, all, labelledAlready as never) as unknown as T[];
}

/**
 * Final foreign settlement must clear the actual remaining home balance, not a nominal estimate.
 * A document's own deposit and manual payment were posted separately at its recorded rate.
 * Missing settlement history is not evidence of what the ledger cleared.
 */
export async function documentClearing(
  db: Firestore, tx: Transaction, workspaceId: string, doc: DocumentData,
  alloc: { documentId: string; documentType: 'invoice' | 'bill'; amountCents: number },
  currency: string, base: string, rate: number, ledgerReady: boolean,
  /** what the same request settles on this document before it (already counted in `doc`, not yet stored) */
  earlier: ReadonlyArray<{ amountCents: number; baseClearedCents: number }> = [],
): Promise<number> {
  const home = (cents: number) => Math.round(cents * minorUnitRate(rate, currency, base));
  const plain = home(alloc.amountCents);
  if (currency === base || alloc.amountCents !== calculateAmountDue(doc)) return plain;
  const paid = Number(doc.amountPaidCents) || 0;
  const deposit = depositAppliedCents(doc);
  const rows = ledgerReady && paid > 0
    ? (await liveStoredRowsOf(db, tx, workspaceId, alloc.documentId)).filter(r =>
      r.data.documentType === alloc.documentType && r.data.kind !== 'deposit' && r.data.kind !== 'manual')
    : [];
  const settled = [...rows.map(r => ({ amountCents: Number(r.data.amountCents), baseClearedCents: Number(r.data.baseClearedCents) })), ...earlier];
  const recorded = settled.reduce((sum, r) => sum + r.amountCents, 0);
  const cleared = settled.reduce((sum, r) => sum + r.baseClearedCents, 0);
  const expected = typeof doc.settledByRecordsCents === 'number' ? doc.settledByRecordsCents : paid;
  if (!Number.isSafeInteger(expected) || expected < 0 || expected > paid ||
      !Number.isSafeInteger(recorded) || recorded !== expected || !Number.isSafeInteger(cleared)) {
    return plain;
  }
  const remainder = home(Number(doc.amountCents) || 0) - home(deposit) - home(paid - expected) - cleared;
  if (!Number.isSafeInteger(remainder) || Math.abs(remainder - plain) > settled.length + 2) {
    return plain;
  }
  return remainder;
}

export class PaymentApplyError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = 'PaymentApplyError';
  }
}

export function paymentFxAccount(accounts: ChartAccount[], sameRate: boolean): ChartAccount | undefined {
  const eligible = inChartOrder(accounts).filter(a => !a.isArchived && ['income', 'expense', 'revenue'].includes(String(a.type).toLowerCase()));
  return (sameRate ? eligible.find(a => resolveAccountRole(a) === 'fx_rounding') : undefined) ||
    eligible.find(a => resolveAccountRole(a) === 'fx_rounding' || /exchange|fx/i.test(String(a.name || '')));
}

