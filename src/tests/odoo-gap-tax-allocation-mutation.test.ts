/**
 * Odoo gap matrix continuation #2: mutation-hardened worked examples for `computeTax`
 * (compound ordering, inclusive rounding policies, multi-part negative residual step-back,
 * zero/empty component guards) and `splitAllocations` / `allocateCents` (largest-remainder
 * deterministic tie-breaking, receivable vs payable realized FX sign across EUR/ILS/JPY/KWD,
 * `clearedBaseCents` override vs length-mismatch fallback, and `assertApplicationDate` boundaries).
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { allocateCents } from '../lib/Allocation';
import { computeTax, effectiveRate, roundTaxCents, type TaxCode } from '../areas/tax/domain/taxCodes';
import {
  ALLOCATIONS,
  AllocationError,
  allocationId,
  assertApplicationDate,
  baseFigures,
  realizedFxFor,
  recordAllocation,
  splitAllocations,
  type NewAllocation,
} from '../server/services/allocationLedger';

const EUR = 'EUR';
const ILS = 'ILS';
const JPY = 'JPY';
const KWD = 'KWD';

describe('Odoo gap #2a: computeTax compound ordering, inclusive rounding, and residual guards', () => {
  test('compound component order changes both effectiveRate and taxCents (Quebec-style vs reversed)', () => {
    const gstThenCompoundQst: TaxCode = {
      id: 'qc-forward',
      name: 'GST + compound QST',
      treatment: 'standard',
      components: [
        { name: 'GST', rate: 5 },
        { name: 'QST', rate: 9.975, compound: true },
      ],
    };
    const compoundFirstThenFlat: TaxCode = {
      id: 'qc-reversed',
      name: 'QST first + flat GST',
      treatment: 'standard',
      components: [
        { name: 'QST', rate: 9.975, compound: true },
        { name: 'GST', rate: 5, compound: false },
      ],
    };

    assert.ok(Math.abs(effectiveRate(gstThenCompoundQst.components) - 0.1547375) < 1e-12);
    assert.ok(Math.abs(effectiveRate(compoundFirstThenFlat.components) - 0.14975) < 1e-12);

    const forward = computeTax(10_000, gstThenCompoundQst);
    assert.deepEqual(forward.components.map(c => c.taxCents), [500, 1047]);
    assert.equal(forward.taxCents, 1547);
    assert.equal(forward.netCents, 10_000);

    const reversed = computeTax(10_000, compoundFirstThenFlat);
    assert.deepEqual(reversed.components.map(c => c.taxCents), [998, 500]);
    assert.equal(reversed.taxCents, 1498);
  });

  test('three-stage cascading compound tax round-trips between exclusive and inclusive gross', () => {
    const cascade: TaxCode = {
      id: 'cascade-3',
      name: 'Three-stage compound',
      treatment: 'standard',
      components: [
        { name: 'Duty', rate: 10 },
        { name: 'Excise', rate: 5, compound: true },
        { name: 'Levy', rate: 2, compound: true },
      ],
    };
    const exclusive = computeTax(10_000, cascade, false);
    assert.deepEqual(exclusive.components.map(c => c.taxCents), [1000, 550, 231]);
    assert.equal(exclusive.taxCents, 1781);

    const inclusive = computeTax(11_781, cascade, true);
    assert.equal(inclusive.netCents, 10_000);
    assert.equal(inclusive.taxCents, 1781);
    assert.deepEqual(inclusive.components.map(c => c.taxCents), [1000, 550, 231]);
  });

  test('inclusive default half_up rounds net first (gross 3 at 100% -> net 2, tax 1)', () => {
    const duty100: TaxCode = {
      id: 'duty-100',
      name: 'Duty 100%',
      treatment: 'standard',
      components: [{ name: 'Duty', rate: 100 }],
    };
    // netFromGross(3, 1.0) = round(1.5) = 2 -> tax 1; subtracting roundTaxCents(1.5, 'half_up') = 2 would give net 1, tax 2.
    const defaultMode = computeTax(3, duty100, true);
    assert.equal(defaultMode.netCents, 2);
    assert.equal(defaultMode.taxCents, 1);
    assert.deepEqual(defaultMode.components, [{ name: 'Duty', rate: 100, taxCents: 1 }]);

    const halfEvenMode = computeTax(3, duty100, true, 'half_even');
    assert.equal(halfEvenMode.netCents, 1);
    assert.equal(halfEvenMode.taxCents, 2);
  });

  test('inclusive multi-component negative residual steps back past a zero-cent trailing component', () => {
    const fourPart: TaxCode = {
      id: 'four-part',
      name: '5 + 5 + 5 + 0.1',
      treatment: 'standard',
      components: [
        { name: 'State', rate: 5 },
        { name: 'County', rate: 5 },
        { name: 'City', rate: 5 },
        { name: 'District', rate: 0.1 },
      ],
    };
    // Gross 109 / 1.151 = 94.699... -> net 95, target tax = 14.
    // Unadjusted component taxes on 95: [5, 5, 5, 0] = 15 (residual -1); District is 0 so City absorbs -1 -> [5, 5, 4, 0].
    const res = computeTax(109, fourPart, true, 'half_up');
    assert.equal(res.netCents, 95);
    assert.equal(res.taxCents, 14);
    assert.deepEqual(res.components.map(c => c.taxCents), [5, 5, 4, 0]);
  });

  test('null, missing-components, non-positive-rate, negative-amount, and reverse-charge rounding edge cases', () => {
    assert.deepEqual(computeTax(1000, null), {
      treatment: 'out_of_scope',
      netCents: 1000,
      taxCents: 0,
      components: [],
      selfAssessedCents: 0,
    });

    const missingComponents = { id: 'bad', name: 'Bad', treatment: 'standard' as const, components: undefined as unknown as [] };
    assert.deepEqual(computeTax(1000, missingComponents, true), {
      treatment: 'standard',
      netCents: 1000,
      taxCents: 0,
      components: [],
      selfAssessedCents: 0,
    });

    const zeroAndInvalid: TaxCode = {
      id: 'zero-rates',
      name: 'Zeroes',
      treatment: 'standard',
      components: [
        { name: 'Zero', rate: 0 },
        { name: 'Neg', rate: -4 },
        { name: 'NaN', rate: Number.NaN },
      ],
    };
    assert.deepEqual(computeTax(1000, zeroAndInvalid, true), {
      treatment: 'standard',
      netCents: 1000,
      taxCents: 0,
      components: [],
      selfAssessedCents: 0,
    });

    const std10: TaxCode = { id: 's10', name: '10%', treatment: 'standard', components: [{ name: 'VAT', rate: 10 }] };
    assert.equal(computeTax(-500, std10).netCents, 0);
    assert.equal(computeTax(-500, std10).taxCents, 0);
    assert.equal(roundTaxCents(Number.NaN), 0);
    assert.equal(roundTaxCents(2.5), 3);

    const rc10: TaxCode = { id: 'rc10', name: 'RC 10%', treatment: 'reverse_charge', components: [{ name: 'RC', rate: 10 }] };
    assert.equal(computeTax(1005, rc10).selfAssessedCents, 101);
    assert.equal(computeTax(1005, rc10, false, 'half_even').selfAssessedCents, 100);
  });
});

describe('Odoo gap #2b: allocateCents and splitAllocations largest-remainder ties and FX signs', () => {
  test('allocateCents breaks equal-remainder ties deterministically from index 0 and validates inputs', () => {
    assert.deepEqual(allocateCents(100, [1, 1, 1]), [34, 33, 33]);
    assert.deepEqual(allocateCents(200, [1, 1, 1]), [67, 67, 66]);
    assert.deepEqual(allocateCents(10, [1, 2, 3]), [2, 3, 5]);
    assert.deepEqual(allocateCents(10, [3, 2, 1]), [5, 3, 2]);
    assert.deepEqual(allocateCents(100, [0, 1, 1]), [0, 50, 50]);
    assert.deepEqual(allocateCents(0, [2, 3]), [0, 0]);
    assert.deepEqual(allocateCents(75, [0]), [75]);
    assert.deepEqual(allocateCents(0, [0]), [0]);
    assert.deepEqual(allocateCents(100, []), []);
    assert.deepEqual(allocateCents(-100, [1, 1, 1]), [-33, -33, -34]);

    assert.throws(() => allocateCents(1.5, [1]), /safe integer/);
    assert.throws(() => allocateCents(10, ['5' as unknown as number]), /invalid weight/);
    assert.throws(() => allocateCents(10, [-1]), /invalid weight/);
    assert.throws(() => allocateCents(10, [Number.NaN]), /invalid weight/);
    assert.throws(() => allocateCents(10, [1, '5' as unknown as number]), /positive finite numbers/);
    assert.throws(() => allocateCents(10, [1, -1]), /positive finite numbers/);
    assert.throws(() => allocateCents(10, [1, Number.NaN]), /positive finite numbers/);
    assert.throws(() => allocateCents(10, [1, Number.POSITIVE_INFINITY]), /positive finite numbers/);
    assert.throws(() => allocateCents(10, [0, 0]), /totalWeight must be > 0/);
  });

  test('splitAllocations distributes largest-remainder ties identically and flips realizedFxCents by side', () => {
    const threeEqual = [
      { documentId: 'doc-1', documentType: 'invoice' as const, amountCents: 100 },
      { documentId: 'doc-2', documentType: 'invoice' as const, amountCents: 100 },
      { documentId: 'doc-3', documentType: 'invoice' as const, amountCents: 100 },
    ];

    const receivableRows = splitAllocations({
      allocations: threeEqual,
      side: 'receivable',
      currency: EUR,
      baseCurrency: ILS,
      documentRate: 1 / 3,
      settlementRate: 2 / 3,
      settledBaseCents: 200,
    });
    assert.deepEqual(receivableRows, [
      { baseClearedCents: 34, baseSettledCents: 67, realizedFxCents: 33 },
      { baseClearedCents: 33, baseSettledCents: 67, realizedFxCents: 34 },
      { baseClearedCents: 33, baseSettledCents: 66, realizedFxCents: 33 },
    ]);

    const payableRows = splitAllocations({
      allocations: threeEqual.map(a => ({ ...a, documentType: 'bill' as const })),
      side: 'payable',
      currency: EUR,
      baseCurrency: ILS,
      documentRate: 1 / 3,
      settlementRate: 2 / 3,
      settledBaseCents: 200,
    });
    assert.deepEqual(payableRows, [
      { baseClearedCents: 34, baseSettledCents: 67, realizedFxCents: -33 },
      { baseClearedCents: 33, baseSettledCents: 67, realizedFxCents: -34 },
      { baseClearedCents: 33, baseSettledCents: 66, realizedFxCents: -33 },
    ]);
  });

  test('splitAllocations honors matching clearedBaseCents and falls back when length differs', () => {
    const pair = [
      { documentId: 'inv-a', documentType: 'invoice' as const, amountCents: 100 },
      { documentId: 'inv-b', documentType: 'invoice' as const, amountCents: 100 },
    ];
    const explicit = splitAllocations({
      allocations: pair,
      side: 'receivable',
      currency: EUR,
      baseCurrency: ILS,
      documentRate: 4,
      settlementRate: 4,
      settledBaseCents: 800,
      clearedBaseCents: [390, 410],
    });
    assert.deepEqual(explicit, [
      { baseClearedCents: 390, baseSettledCents: 400, realizedFxCents: 10 },
      { baseClearedCents: 410, baseSettledCents: 400, realizedFxCents: -10 },
    ]);

    const mismatchedLength = splitAllocations({
      allocations: pair,
      side: 'receivable',
      currency: EUR,
      baseCurrency: ILS,
      documentRate: 4,
      settlementRate: 4,
      settledBaseCents: 800,
      clearedBaseCents: [390],
    });
    assert.deepEqual(mismatchedLength, [
      { baseClearedCents: 400, baseSettledCents: 400, realizedFxCents: 0 },
      { baseClearedCents: 400, baseSettledCents: 400, realizedFxCents: 0 },
    ]);
  });

  test('baseFigures, realizedFxFor, allocationId, and assertApplicationDate across JPY and KWD minor units', () => {
    assert.equal(allocationId('payment', 'op-9', 'pay-2', 'inv-7'), 'payment-op-9-pay-2-inv-7');
    assert.equal(realizedFxFor('receivable', 100, 115), 15);
    assert.equal(realizedFxFor('payable', 100, 115), -15);

    // 100 JPY (0 decimals) -> EUR (2 decimals) scales rate by 100
    assert.deepEqual(baseFigures('receivable', 100, JPY, EUR, 0.0062, 0.0065), {
      baseClearedCents: 62,
      baseSettledCents: 65,
      realizedFxCents: 3,
    });
    // 1000 KWD fils (1.000 KWD, 3 decimals) -> EUR (2 decimals) scales rate by 0.1
    assert.deepEqual(baseFigures('payable', 1000, KWD, EUR, 3.0, 2.95), {
      baseClearedCents: 300,
      baseSettledCents: 295,
      realizedFxCents: 5,
    });

    // Exact same-day and ISO-timestamp dates pass; strictly earlier dates throw 409 AllocationError
    assert.doesNotThrow(() => assertApplicationDate('2026-05-10', '2026-05-10', '2026-05-10', 'invoice INV-1'));
    assert.doesNotThrow(() => assertApplicationDate('2026-05-10T23:59:59Z', '2026-05-10T08:00:00Z', '2026-05-10T09:00:00Z', 'invoice INV-1'));
    assert.doesNotThrow(() => assertApplicationDate('2026-05-10', undefined, undefined, 'invoice INV-1'));

    assert.throws(
      () => assertApplicationDate('2026-05-09T23:59:59Z', '2026-05-10T08:00:00Z', '2026-05-01T00:00:00Z', 'invoice INV-1'),
      (err: unknown) => err instanceof AllocationError
        && err.status === 409
        && err.message === "The application date 2026-05-09 is before the payment's date 2026-05-10",
    );
    assert.throws(
      () => assertApplicationDate('2026-05-09T23:59:59Z', '2026-05-01T00:00:00Z', '2026-05-10T08:00:00Z', 'bill BILL-9'),
      (err: unknown) => err instanceof AllocationError
        && err.status === 409
        && err.message === "The application date 2026-05-09 is before bill BILL-9's date 2026-05-10",
    );
  });

  test('recordAllocation enforces positive integer and dueCents boundaries and stages the canonical ledger row', () => {
    const created: Array<{ ref: string; data: Record<string, unknown> }> = [];
    const fakeDb = {
      collection: (col: string) => ({ doc: (id: string) => `${col}/${id}` }),
    } as never;
    const fakeTx = {
      create: (ref: never, data: Record<string, unknown>) => {
        created.push({ ref: String(ref), data });
      },
    };
    const sampleRow: NewAllocation = {
      workspaceId: 'ws-1',
      side: 'receivable',
      partyId: 'cust-1',
      documentType: 'invoice',
      documentId: 'inv-1',
      kind: 'payment',
      sourceType: 'payment',
      sourceId: 'pay-1',
      operationId: 'op-1',
      date: '2026-05-10',
      amountCents: 100,
      currency: EUR,
      documentRate: 1,
      settlementRate: 1,
      baseClearedCents: 100,
      baseSettledCents: 100,
      realizedFxCents: 0,
      transactionId: 'tx-1',
      fxLineIndex: null,
      createdBy: 'u-1',
    };

    for (const badAmount of [0, -10, 12.5, Number.NaN]) {
      assert.throws(
        () => recordAllocation(fakeDb, fakeTx, { ...sampleRow, amountCents: badAmount }),
        (err: unknown) => err instanceof AllocationError && err.status === 400 && /positive whole amount/.test(err.message),
      );
    }

    assert.throws(
      () => recordAllocation(fakeDb, fakeTx, { ...sampleRow, amountCents: 101 }, { dueCents: 100 }),
      (err: unknown) => err instanceof AllocationError
        && err.status === 409
        && err.message === 'Allocation of 101 exceeds what is due (100) on inv-1',
    );
    assert.equal(created.length, 0);

    // Exact dueCents === amountCents and omitted opts both succeed
    const firstId = recordAllocation(fakeDb, fakeTx, sampleRow, { dueCents: 100 });
    assert.equal(firstId, 'payment-op-1-pay-1-inv-1');
    const secondId = recordAllocation(fakeDb, fakeTx, { ...sampleRow, operationId: 'op-2', amountCents: 250 });
    assert.equal(secondId, 'payment-op-2-pay-1-inv-1');
    assert.equal(created.length, 2);
    assert.equal(created[0].ref, `${ALLOCATIONS}/payment-op-1-pay-1-inv-1`);
    assert.equal(created[0].data.id, 'payment-op-1-pay-1-inv-1');
    assert.equal(created[0].data.dateSource, 'recorded');
    assert.equal(created[0].data.reversesAllocationId, null);
    assert.equal(created[0].data.reversedBy, null);
    assert.equal(created[0].data.backfillRunId, null);
    assert.match(String(created[0].data.createdAt), /^\d{4}-\d{2}-\d{2}T/);
  });
});
