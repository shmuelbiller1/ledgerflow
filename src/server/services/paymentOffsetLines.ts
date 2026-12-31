/** The lines a payment (and what settles like one) posts, from the parts it takes off each document (openAmounts.ts). */
import type { RateUsed } from '../../lib/rateUsed';
import type { ChartAccount } from '../../types';
import type { LabelShare, OpenPart } from '../../lib/openParts';
import { inChartOrder, resolveAccountRole } from '../../lib/accountUtils';
import { labelKey, spreadLabels, type LineAccountWeight } from '../../kernel/templates/TransactionTemplates';

export interface ClearedPart { accountId: string; amountCents: number; dimensions?: Record<string, string> }

export const hasLabels = (partsByAlloc: OpenPart[][]) => partsByAlloc.some(parts => parts.some(p => p.dimensions));

/** The lines that clear parts (`takeFrom`) in the books' currency; `sign` 1 for a debit. */
export const linesOfParts = (parts: readonly OpenPart[], sign: 1 | -1, accountOf: (part: OpenPart) => string): ClearedPart[] =>
  parts.map(part => ({ accountId: accountOf(part), amountCents: sign * part.base, ...(part.dimensions ? { dimensions: part.dimensions } : {}) }));

/** The parts of several documents on the same account with the same labels, as one line. */
export function addedUp(parts: ClearedPart[]): ClearedPart[] {
  const lines = new Map<string, ClearedPart>();
  for (const part of parts) {
    const key = `${part.accountId}|${labelKey(part.dimensions)}`;
    lines.set(key, { ...part, amountCents: (lines.get(key)?.amountCents || 0) + part.amountCents });
  }
  return [...lines.values()].filter(l => l.amountCents !== 0);
}

/** The account a part of a document is cleared on: what is kept back on its own, the rest on `trade` (the document's own receivable or payable). */
export const accountToClear = (trade: string) => (part: OpenPart): string => (part.kept && part.accountId ? part.accountId : trade);

/** What a payment's transaction posts against receivables (payables): each document's parts, under their own labels, on their own accounts. */
export function buildOffsetLines(opts: {
  isReceipt: boolean;
  /** names the lines, as people know the payment */
  paymentNumber: string;
  offsetAccountId: string;
  /** what the lines add up to: the part not matched to a document (with no account for advances) stays on `offsetAccountId` */
  offsetBaseCents: number;
  hasAdvance: boolean;
  /** what each document has cleared, and the account it stands on (none: `offsetAccountId`) */
  cleared: Array<{ parts: OpenPart[]; accountId?: string }>;
  rateOn: (r: RateUsed | null) => { rateUsedId?: string };
  bookedRate: RateUsed | null;
  /** TB-24: the payment day's rate, for the unapplied rest line: its amount is at that rate, not the invoice's */
  unappliedRate?: RateUsed | null;
}): Array<ClearedPart & { description?: string; rateUsedId?: string }> {
  const { isReceipt, paymentNumber, offsetAccountId, offsetBaseCents, hasAdvance, cleared, rateOn, bookedRate, unappliedRate } = opts;
  const sign = isReceipt ? -1 : 1;
  const parts = cleared.flatMap(c => linesOfParts(c.parts, sign, accountToClear(c.accountId || offsetAccountId)));
  const rest = sign * offsetBaseCents - parts.reduce((sum, l) => sum + l.amountCents, 0);
  const clearedLines = addedUp(parts).map(line => ({ ...line, description: `Offset ${isReceipt ? 'Credit' : 'Debit'} for Payment ${paymentNumber}`, ...rateOn(bookedRate) }));
  // the unapplied part stays a line of its own so its rate label matches its amount, even on the same control account
  const restLine = rest !== 0 || (!clearedLines.length && !hasAdvance)
    ? [{ accountId: offsetAccountId, amountCents: rest, description: `Offset ${isReceipt ? 'Credit' : 'Debit'} for Payment ${paymentNumber}`, ...rateOn(unappliedRate ?? bookedRate) }]
    : [];
  return [...clearedLines, ...restLine];
}

/** PM-01/02: a payment settles one document kind, and its own party owns every document it settles. */
export function assertPaymentAllocation(opts: { seenDocumentType: 'invoice' | 'bill' | undefined; customerId: string | undefined; vendorId: string | undefined; documentType: 'invoice' | 'bill'; docCustomerId?: string; docVendorId?: string }): void {
  if (opts.seenDocumentType && opts.seenDocumentType !== opts.documentType) {
    throw new PaymentRefusedError('One payment can only settle invoices or only bills: record separate payments for each kind');
  }
  if (opts.customerId && opts.documentType === 'bill') throw new PaymentRefusedError('This is a customer payment: it cannot settle a bill. Record a vendor payment for the bill');
  if (opts.vendorId && opts.documentType === 'invoice') throw new PaymentRefusedError('This is a vendor payment: it cannot settle an invoice. Record a customer receipt for the invoice');
  const docPartyId = (opts.documentType === 'invoice' ? opts.docCustomerId : opts.docVendorId) || null;
  if (opts.customerId && opts.documentType === 'invoice' && docPartyId && docPartyId !== opts.customerId)
    throw new PaymentRefusedError(`This payment identifies a different customer than the invoice it settles (${docPartyId})`);
  if (opts.vendorId && opts.documentType === 'bill' && docPartyId && docPartyId !== opts.vendorId)
    throw new PaymentRefusedError(`This payment identifies a different vendor than the bill it settles (${docPartyId})`);
}

/**
 * DIM-1: spreads a separately recorded payment's lines (bank, offset, deposit, withholding, FX) over the paid
 * documents' labels in proportion, so each label's part of the entry balances; the part not applied to a
 * document stays unlabelled. `labelledAlready`: the lines among them that keep their labels as they are (what clears
 * each document, see `buildOffsetLines`). Amounts are in the payment's currency; only the proportions matter.
 * TB-2: the realised exchange line (`fxAccountId`) is spread only over the applied weights: the unapplied part
 * of a payment carries no label, so it must not carry any of the exchange gain or loss.
 */
export function payeeLabels<T extends { accountId: string; amountCents: number }>(weights: LabelShare[], paymentCents: number, lines: T[], labelledAlready: readonly T[] = [], fxAccountId?: string): T[] {
  const applied = weights.reduce((s, w) => s + w.cents, 0);
  const appliedWeights: LineAccountWeight[] = weights.map(w => ({ account: { id: '', name: '' }, weightCents: w.cents, ...(w.dimensions ? { dimensions: w.dimensions } : {}) }));
  const all: LineAccountWeight[] = [
    ...appliedWeights,
    ...(paymentCents > applied ? [{ account: { id: '', name: '' }, weightCents: paymentCents - applied }] : []),
  ];
  if (!fxAccountId) return spreadLabels(lines as never, all, labelledAlready as never) as unknown as T[];
  const fxLines = lines.filter(l => l.accountId === fxAccountId);
  if (fxLines.length === 0) return spreadLabels(lines as never, all, labelledAlready as never) as unknown as T[];
  const otherLines = lines.filter(l => l.accountId !== fxAccountId);
  // Spread the gain/loss over the applied labels first, then include those now-labelled lines when the
  // remaining lines are balanced: one balancer per label keeps every label's slice at zero.
  const spreadFx = spreadLabels(fxLines as never, appliedWeights, labelledAlready as never) as unknown as T[];
  return spreadLabels(
    [...otherLines, ...spreadFx] as never,
    all,
    [...labelledAlready, ...spreadFx] as never,
  ) as unknown as T[];
}

/** A payment that cannot be recorded as asked; its sentence says why. It has no status: each caller says how it answers. */
export class PaymentRefusedError extends Error {}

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

