import { peopleWords } from '../../../locales/areas/people-words';
/**
 * An employee's deductions (U-05 benefits and deductions, U-06 garnishments), each pay period:
 * - pre-tax (401(k), health, HSA): taken from gross pay before income tax is worked out;
 * - after-tax (Roth 401(k), union dues, after-tax insurance): taken from what is left after taxes;
 * - garnishments (court or agency orders: child support, a levy): taken after taxes and before the
 *   after-tax deductions, never more than the order's share of disposable earnings (gross pay less
 *   the taxes withheld; 25% unless the order says otherwise, at most 65%).
 * Each is a fixed amount a period or a percent (of gross pay; for a garnishment, of disposable
 * earnings). Nothing ever takes pay below zero: a deduction that does not fit is cut to what is left.
 * Every deduction is owed to someone else, so the pay run credits it to payroll liabilities and the
 * entry still balances (src/lib/payRunPosting.ts).
 */
export type DeductionKind = 'pre_tax' | 'post_tax' | 'garnishment';

export interface EmployeeDeduction {
  id: string;
  name: string;
  kind: DeductionKind;
  /** a fixed amount each pay period … */
  amountCents?: number;
  /** … or a percent (of gross pay; for a garnishment, of disposable earnings) */
  percent?: number;
  /** garnishments: the most the order allows, as a percent of disposable earnings (default 25) */
  maxPercent?: number;
  /** PY-01: a pre-tax section 125 (cafeteria plan) deduction, e.g. health insurance, is also outside Social
   *  Security, Medicare and FUTA wages; unset, a pre-tax deduction is treated as a 401(k)-type deferral, which is not */
  ficaExempt?: boolean;
}

export interface DeductionLine { id: string; name: string; kind: DeductionKind; cents: number; requestedCents: number }

export const KIND_LABEL: Record<DeductionKind, string> = { get pre_tax() { return peopleWords.t('payrollDeductions.preTax'); }, get post_tax() { return peopleWords.t('payrollDeductions.afterTax'); }, get garnishment() { return peopleWords.t('payrollDeductions.garnishment'); } };
export const DEFAULT_GARNISHMENT_PERCENT = 25;
export const MAX_GARNISHMENT_PERCENT = 65;

const twoDecimals = (n: number) => Math.round(n * 100) / 100 === n;

/** Why a deduction cannot be saved, or null. */
export function deductionProblem(d: Partial<EmployeeDeduction>): string | null {
  const name = String(d.name || '').trim();
  if (!name) return peopleWords.t('payrollDeductions.nameDeduction');
  if (name.length > 60) return peopleWords.t('payrollDeductions.keepName60Characters');
  if (!d.kind || !(d.kind in KIND_LABEL)) return peopleWords.t('payrollDeductions.choosePreTaxAfterTax');
  const hasAmount = d.amountCents !== undefined;
  const hasPercent = d.percent !== undefined;
  if (hasAmount === hasPercent) return peopleWords.t('payrollDeductions.enterEitherAmountPayPeriod');
  if (hasAmount && (!Number.isSafeInteger(d.amountCents) || (d.amountCents as number) <= 0)) return peopleWords.t('payrollDeductions.amountMustBeMoreThan');
  if (hasPercent && (!Number.isFinite(d.percent) || (d.percent as number) <= 0 || (d.percent as number) > 100 || !twoDecimals(d.percent as number))) return peopleWords.t('payrollDeductions.percentMustBeMoreThan');
  if (d.maxPercent !== undefined) {
    if (d.kind !== 'garnishment') return peopleWords.t('payrollDeductions.onlyGarnishmentHasLimit');
    if (!Number.isFinite(d.maxPercent) || d.maxPercent <= 0 || d.maxPercent > MAX_GARNISHMENT_PERCENT || !twoDecimals(d.maxPercent)) return peopleWords.t('payrollDeductions.limitMoreThan0Most', { maxGarnishmentPercent: MAX_GARNISHMENT_PERCENT });
  }
  if (d.ficaExempt && d.kind !== 'pre_tax') return peopleWords.t('payrollDeductions.onlyPreTaxDeductionCan');
  return null;
}

const requested = (d: EmployeeDeduction, baseCents: number) =>
  d.amountCents !== undefined ? Math.max(0, d.amountCents) : Math.round(baseCents * Math.max(0, d.percent || 0) / 100);

/** The pre-tax deductions taken from a period's gross pay (each cut to what is left of it). */
export function preTaxLines(
  deductions: EmployeeDeduction[], grossCents: number, alreadyCents = 0,
  reserve: number | ((ficaExemptCents: number) => number) = 0,
): DeductionLine[] {
  // `reserve`: what must stay in the pay whatever is deducted: the employee's Social Security and Medicare.
  // Codex #1062: given as a function of the section 125 (FICA-exempt) amount taken so far, because such a
  // deduction lowers that tax too: a $950 health deduction from $1,000 leaves $50 of FICA wages, so it fits
  // in full. A deferral does not lower FICA wages, so it only gets what is left above the reserve.
  const reserveFor = typeof reserve === 'function' ? reserve : () => reserve;
  const room = Math.max(0, grossCents - alreadyCents);
  let taken = 0;
  let exempt = 0;
  return deductions.filter(d => d.kind === 'pre_tax').map(d => {
    const want = requested(d, grossCents);
    let cents: number;
    if (d.ficaExempt) {
      // the most of `want` that still leaves the tax on the FICA wages after it (x + tax(x) rises with x)
      const fits = (x: number) => taken + x + reserveFor(exempt + x) <= room;
      let lo = 0;
      let hi = want;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (fits(mid)) lo = mid; else hi = mid - 1;
      }
      cents = fits(lo) ? lo : 0;
      exempt += cents;
    } else {
      cents = Math.min(want, Math.max(0, room - taken - reserveFor(exempt)));
    }
    taken += cents;
    return { id: d.id, name: d.name, kind: d.kind, cents, requestedCents: want };
  });
}

/**
 * Garnishments, then after-tax deductions, from what is left after pre-tax deductions and taxes.
 * `disposableCents` is gross pay less the taxes withheld.
 */
export function afterTaxLines(deductions: EmployeeDeduction[], leftCents: number, grossCents: number, disposableCents: number): DeductionLine[] {
  let left = Math.max(0, leftCents);
  let garnished = 0;
  const lines: DeductionLine[] = [];
  for (const d of deductions.filter(x => x.kind === 'garnishment')) {
    const want = requested(d, disposableCents);
    const room = Math.max(0, Math.floor(disposableCents * (d.maxPercent ?? DEFAULT_GARNISHMENT_PERCENT) / 100) - garnished);
    const cents = Math.min(want, room, left);
    garnished += cents;
    left -= cents;
    lines.push({ id: d.id, name: d.name, kind: d.kind, cents, requestedCents: want });
  }
  for (const d of deductions.filter(x => x.kind === 'post_tax')) {
    const want = requested(d, grossCents);
    const cents = Math.min(want, left);
    left -= cents;
    lines.push({ id: d.id, name: d.name, kind: d.kind, cents, requestedCents: want });
  }
  return lines;
}
