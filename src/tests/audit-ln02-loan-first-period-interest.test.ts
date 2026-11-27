/**
 * Audit #1002, LN-02: the first installment charges the interest of the whole first period — a payment
 * holiday or a short stub — not always one month.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLoanSchedule, firstPeriodInterestCents } from '../lib/loanSchedule';

const loan = (startDate: string, firstPaymentDate?: string) => {
  const r = buildLoanSchedule({ principalCents: 10_000_000, annualRate: 0.12, termMonths: 12, startDate, ...(firstPaymentDate ? { firstPaymentDate } : {}) });
  assert.ok(r.ok);
  return r.schedule;
};

test('LN-02: $100,000 at 12% with a 3-month payment holiday accrues $3,000 by the first payment', () => {
  const s = loan('2026-01-01', '2026-04-01');
  assert.equal(s.installments[0].interestCents, 300_000);
  assert.equal(s.installments[0].dueDate, '2026-04-01');
  // the principal still amortises as a regular schedule and closes at zero
  const regular = loan('2026-01-01');
  assert.deepEqual(s.installments.map(i => i.principalCents), regular.installments.map(i => i.principalCents));
  assert.equal(s.installments.at(-1)!.balanceCents, 0);
  assert.equal(s.totalInterestCents - regular.totalInterestCents, 200_000, 'two more months of interest');
  assert.equal(s.installments[0].paymentCents, s.installments[0].principalCents + 300_000);
});

test('LN-02: a 7-day stub charges seven days actual/365 ($230.14)', () => {
  assert.equal(loan('2026-01-25', '2026-02-01').installments[0].interestCents, 23_014);
});

test('LN-02: one month exactly is unchanged, including month ends', () => {
  assert.equal(loan('2026-01-01').installments[0].interestCents, 100_000);
  assert.equal(loan('2026-01-31').installments[0].interestCents, 100_000, '31 Jan → 28 Feb is one month');
  assert.equal(firstPeriodInterestCents(10_000_000, 0.12, '2026-01-15', '2026-03-01'), 100_000 + 46_027, 'one month and 14 days ($460.27)');
  assert.equal(firstPeriodInterestCents(10_000_000, 0, '2026-01-01', '2026-04-01'), 0);
});
