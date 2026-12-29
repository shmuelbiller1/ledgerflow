/**
 * D-36 (il-tax): the self-employed National Insurance table (A-102), worked by hand on the 2026 row (minimum ₪3,442,
 * reduced grade ₪7,703, maximum ₪51,910; national insurance 4.47% / 12.83%, health 3.23% / 5.17%) and the 2025 row
 * (₪3,134 / ₪7,522 / ₪50,695, same rates).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IL_SELF_EMPLOYMENT_NI_ROWS, ilSelfEmploymentNiMonthlyAdvanceCents, ilSelfEmploymentNiPeriodSettlementCents, ilSelfEmploymentNiProblems,
  type IlSelfEmploymentNiFigure, type IlSelfEmploymentNiRow,
} from '../areas/tax/domain/tax/ilSelfEmploymentNationalInsurance';

const figure = (f: IlSelfEmploymentNiFigure | undefined) => f && [f.row.validFrom, f.baseCents, f.reducedBaseCents, f.fullBaseCents, f.niCents, f.healthCents, f.totalCents, f.clampedToMinimum, f.clampedToMaximum];

test('D-36 il-tax NI: the monthly advance at the floor, at the ceiling and just past both', () => {
  // ₪0 → the minimum ₪3,442: 344,200 × 4.47% = 15,385.74 → 15,386; × 3.23% = 11,117.66 → 11,118; ₪265.04 (the Authority: ₪265)
  assert.deepEqual(figure(ilSelfEmploymentNiMonthlyAdvanceCents(0, '2026-03-01')), ['2026-01-01', 344_200, 344_200, 0, 15_386, 11_118, 26_504, true, false]);
  assert.deepEqual(figure(ilSelfEmploymentNiMonthlyAdvanceCents(344_200, '2026-03-01')), ['2026-01-01', 344_200, 344_200, 0, 15_386, 11_118, 26_504, false, false]);
  // the maximum ₪51,910: 770,300 × 4.47% = 34,432.41 plus 4,420,700 × 12.83% = 567,175.81 → 601,608; health 24,880.69 +
  // 228,550.19 → 253,431; ₪8,550.39 (the Authority: ₪8,550). One agora more is capped, and says so.
  assert.deepEqual(figure(ilSelfEmploymentNiMonthlyAdvanceCents(5_191_000, '2026-03-01')), ['2026-01-01', 5_191_000, 770_300, 4_420_700, 601_608, 253_431, 855_039, false, false]);
  assert.deepEqual(figure(ilSelfEmploymentNiMonthlyAdvanceCents(5_191_001, '2026-03-01')), ['2026-01-01', 5_191_000, 770_300, 4_420_700, 601_608, 253_431, 855_039, false, true]);
  // the 2025 row's last day: 313,400 × 4.47% = 14,008.98 → 14,009; × 3.23% = 10,122.82 → 10,123
  assert.deepEqual(figure(ilSelfEmploymentNiMonthlyAdvanceCents(1, '2025-12-31')), ['2025-02-01', 313_400, 313_400, 0, 14_009, 10_123, 24_132, true, false]);
  for (const [cents, date] of [[-1, '2026-03-01'], [1.5, '2026-03-01'], [0, '2024-06-15']] as const) assert.equal(ilSelfEmploymentNiMonthlyAdvanceCents(cents, date), undefined);
});

test('D-36 il-tax NI: the settlement scales the floor by the months, and refuses what it cannot read', () => {
  // two months of nothing → 2 × ₪3,442 = ₪6,884, below the grade: 688,400 ÷ (1 + 0.52 × 4.47%) = 688,400 ÷ 1.023244 = 672,762.4 →
  // 672,762; the deduction is 15,638; 672,762 × 4.47% = 30,072.46 → 30,072; × 3.23% = 21,730.21 → 21,730
  const two = ilSelfEmploymentNiPeriodSettlementCents(0, '2026-03-01', 2)!;
  assert.deepEqual([...figure(two)!, two.section345DeductionCents], ['2026-01-01', 672_762, 672_762, 0, 30_072, 21_730, 51_802, true, false, 15_638]);
  // one month: 344,200 ÷ 1.023244 = 336,381.3 → 336,381
  assert.equal(ilSelfEmploymentNiPeriodSettlementCents(0, '2026-03-01', 1)?.baseCents, 336_381);
  // one month of ₪50,000, above the grade: (5,000,000 + 770,300 × 0.52 × 8.36%) ÷ (1 + 0.52 × 12.83%) = 5,033,486.48 ÷ 1.066716 =
  // 4,718,674.6 → 4,718,675; the deduction is 281,325
  const high = ilSelfEmploymentNiPeriodSettlementCents(5_000_000, '2026-03-01', 1)!;
  assert.deepEqual([high.baseCents, high.reducedBaseCents, high.fullBaseCents, high.section345DeductionCents], [4_718_675, 770_300, 3_948_375, 281_325]);
  for (const [cents, date, months] of [[-1, '2026-03-01', 3], [1.5, '2026-03-01', 3], [100, '2026-03-01', 0], [100, '2026-03-01', -1], [100, '2026-03-01', 1.5], [100, '2024-01-01', 3]] as const) {
    assert.equal(ilSelfEmploymentNiPeriodSettlementCents(cents, date, months), undefined, `${cents} ${date} ${months}`);
  }
});

test('D-36 il-tax NI: the table checks itself, row by row and against the Authority\'s published advances', () => {
  assert.deepEqual(ilSelfEmploymentNiProblems(), []);
  const problems = (change: (rows: IlSelfEmploymentNiRow[]) => IlSelfEmploymentNiRow[]) => ilSelfEmploymentNiProblems(change(
    IL_SELF_EMPLOYMENT_NI_ROWS.map(r => ({ ...r, source: { ...r.source }, corroboratedBy: r.corroboratedBy.map(c => ({ ...c })) })),
  ));
  assert.deepEqual(problems(r => { r[1].validFrom = '2026-1-01'; return r; }), ['2026-1-01: validFrom is not a date', '2026 must have a row'], 'fromBad');
  assert.deepEqual(problems(r => { r[1].validFrom = '2026-01-01x'; return r; }), ['2026-01-01x: validFrom is not a date'], 'fromBad2');
  assert.deepEqual(problems(r => { r[0].validTo = '2025-12-31x'; return r; }), ['2025-02-01: validTo is not a date'], 'toBad');
  assert.deepEqual(problems(r => { r[0].validTo = ' 2025-12-31'; return r; }), ['2025-02-01: validTo is not a date', '2025-02-01: ends before it starts', '2025 must begin on 1 February, not 1 January'], 'toBad2');
  assert.deepEqual(problems(r => { r[0].validTo = '2025-01-31'; return r; }), ['2025-02-01: ends before it starts', '2025 must begin on 1 February, not 1 January'], 'endsBefore');
  assert.deepEqual(problems(r => { r[0].validTo = '2025-02-01'; return r; }), ['2025 must begin on 1 February, not 1 January'], 'endsSame');
  assert.deepEqual(problems(r => { r[0].validTo = '2026-01-01'; return r; }), ['2026-01-01: overlaps 2025-02-01', '2026-01-01: publishedMaxMonthlyAdvanceCents is 855000 at the Authority, this table returns 835000'], 'overlap');
  assert.deepEqual(problems(r => { r[0].validTo = '2025-12-31'; return r; }), [], 'touching');
  assert.deepEqual(problems(r => { delete r[0].validTo; return r; }), ['2026-01-01: an open-ended row must be the last one', '2026-01-01: publishedMaxMonthlyAdvanceCents is 855000 at the Authority, this table returns 835000'], 'openNotLast');
  assert.deepEqual(problems(r => { r[1].validFrom = '2025-02-01'; delete r[0].validTo; return r; }), ['2025-02-01: publishedMaxMonthlyAdvanceCents is 855000 at the Authority, this table returns 835000'], 'openSame');
  assert.deepEqual(problems(r => { r[0].minMonthlyIncomeCents = 0; return r; }), ['2025-02-01: minMonthlyIncomeCents must be a positive integer of agorot'], 'minZero');
  assert.deepEqual(problems(r => { r[0].minMonthlyIncomeCents = 1.5; return r; }), ['2025-02-01: minMonthlyIncomeCents must be a positive integer of agorot'], 'minFrac');
  assert.deepEqual(problems(r => { r[0].minMonthlyIncomeCents = 752201; return r; }), ['2025-02-01: the minimum income is above the reduced grade'], 'minAbove');
  assert.deepEqual(problems(r => { r[0].minMonthlyIncomeCents = 752200; return r; }), [], 'minEq');
  assert.deepEqual(problems(r => { r[0].reducedBandCeilingCents = 5069501; return r; }), ['2025-02-01: the reduced grade is above the maximum income'], 'gradeAbove');
  assert.deepEqual(problems(r => { r[0].reducedBandCeilingCents = 5069500; return r; }), [], 'gradeEq');
  assert.deepEqual(problems(r => { r[0].healthReducedBp = 0; return r; }), ['2025-02-01: healthReducedBp must be a positive number of basis points below 100%'], 'bpZero');
  assert.deepEqual(problems(r => { r[0].niReducedBp = 4.5; return r; }), ['2025-02-01: niReducedBp must be a positive number of basis points below 100%'], 'bpFrac');
  assert.deepEqual(problems(r => { r[0].niFullBp = 10000; return r; }), ['2025-02-01: niFullBp must be a positive number of basis points below 100%'], 'bp100');
  assert.deepEqual(problems(r => { r[0].niFullBp = 9999; return r; }), [], 'bp9999');
  assert.deepEqual(problems(r => { r[0].niReducedBp = 1283; return r; }), ['2025-02-01: the reduced national-insurance rate is not below the regular one'], 'niEq');
  assert.deepEqual(problems(r => { r[0].healthReducedBp = 517; return r; }), ['2025-02-01: the reduced health rate is not below the regular one'], 'hEq');
  assert.deepEqual(problems(r => { r[0].source.url = 'http://x'; return r; }), ['2025-02-01: source must be https'], 'http');
  assert.deepEqual(problems(r => { r[0].source.url = 'see https://x'; return r; }), ['2025-02-01: source must be https'], 'http2');
  assert.deepEqual(problems(r => { r[0].source.retrieved = '2026-10-20x'; return r; }), ['2025-02-01: the source needs the day it was read'], 'ret');
  assert.deepEqual(problems(r => { r[0].source.retrieved = 'x2026-10-20'; return r; }), ['2025-02-01: the source needs the day it was read'], 'ret2');
  assert.deepEqual(problems(r => { r[0].corroboratedBy[0].url = 'see https://x'; return r; }), ['2025-02-01: a corroborating url must be https'], 'corr');
  assert.deepEqual(problems(r => { r[0].corroboratedBy[0].note = ''; return r; }), ['2025-02-01: a corroborating url must say what it carries'], 'corrNote');
  assert.deepEqual(problems(r => { r[1].publishedMinMonthlyAdvanceCents = 26600; return r; }), ['2026-01-01: publishedMinMonthlyAdvanceCents is 26600 at the Authority, this table returns 26500'], 'pubMin');
  assert.deepEqual(problems(r => { r[1].publishedMaxMonthlyAdvanceCents = 855100; return r; }), ['2026-01-01: publishedMaxMonthlyAdvanceCents is 855100 at the Authority, this table returns 855000'], 'pubMax');
  assert.deepEqual(problems(r => { r[0].publishedMinMonthlyAdvanceCents = 1; return r; }), ['2025-02-01: publishedMinMonthlyAdvanceCents is 1 at the Authority, this table returns 24100'], 'pub2025');
  assert.deepEqual(problems(r => { r.push({ ...r[1], validFrom: '2026-01-01', publishedMinMonthlyAdvanceCents: 1 }); return r; }), ['2026-01-01: publishedMinMonthlyAdvanceCents is 1 at the Authority, this table returns 26500'], 'dupFrom');
  assert.deepEqual(problems(r => r.slice(0, 1)), ['2026 must have a row'], 'no2026');
  assert.deepEqual(problems(r => { r[0].validFrom = '2024-01-01'; return r; }), ['2024 must have no row until its circular is read', '2025 must begin on 1 February, not 1 January'], 'has2024');
  assert.deepEqual(problems(r => { r[0].validFrom = '2025-01-01'; return r; }), ['2025 must begin on 1 February, not 1 January'], 'jan2025');
  assert.deepEqual(problems(r => r.slice(1)), ['2025 must begin on 1 February, not 1 January'], 'no2025');
});
