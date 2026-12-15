/**
 * Pure zero-I/O vertical accounting schedule calculators (ENG-1b / EXT-1).
 *
 * Every function in `src/domain/accounting/` operates strictly on integer minor units and plain
 * arguments: zero React, Zustand, Express, database drivers, network calls, or wall-clock reads.
 */

export interface LeaseScheduleLine {
  period: number;
  openingLiabilityCents: number;
  paymentCents: number;
  interestCents: number;
  principalReductionCents: number;
  closingLiabilityCents: number;
}

export interface LoanInstallmentSplit {
  installmentCents: number;
  interestCents: number;
  principalCents: number;
  closingPrincipalCents: number;
}

function assertNonNegativeSafeInt(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative safe integer`);
  }
}

/**
 * ASC 842 present value of periodic lease payments (ordinary annuity, monthly compounding when
 * `periodsPerYear` = 12), rounded to nearest integer minor unit.
 */
export function computeLeaseRightOfUsePresentValue(
  paymentsCents: readonly number[],
  annualDiscountRate: number,
  periodsPerYear = 12,
): number {
  if (!Number.isFinite(annualDiscountRate) || annualDiscountRate < 0) {
    throw new Error('annualDiscountRate must be a non-negative finite number');
  }
  if (!Number.isSafeInteger(periodsPerYear) || periodsPerYear <= 0) {
    throw new Error('periodsPerYear must be a positive integer');
  }
  const periodicRate = annualDiscountRate / periodsPerYear;
  let pv = 0;
  for (let i = 0; i < paymentsCents.length; i++) {
    const payment = paymentsCents[i];
    assertNonNegativeSafeInt(payment, `paymentsCents[${i}]`);
    const discountFactor = periodicRate === 0 ? 1 : Math.pow(1 + periodicRate, i + 1);
    pv += payment / discountFactor;
  }
  return Math.round(pv);
}

/**
 * Builds an ASC 842 lease liability amortization schedule in integer minor units, settling any
 * rounding residual on the final period so the closing liability reaches zero cleanly.
 */
export function buildLeaseAmortizationSchedule(
  paymentsCents: readonly number[],
  annualDiscountRate: number,
  periodsPerYear = 12,
): LeaseScheduleLine[] {
  if (paymentsCents.length === 0) return [];
  // Both schedule and present value take an annual fractional rate (0.055 for 5.5%).
  const periodicRate = annualDiscountRate / periodsPerYear;
  let liability = computeLeaseRightOfUsePresentValue(paymentsCents, annualDiscountRate, periodsPerYear);
  const lines: LeaseScheduleLine[] = [];

  for (let i = 0; i < paymentsCents.length; i++) {
    const paymentCents = paymentsCents[i];
    const isLast = i === paymentsCents.length - 1;
    const rawInterest = Math.round(liability * periodicRate);
    // Allow negative principal reduction during payment holidays or below-interest periods so
    // accrued unpaid interest capitalizes onto the liability; settle rounding residual on the last period.
    const principalReductionCents = isLast
      ? liability
      : Math.min(liability, paymentCents - rawInterest);
    const interestCents = paymentCents - principalReductionCents;
    const closingLiabilityCents = liability - principalReductionCents;
    lines.push({
      period: i + 1,
      openingLiabilityCents: liability,
      paymentCents,
      interestCents,
      principalReductionCents,
      closingLiabilityCents,
    });
    liability = closingLiabilityCents;
  }
  return lines;
}

/**
 * ASC 606 straight-line deferred-revenue recognition slice (`1`-indexed `periodIndex`), settling
 * any integer remainder on the final period so `sum(slices) === totalContractCents`.
 */
export function computeDeferredRevenueSlice(
  totalContractCents: number,
  totalPeriods: number,
  periodIndex: number,
): number {
  assertNonNegativeSafeInt(totalContractCents, 'totalContractCents');
  if (!Number.isSafeInteger(totalPeriods) || totalPeriods <= 0) {
    throw new Error('totalPeriods must be a positive integer');
  }
  if (!Number.isSafeInteger(periodIndex) || periodIndex < 1 || periodIndex > totalPeriods) {
    throw new Error('periodIndex must be between 1 and totalPeriods');
  }
  const baseSlice = Math.floor(totalContractCents / totalPeriods);
  if (periodIndex === totalPeriods) {
    return totalContractCents - baseSlice * (totalPeriods - 1);
  }
  return baseSlice;
}

/**
 * Pure loan installment split into interest and principal in integer minor units.
 */
export function computeLoanInstallmentBreakdown(
  remainingPrincipalCents: number,
  annualRatePercent: number,
  remainingInstallments: number,
  periodsPerYear = 12,
): LoanInstallmentSplit {
  assertNonNegativeSafeInt(remainingPrincipalCents, 'remainingPrincipalCents');
  if (!Number.isFinite(annualRatePercent) || annualRatePercent < 0) {
    throw new Error('annualRatePercent must be a non-negative finite number');
  }
  if (!Number.isSafeInteger(remainingInstallments) || remainingInstallments <= 0) {
    throw new Error('remainingInstallments must be a positive integer');
  }
  if (remainingPrincipalCents === 0) {
    return { installmentCents: 0, interestCents: 0, principalCents: 0, closingPrincipalCents: 0 };
  }
  const periodicRate = annualRatePercent / 100 / periodsPerYear;
  const interestCents = Math.round(remainingPrincipalCents * periodicRate);
  if (remainingInstallments === 1) {
    return {
      installmentCents: remainingPrincipalCents + interestCents,
      interestCents,
      principalCents: remainingPrincipalCents,
      closingPrincipalCents: 0,
    };
  }
  const installmentCents = periodicRate === 0
    ? Math.round(remainingPrincipalCents / remainingInstallments)
    : Math.round(
      (remainingPrincipalCents * periodicRate) / (1 - Math.pow(1 + periodicRate, -remainingInstallments)),
    );
  const principalCents = Math.max(0, Math.min(remainingPrincipalCents, installmentCents - interestCents));
  return {
    installmentCents: principalCents + interestCents,
    interestCents,
    principalCents,
    closingPrincipalCents: remainingPrincipalCents - principalCents,
  };
}
