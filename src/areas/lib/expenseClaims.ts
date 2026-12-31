import { shellWords } from '../locales/areas/shell-words';
import { appShared } from '../locales/areas/app-shared';
import { currencyDigits, minorToMajor } from './currencyMinorUnits';
/**
 * Expense claims (K-22): someone paid for the business out of their own pocket and asks to be paid
 * back. A claim is a bill owed to that person (a vendor of type "employee"), so approving posts it
 * like any bill and paying it is a bill payment (or a payment run). While it waits for approval it is
 * a draft: nothing is in the books. Owners and accountants decide; nobody approves their own claim
 * except the owner (a business of one).
 */

export type ClaimState = 'draft' | 'submitted' | 'approved' | 'rejected';

export interface ClaimRecord {
  state: ClaimState;
  /** Only a `draft` (a snapped receipt) has no submitter yet; every later state does. */
  createdBy?: string;
  createdAt?: string;
  receiptDocId?: string;
  submittedBy: string;
  submittedByName?: string;
  submittedAt: string;
  decidedBy?: string;
  decidedAt?: string;
  reason?: string;
}

export interface ClaimLine { description: string; accountId: string; amountCents: number }

/**
 * Mileage and per diem (BE-09, BE-10): two more kinds of claim line, worked out from what the person
 * types; the rate is theirs (or their organisation's), never a made-up default. Each becomes an
 * ordinary claim line whose description says how its amount was reached.
 */
export type ClaimLineKind = 'expense' | 'mileage' | 'perDiem';
export type DistanceUnit = 'km' | 'mi';

/** "0.68" → 680 (thousandths of the currency unit: mileage rates are often in tenths of a cent, 65.5¢). */
export function rateInThousandths(text: string): number {
  const value = Number(String(text).replace(/,/g, '').trim());
  return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : 0;
}

export function decimalNumber(text: string): number {
  const value = Number(String(text).replace(/,/g, '').trim());
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Distance × rate per km/mile, in whole smallest units of the claim's currency (yen have no decimals, dinars three). */
export function mileageCents(distance: number, rateThousandths: number, currency: string): number {
  return distance > 0 && rateThousandths > 0 ? Math.round(distance * rateThousandths * 10 ** currencyDigits(currency) / 1000) : 0;
}

/** Days × daily rate, in whole cents (half days allowed). */
export function perDiemCents(days: number, dailyRateCents: number): number {
  return days > 0 && dailyRateCents > 0 ? Math.round(days * dailyRateCents) : 0;
}

/** A rate per km or mile in words: the decimals of its currency, and as many more as were typed (0.655). */
const amount = (thousandths: number, currency: string) => {
  const typed = [1000, 100, 10].filter(part => thousandths % part === 0).length;
  return (thousandths / 1000).toFixed(Math.max(currencyDigits(currency), 3 - typed));
};

export function mileageLine(input: { purpose: string; from?: string; to?: string; distance: number; unit: DistanceUnit; rateThousandths: number; accountId: string; currency: string }): ClaimLine {
  const route = [input.from?.trim(), input.to?.trim()].filter(Boolean).join(' → ');
  const how = `${input.distance} ${input.unit} × ${input.currency} ${amount(input.rateThousandths, input.currency)}/${input.unit}`;
  return {
    description: ['Mileage', route, `(${how})`].filter(Boolean).join(' ') + (input.purpose.trim() ? `: ${input.purpose.trim()}` : ''),
    accountId: input.accountId,
    amountCents: mileageCents(input.distance, input.rateThousandths, input.currency),
  };
}

/** KBD-2: the places earlier mileage lines went from and to (read back from their descriptions), most used first. */
export function mileagePlaces(descriptions: Iterable<string | null | undefined>): string[] {
  const counts = new Map<string, { value: string; n: number }>();
  for (const d of descriptions) {
    const m = /^Mileage (.+?) → (.+?) \(/.exec(d ?? '');
    if (!m) continue;
    for (const place of [m[1], m[2]]) {
      const value = place.trim();
      if (!value) continue;
      const hit = counts.get(value.toLocaleLowerCase());
      if (hit) hit.n++; else counts.set(value.toLocaleLowerCase(), { value, n: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => b.n - a.n || a.value.localeCompare(b.value)).map(c => c.value);
}

export function perDiemLine(input: { purpose: string; days: number; dailyRateCents: number; accountId: string; currency: string }): ClaimLine {
  const dailyRate = minorToMajor(input.dailyRateCents, input.currency).toFixed(currencyDigits(input.currency));
  const how = input.days === 1 ? shellWords.t('expenseClaims.1Day', { currency: input.currency, dailyRate }) : shellWords.t('expenseClaims.days', { days: input.days, currency: input.currency, dailyRate });
  return {
    description: `Per diem (${how})` + (input.purpose.trim() ? `: ${input.purpose.trim()}` : ''),
    accountId: input.accountId,
    amountCents: perDiemCents(input.days, input.dailyRateCents),
  };
}

/** What a mileage or per-diem line still needs, or null. */
export function workedLineProblem(kind: ClaimLineKind, input: { distance?: number; rateThousandths?: number; days?: number; dailyRateCents?: number }): string | null {
  if (kind === 'mileage' && !(input.distance && input.distance > 0)) return shellWords.t('expenseClaims.mileageNeedsDistance');
  if (kind === 'mileage' && !(input.rateThousandths && input.rateThousandths > 0)) return shellWords.t('expenseClaims.mileageNeedsRatePerKm');
  if (kind === 'perDiem' && !(input.days && input.days > 0)) return shellWords.t('expenseClaims.perDiemNeedsNumberDays');
  if (kind === 'perDiem' && !(input.dailyRateCents && input.dailyRateCents > 0)) return shellWords.t('expenseClaims.perDiemNeedsDailyRate');
  return null;
}

interface ClaimBill {
  status?: string;
  metadata?: { expenseClaim?: ClaimRecord } & Record<string, unknown>;
}

export function claimOf(bill: ClaimBill): ClaimRecord | undefined {
  const claim = bill.metadata?.expenseClaim;
  return claim && typeof claim === 'object' && typeof claim.state === 'string' ? claim : undefined;
}

/** Why this person can't approve or reject the claim, or null when they can. */
export function decisionProblem(claim: ClaimRecord | undefined, role: string, uid: string): string | null {
  if (!claim) return appShared.t('expenseClaims.notExpenseClaim');
  if (claim.state !== 'submitted') return appShared.t('expenseClaims.already', { state: claim.state });
  if (role !== 'owner' && role !== 'accountant') return appShared.t('expenseClaims.onlyOwnersAccountantsApproveExpense');
  if (claim.submittedBy === uid && role !== 'owner') return appShared.t('expenseClaims.someoneElseMustApproveYour');
  return null;
}

/** Why the claim can't be submitted, or null. */
export function claimProblem(input: { payeeName: string; date: string; lines: ClaimLine[] }): string | null {
  if (!input.payeeName.trim()) return shellWords.t('expenseClaims.whoPaidTypeTheirName');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) return shellWords.t('expenseClaims.chooseDate');
  const lines = input.lines.filter(l => l.description.trim() || l.amountCents);
  if (lines.length === 0) return shellWords.t('expenseClaims.addWhatWasPaid');
  if (lines.some(l => !Number.isInteger(l.amountCents) || l.amountCents <= 0)) return shellWords.t('expenseClaims.everyLineNeedsAmount');
  if (lines.some(l => !l.accountId)) return shellWords.t('expenseClaims.everyLineNeedsCategory');
  return null;
}

/** The bill a claim is saved as (a draft until approved). */
export function claimBill(input: {
  payee: { id: string; name: string };
  date: string;
  lines: ClaimLine[];
  note?: string;
  submittedBy: string;
  submittedByName?: string;
  now: string;
  currency: string;
}) {
  const lines = input.lines.filter(l => l.description.trim() || l.amountCents);
  const amountCents = lines.reduce((sum, l) => sum + l.amountCents, 0);
  return {
    vendorId: input.payee.id,
    vendorName: input.payee.name,
    date: input.date,
    dueDate: input.date,
    status: 'draft' as const,
    currency: input.currency,
    exchangeRate: 1,
    amountCents,
    splits: lines.map(l => ({ accountId: l.accountId, amountCents: l.amountCents, description: l.description.trim() })),
    metadata: {
      memo: input.note?.trim() || `Expense claim: ${input.payee.name}`,
      expenseClaim: { state: 'submitted', submittedBy: input.submittedBy, submittedByName: input.submittedByName, submittedAt: input.now } as ClaimRecord,
    },
  };
}

/** A claim that came from a snapped receipt and has not been submitted: who paid is still unanswered. */
export function isClaimDraft(bill: ClaimBill): boolean {
  return claimOf(bill)?.state === 'draft';
}

/**
 * G-18: a receipt photographed on the phone becomes a claim **draft** — the photo in Documents, a
 * bill owed to the person who paid, and nothing submitted, approved or posted. The person has not
 * said who paid when they snap it, so the draft deliberately carries no payee: saving the photo must
 * not quietly create a vendor or a payable. It waits in Purchases → Expense claims until the person
 * answers, and only then is `claimBill` used (submitted, still a draft in the books, still unposted).
 */
export function receiptClaimDraft(input: {
  amountCents: number;
  date: string;
  currency: string;
  note?: string;
  receiptDocId: string;
  createdBy: string;
  now: string;
}) {
  return {
    date: input.date,
    dueDate: input.date,
    status: 'draft' as const,
    currency: input.currency,
    exchangeRate: 1,
    amountCents: input.amountCents,
    amountPaidCents: 0,
    splits: [{ accountId: '', amountCents: input.amountCents, description: 'Receipt' }],
    metadata: {
      memo: input.note?.trim() || 'Receipt photographed on the phone',
      source: 'phone-receipt',
      receiptDocId: input.receiptDocId,
      expenseClaim: {
        state: 'draft',
        createdBy: input.createdBy,
        createdAt: input.now,
        receiptDocId: input.receiptDocId,
      },
    },
  };
}

/** Why a receipt claim draft cannot be submitted yet, or null when it can. */
export function receiptClaimProblem(draft: { amountCents?: number; receiptDocId?: string; metadata?: { expenseClaim?: unknown } }): string | null {
  if (!draft.receiptDocId) return shellWords.t('expenseClaims.photoWasNotSaved');
  if (!Number.isInteger(draft.amountCents) || (draft.amountCents as number) <= 0) return shellWords.t('expenseClaims.sayHowMuchReceiptWas');
  return null;
}

/** The changes that approve (posts the bill) or reject (it stays out of the books) a claim. */
export function claimDecision(bill: ClaimBill, approve: boolean, by: string, now: string, reason?: string) {
  const claim = claimOf(bill);
  return {
    status: approve ? ('approved' as const) : ('rejected' as const),
    metadata: { ...(bill.metadata || {}), expenseClaim: { ...(claim as ClaimRecord), state: approve ? 'approved' : 'rejected', decidedBy: by, decidedAt: now, ...(reason ? { reason } : {}) } },
  };
}
