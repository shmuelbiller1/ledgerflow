import test from 'node:test';
import assert from 'node:assert/strict';
import { summarizeLeaseSchedule } from '../extensions/verticalAccounting/manifest';


test('lease schedule manifest interprets its configured annual rate as a percent on zero- and three-decimal books', () => {
  // By hand, monthly rate = 5.5% / 12. JPY 120,000 paid next month gives PV 119,453 and interest 547.
  // KWD 120,000.000 is 120,000,000 fils; its PV is 119,452,509 fils, interest 547,491 fils.
  for (const [currency, paymentCents, expectedPv, expectedInterest] of [
    ['JPY', 120_000, 119_453, 547],
    ['KWD', 120_000_000, 119_452_509, 547_491],
  ] as const) {
    const result = summarizeLeaseSchedule([paymentCents], 5.5);
    assert.equal(result.pvAmountCents, expectedPv, currency);
    assert.equal(result.schedule[0].interestCents, expectedInterest, currency);
    assert.equal(result.schedule[0].closingLiabilityCents, 0, currency);
  }
});
