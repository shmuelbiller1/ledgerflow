/**
 * E-33: the books → Uniform Structure assembler. Hand-worked from small book records: only
 * postable in-year entries become B100 lines, issued documents map to the spec's Appendix 1
 * types (305/700/330/710; UF1), each posted customer payment becomes its own receipt (400) with
 * its D120 row, D110 lines add up to the document's net (UF2), B110 openings carry earlier
 * years (UF3), drafts are counted and reported instead of written, and the assembled input
 * feeds the writer to a downloadable file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Bill, ChartAccount, CreditNote, Invoice, Payment, Transaction, VendorCredit } from '../types';
import { UNIFORM_D120 } from '../areas/tax/domain/tax/uniformStructure';
import { buildUniformBooksInput, uniformDate8, type UniformBooksSource } from '../areas/tax/domain/tax/uniformBooksInput';
import { writeUniformFiles, type UniformWriteOptions } from '../areas/tax/domain/tax/uniformStructureWriter';

const OPTIONS: UniformWriteOptions = {
  processDate: '20260115',
  processTime: '0930',
  primaryIdentifier: '42',
  baseCurrency: 'ILS',
  software: { name: 'Ledgerflow', version: 'draft', vendorName: 'Ledgerflow' },
};

function account(id: string, code: string, name: string): ChartAccount {
  return { id, code, name, type: 'asset', category: 'current', archived: false, openingBalanceCents: 0 } as ChartAccount;
}

function tx(id: string, date: string, lines: Transaction['lines'], status = 'posted'): Transaction {
  return {
    id,
    workspaceId: 'ws',
    date,
    type: 'journal',
    totalAmountCents: 0,
    currency: 'USD',
    lines,
    status,
  } as Transaction;
}

function line(id: string, accountId: string, amountCents: number): Transaction['lines'][number] {
  return { id, accountId, amountCents } as Transaction['lines'][number];
}

function invoice(overrides: Partial<Invoice>): Invoice {
  return {
    id: 'inv1',
    number: '1001',
    customerName: 'Acme',
    amountCents: 1180000,
    taxAmountCents: 180000,
    status: 'sent',
    date: '2025-03-01',
    ...overrides,
  } as Invoice;
}

function source(overrides: Partial<UniformBooksSource> = {}): UniformBooksSource {
  return {
    business: { name: 'Test Co', taxId: '512345678', addressLine: 'Herzl 12' },
    taxYear: '2025',
    baseCurrency: 'ILS',
    accounts: [account('a1', '1000', 'Cash'), account('a2', '4000', 'Sales'), account('a3', '2100', 'VAT')],
    transactions: [
      tx('t1', '2025-03-01', [
        line('l1', 'a1', 1180000),
        line('l2', 'a2', -1000000),
        line('l3', 'a3', -180000),
      ]),
    ],
    invoices: [invoice({})],
    bills: [],
    creditNotes: [],
    vendorCredits: [],
    payments: [
      {
        id: 'p1',
        number: 'R-1',
        contactName: 'Acme',
        direction: 'received',
        method: 'bank_transfer',
        amountCents: 1180000,
        status: 'posted',
        allocations: [{ documentId: 'inv1', documentType: 'invoice', amountCents: 1180000 }],
        unappliedCents: 0,
        date: '2025-03-05',
      } as unknown as Payment,
    ],
    inventoryItemCount: 0,
    ...overrides,
  };
}

test('uniformDate8 normalises only real ISO dates', () => {
  assert.equal(uniformDate8('2025-03-05'), '20250305');
  assert.equal(uniformDate8('2025-03-05T10:30:00.000Z'), '20250305');
  assert.equal(uniformDate8('05/03/2025'), '');
  assert.equal(uniformDate8(undefined), '');
});

test('assembled books feed the writer to a downloadable file with the expected records', () => {
  const result = buildUniformBooksInput(source());
  const out = writeUniformFiles(result.input, { ...OPTIONS, baseCurrency: result.baseCurrency });

  assert.deepEqual(out.problems, []);
  assert.equal(out.canDownload, true);

  const counts = Object.fromEntries(out.recordCounts.map(entry => [entry.code, entry.count]));
  assert.equal(counts.B100, 3, 'three journal lines');
  assert.equal(counts.B110, 3, 'three chart accounts');
  assert.equal(counts.C100, 2, 'the invoice (305) and the receipt (400)');
  assert.equal(counts.D120, 1, 'the receipt\'s payment line');
  assert.equal(out.journalDebitsCents, 1180000);
  assert.equal(out.journalCreditsCents, 1180000);
  assert.deepEqual(out.documentTypeTotals, [
    { documentType: '305', count: 1, totalInclVatCents: 1180000, vatAmountCents: 180000 },
    { documentType: '400', count: 1, totalInclVatCents: 1180000, vatAmountCents: 0 },
  ]);
  // the payment wrote as bank transfer (method 4) under its own receipt, not under the invoice
  const d120 = out.bkmvdataText.split('\r\n').find(row => row.startsWith('D120'));
  assert.ok(d120);
  assert.equal(d120.slice(UNIFORM_D120.fields[0].width + 9 + 9, UNIFORM_D120.fields[0].width + 9 + 9 + 3), '400');
  let methodOffset = 0; // the fields array includes recordCode itself
  for (const field of UNIFORM_D120.fields) {
    if (field.key === 'paymentMethod') break;
    methodOffset += field.width;
  }
  assert.equal(d120.slice(methodOffset, methodOffset + 1), '4');
});

test('draft and void documents are skipped and counted, not written', () => {
  const books = source({
    invoices: [
      invoice({ id: 'inv1', number: '1001', status: 'draft' }),
      invoice({ id: 'inv2', number: '1002', status: 'void' }),
      invoice({ id: 'inv3', number: '1003', status: 'sent' }),
    ],
    payments: [],
  });
  const result = buildUniformBooksInput(books);
  assert.equal(result.skipped.documents, 2);
  assert.equal(result.input.documents.length, 1);
  assert.equal(result.input.documents[0].documentNo, '1003');
  assert.ok(result.notes.some(note => /draft or void/.test(note)), result.notes.join(' | '));
});

test('non-postable and out-of-year journal entries never reach B100', () => {
  const books = source({
    transactions: [
      tx('t1', '2025-03-01', [line('l1', 'a1', 100)]),
      tx('t2', '2025-03-02', [line('l2', 'a2', -100)], 'draft'),
      tx('t3', '2026-01-15', [line('l3', 'a1', 500)]),
      tx('t4', '2024-12-31', [line('l4', 'a1', 700)]),
    ],
    invoices: [],
    payments: [],
  });
  const result = buildUniformBooksInput(books);
  assert.equal(result.input.journalEntries.length, 1, 'only the postable 2025 entry');
  assert.equal(result.input.journalEntries[0].transactionNo, '1');
});

test('UF1: every posted customer payment is its own receipt (400), applied or not; drafts and vendor payments are not', () => {
  const books = source({
    invoices: [],
    payments: [
      {
        id: 'p1', number: 'R-7', contactName: 'Walk-in', direction: 'received', method: 'cash', amountCents: 5000, status: 'posted',
        allocations: [{ documentId: 'missing', documentType: 'invoice', amountCents: 5000 }], unappliedCents: 0, date: '2025-03-05',
      } as unknown as Payment,
      {
        id: 'p2', number: 'R-8', direction: 'received', method: 'check', amountCents: 100, status: 'draft',
        allocations: [], unappliedCents: 100, date: '2025-03-06',
      } as unknown as Payment,
      {
        id: 'p3', number: 'PM-1', direction: 'made', method: 'bank_transfer', amountCents: 7000, status: 'posted',
        allocations: [], unappliedCents: 7000, date: '2025-03-07',
      } as unknown as Payment,
    ],
  });
  const result = buildUniformBooksInput(books);
  assert.deepEqual(result.input.documents, [{
    documentType: '400', documentNo: 'R-7', issueDate: '20250305', customerName: 'Walk-in',
    amountAfterDiscountExclVatCents: 5000, vatAmountCents: 0, amountInclVatCents: 5000, lines: [],
    payments: [{ paymentMethod: '1', amountCents: 5000, date: '20250305' }],
  }]);
  assert.equal(result.skipped.vendorPayments, 1);
  assert.ok(result.notes.some(note => /payment\(s\) to vendors in 2025 are not receipts/.test(note)), result.notes.join(' | '));
  const out = writeUniformFiles(result.input, { ...OPTIONS, baseCurrency: result.baseCurrency });
  assert.deepEqual(out.problems, []);
});

test('UF1: D120 rows never sit under a tax invoice, even when two documents share a number', () => {
  const books = source({
    invoices: [invoice({ id: 'inv1', number: '1001' })],
    bills: [
      { id: 'b1', number: '1001', vendorName: 'V1', amountCents: 1000, taxAmountCents: 0, status: 'paid', date: '2025-03-02' } as unknown as Bill,
      { id: 'b2', number: '1001', vendorName: 'V2', amountCents: 2000, taxAmountCents: 0, status: 'paid', date: '2025-03-03' } as unknown as Bill,
    ],
  });
  const result = buildUniformBooksInput(books);
  for (const doc of result.input.documents) {
    assert.equal(doc.payments.length, doc.documentType === '400' ? 1 : 0, `${doc.documentType} ${doc.documentNo}`);
  }
  assert.deepEqual(result.input.documents.map(doc => `${doc.documentType}:${doc.documentNo}:${doc.customerName}`).sort(),
    ['305:1001:Acme', '400:R-1:Acme', '700:1001:V1', '700:1001:V2']);
});

test('UF1: a customer payment with no number is reported, never given an invented number', () => {
  const books = source({
    payments: [{
      id: 'p9', direction: 'received', method: 'cash', amountCents: 100, status: 'posted', allocations: [], unappliedCents: 100, date: '2025-03-05',
    } as unknown as Payment],
  });
  const result = buildUniformBooksInput(books);
  assert.equal(result.skipped.receiptsWithoutNumber, 1);
  const out = writeUniformFiles(result.input, { ...OPTIONS, baseCurrency: result.baseCurrency });
  assert.equal(out.canDownload, false);
  assert.ok(out.problems.some(problem => /Document number .*is missing/.test(problem)), out.problems.join(' | '));
});

test('documents map to the spec types: bill 700, credit note 330, vendor credit 710 (UF1)', () => {
  const books = source({
    invoices: [],
    transactions: [],
    bills: [
      {
        id: 'b1',
        number: 'B-9',
        vendorName: 'Supply Co',
        amountCents: 236000,
        taxAmountCents: 36000,
        status: 'approved',
        date: '2025-04-01',
        splits: [{ id: 's1', amountCents: 200000, accountId: 'a1', taxRate: 18 }],
      } as unknown as Bill,
    ],
    creditNotes: [
      { id: 'c1', number: 'CN-1', customerName: 'Acme', amountCents: -118000, taxAmountCents: -18000, status: 'open', date: '2025-05-01' } as CreditNote,
    ],
    vendorCredits: [
      { id: 'v1', number: 'VC-1', vendorName: 'Supply Co', amountCents: -59000, status: 'open', date: '2025-06-01' } as VendorCredit,
    ],
    payments: [],
  });
  const result = buildUniformBooksInput(books);
  const byType = Object.fromEntries(result.input.documents.map(doc => [doc.documentType, doc]));
  assert.deepEqual(Object.keys(byType).sort(), ['330', '700', '710']);
  assert.equal(byType['700'].documentNo, 'B-9');
  assert.equal(byType['700'].customerName, 'Supply Co');
  assert.equal(byType['700'].amountInclVatCents, 236000);
  assert.equal(byType['700'].lines.length, 1, 'one split → one D110 line');
  assert.equal(byType['330'].lines.length, 1, 'line-less credit note → one synthetic line');
  assert.equal(byType['710'].lines[0].quantity, 1);
});

test('inventory never gets invented: M100 is empty and the gap is a note', () => {
  const result = buildUniformBooksInput(source({ inventoryItemCount: 12 }));
  assert.deepEqual(result.input.inventory, []);
  assert.ok(result.notes.some(note => /M100 stock records are not written/.test(note)), result.notes.join(' | '));
  const out = writeUniformFiles(result.input, OPTIONS);
  assert.equal(out.canDownload, true, 'the M100 gap is a note, not a refusal');
  // the screen shows the assembler's notes alongside the writer's, so the gap is visible
  assert.ok([...result.notes, ...out.notes].some(note => /M100/.test(note)));
});

test('a foreign-currency document or payment blocks the file instead of being written as local money (Gitar #1037-1)', () => {
  const books = source({
    invoices: [
      invoice({}),
      { ...invoice({ id: 'inv2', number: '1002' }), currency: 'USD' } as Invoice,
    ],
    payments: [
      {
        id: 'p1', number: 'R-2', direction: 'received', method: 'cash', amountCents: 5000, currency: 'USD',
        status: 'posted', date: '2025-03-05', unappliedCents: 0,
        allocations: [{ documentId: 'inv1', documentType: 'invoice', amountCents: 5000 }],
      } as unknown as Payment,
    ],
  });
  const result = buildUniformBooksInput(books);
  assert.deepEqual(result.input.documents.map(doc => doc.documentNo), ['1001'], 'the USD invoice is not written as ILS');
  assert.ok(result.problems.some(problem => /Document 1002 is in USD/.test(problem) && /cannot be written/.test(problem)), result.problems.join(' | '));
  assert.ok(result.problems.some(problem => /posted payment on 20250305 is in USD/.test(problem)), result.problems.join(' | '));
  assert.deepEqual(result.input.documents.flatMap(doc => doc.payments), [], 'no receipt or D120 rows from the USD payment');
  // a base-currency document with the same shape passes with no problems
  const clean = buildUniformBooksInput(source({ payments: [] }));
  assert.deepEqual(clean.problems, []);
});

test('a document with no number is refused by the writer, never given the record id (Gitar #1037-4)', () => {
  const books = source({
    invoices: [invoice({ number: undefined }) as Invoice],
    payments: [],
  });
  const result = buildUniformBooksInput(books);
  assert.equal(result.input.documents[0].documentNo, '');
  const out = writeUniformFiles(result.input, { ...OPTIONS, baseCurrency: result.baseCurrency });
  assert.equal(out.canDownload, false);
  assert.ok(out.problems.some(problem => /Document number .*is missing/.test(problem)), out.problems.join(' | '));
});

test('a journal account outside the chart is reported and still gets an account record', () => {
  const books = source({
    transactions: [tx('t1', '2025-03-01', [line('l1', 'ghost', 100), line('l2', 'a1', -100)])],
  });
  const result = buildUniformBooksInput(books);
  assert.ok(result.notes.some(note => /not in the chart of accounts/.test(note)), result.notes.join(' | '));
  assert.ok(result.input.accounts.some(entry => entry.accountKey === 'ghost'));
  const out = writeUniformFiles(result.input, { ...OPTIONS, baseCurrency: result.baseCurrency });
  assert.equal(out.canDownload, true, 'the assembler supplied the B110 the journal needs');
});

// ---- UF2: D110 lines add up to the document's net amount ----

function d110(result: ReturnType<typeof buildUniformBooksInput>, documentNo: string) {
  return result.input.documents.find(doc => doc.documentNo === documentNo)!.lines;
}

test('UF2: prices entered with tax included are written without it, and Σ line totals = C100 net', () => {
  // one line 1,180.00 entered tax-inclusive at 18%: the document is 1,000.00 + 180.00 VAT
  const result = buildUniformBooksInput(source({
    payments: [],
    invoices: [invoice({
      amountCents: 118000, taxAmountCents: 18000, pricesIncludeTax: true,
      items: [{ id: 'i1', description: 'Chair', quantity: 2, rateCents: 59000, amountCents: 118000, accountId: 'a2', taxRate: 18 }],
    } as Partial<Invoice>)],
  }));
  assert.deepEqual(d110(result, '1001'), [
    { description: 'Chair', quantity: 2, unitPriceExclVatCents: 50000, lineDiscountCents: undefined, lineTotalCents: 100000, vatRatePercent: 18 },
  ]);
});

test('UF2: a document discount is spread over the lines as line discounts', () => {
  // lines 600.00 + 400.00, discount 100.00, then 18% VAT: net 900.00, VAT 162.00, total 1,062.00
  const result = buildUniformBooksInput(source({
    payments: [],
    invoices: [invoice({
      amountCents: 106200, taxAmountCents: 16200, discountCents: 10000,
      items: [
        { id: 'i1', description: 'A', quantity: 3, rateCents: 20000, amountCents: 60000, accountId: 'a2', taxRate: 18 },
        { id: 'i2', description: 'B', quantity: 1, rateCents: 40000, amountCents: 40000, accountId: 'a2', taxRate: 18 },
      ],
    } as Partial<Invoice>)],
  }));
  const lines = d110(result, '1001');
  assert.deepEqual(lines.map(l => [l.unitPriceExclVatCents, l.lineDiscountCents, l.lineTotalCents]), [[20000, 6000, 54000], [40000, 4000, 36000]]);
  const doc = result.input.documents.find(entry => entry.documentNo === '1001')!;
  assert.equal(lines.reduce((acc, l) => acc + (l.lineTotalCents ?? 0), 0), doc.amountAfterDiscountExclVatCents);
  // the writer puts the discount in 1266 as a negative amount and the total in 1267
  const out = writeUniformFiles(result.input, { ...OPTIONS, baseCurrency: result.baseCurrency });
  assert.deepEqual(out.problems, []);
  const rows = out.bkmvdataText.split('\r\n').filter(row => row.startsWith('D110'));
  assert.equal(rows.length, 2);
  assert.ok(rows[0].includes('-00000000006000+00000000054000'), rows[0]);
});

test('UF2: lines that already add up to the net keep their unit price and carry their total', () => {
  const result = buildUniformBooksInput(source({
    payments: [],
    invoices: [invoice({
      amountCents: 11800, taxAmountCents: 1800,
      items: [{ id: 'i1', description: 'A', quantity: 4, rateCents: 2500, amountCents: 10000, accountId: 'a2', taxRate: 18 }],
    } as Partial<Invoice>)],
  }));
  assert.deepEqual(d110(result, '1001'), [{ description: 'A', quantity: 4, unitPriceExclVatCents: 2500, lineDiscountCents: undefined, lineTotalCents: 10000, vatRatePercent: 18 }]);
});

test('UF2 audit: a recorded unit price that does not multiply out still gives Σ1267 = net', () => {
  // 3 × 333 = 999, but the line (and the document) is 1000: the writer used to put 999 in 1267.
  const result = buildUniformBooksInput(source({
    payments: [],
    invoices: [invoice({
      amountCents: 1180, taxAmountCents: 180,
      items: [{ id: 'i1', description: 'A', quantity: 3, rateCents: 333, amountCents: 1000, accountId: 'a2', taxRate: 18 }],
    } as Partial<Invoice>)],
  }));
  const [line] = d110(result, '1001');
  assert.equal(line.lineTotalCents, 1000);
  assert.equal((line.unitPriceExclVatCents ?? 0) * line.quantity - (line.lineDiscountCents ?? 0), 1000);
  const out = writeUniformFiles(result.input, { ...OPTIONS, baseCurrency: result.baseCurrency });
  const row = out.bkmvdataText.split('\r\n').find(r => r.startsWith('D110'))!;
  assert.ok(row.includes('+00000000001000'), row);
});

// ---- UF3: B110 opening balance = balance at the end of the year before ----

test('UF3: opening balances carry earlier years, debit positive; income and expense open at zero', () => {
  const accounts = [
    { id: 'bank', code: '1000', name: 'Bank', type: 'asset', openingBalanceCents: 1000000 },
    { id: 'loan', code: '2200', name: 'Loan', type: 'liability', openingBalanceCents: 1000000 },
    { id: 'sales', code: '4000', name: 'Sales', type: 'revenue', openingBalanceCents: 0 },
  ] as ChartAccount[];
  const result = buildUniformBooksInput(source({
    accounts,
    invoices: [],
    payments: [],
    transactions: [
      tx('old', '2024-06-01', [line('o1', 'bank', 50000), line('o2', 'sales', -50000)]),
      tx('older-draft', '2024-06-02', [line('d1', 'bank', 999), line('d2', 'sales', -999)], 'draft'),
      tx('new', '2025-02-01', [line('n1', 'bank', 7000), line('n2', 'sales', -7000)]),
    ],
  }));
  const opening = Object.fromEntries(result.input.accounts.map(entry => [entry.accountKey, entry.openingBalanceCents]));
  // bank 10,000.00 stored + 500.00 earned in 2024; the 2025 entry is the year's activity, not its opening
  assert.deepEqual(opening, { 1000: 1050000, 2200: -1000000, 4000: 0 });
  assert.ok(result.notes.some(note => /1 income or expense account\(s\) have entries before 2025/.test(note)), result.notes.join(' | '));
  const out = writeUniformFiles(result.input, { ...OPTIONS, baseCurrency: result.baseCurrency });
  const loanRow = out.bkmvdataText.split('\r\n').find(row => row.startsWith('B110') && row.includes('Loan'))!;
  assert.ok(loanRow.includes('-00000001000000'), loanRow);
});

test('UF2 (audit B2): a negative line is restated with its sign, so Σ1267 still equals C100 net', () => {
  // tax-inclusive at 18%: 2,360.00 sold, 1,180.00 returned → 1,180.00 incl. VAT = 1,000.00 + 180.00
  const result = buildUniformBooksInput(source({
    payments: [],
    invoices: [invoice({
      amountCents: 118000, taxAmountCents: 18000, pricesIncludeTax: true,
      items: [
        { id: 'i1', description: 'Sold', quantity: 2, rateCents: 118000, amountCents: 236000, accountId: 'a2', taxRate: 18 },
        { id: 'i2', description: 'Returned', quantity: 1, rateCents: -118000, amountCents: -118000, accountId: 'a2', taxRate: 18 },
      ],
    } as Partial<Invoice>)],
  }));
  const lines = d110(result, '1001');
  assert.deepEqual(lines.map(l => [l.unitPriceExclVatCents, l.lineDiscountCents, l.lineTotalCents]), [[100000, undefined, 200000], [-100000, undefined, -100000]]);
  assert.equal(lines.reduce((acc, l) => acc + (l.lineTotalCents ?? 0), 0), 100000);
});

test('UF2 (audit note 3): unit × quantity − discount = line total on every restated line', () => {
  // 3 × 393.33… incl. 18% → net 1,000.00: the unit is rounded up and the gap is a 0.01 line discount
  const result = buildUniformBooksInput(source({
    payments: [],
    invoices: [invoice({
      amountCents: 118000, taxAmountCents: 18000, pricesIncludeTax: true, discountCents: 0,
      items: [{ id: 'i1', description: 'Three', quantity: 3, rateCents: 39333, amountCents: 118000, accountId: 'a2', taxRate: 18 }],
    } as Partial<Invoice>)],
  }));
  const [line] = d110(result, '1001');
  assert.deepEqual([line.unitPriceExclVatCents, line.lineDiscountCents, line.lineTotalCents], [33334, 2, 100000]);
  assert.equal(line.unitPriceExclVatCents! * line.quantity - (line.lineDiscountCents ?? 0), line.lineTotalCents);
  for (const discount of [0, 777, 15000]) {
    const r = buildUniformBooksInput(source({
      payments: [],
      invoices: [invoice({
        amountCents: 100000, taxAmountCents: 15254, pricesIncludeTax: true, discountCents: discount,
        items: [
          { id: 'a', description: 'A', quantity: 3, rateCents: 33333, amountCents: 100000, accountId: 'a2', taxRate: 18 },
          { id: 'b', description: 'B', quantity: 7, rateCents: 1429, amountCents: 10000, accountId: 'a2', taxRate: 18 },
        ],
      } as Partial<Invoice>)],
    }));
    const doc = r.input.documents.find(entry => entry.documentNo === '1001')!;
    for (const l of doc.lines) {
      assert.equal(Math.round(l.unitPriceExclVatCents! * l.quantity) - (l.lineDiscountCents ?? 0), l.lineTotalCents, `discount ${discount}`);
      assert.ok((l.lineDiscountCents ?? 0) >= 0, 'a positive line never gets a negative discount');
    }
    assert.equal(doc.lines.reduce((acc, l) => acc + (l.lineTotalCents ?? 0), 0), doc.amountAfterDiscountExclVatCents, `discount ${discount}`);
  }
});

test('UF3 (audit B1): the server\'s sums of earlier entries are used when given, on top of the stored opening', () => {
  const accounts = [
    { id: 'bank', code: '1000', name: 'Bank', type: 'asset', openingBalanceCents: 500000 },
    { id: 'loan', code: '2200', name: 'Loan', type: 'liability', openingBalanceCents: 100000 },
    { id: 'sales', code: '4000', name: 'Sales', type: 'revenue' },
  ] as ChartAccount[];
  // the browser holds none of 2025 (a closed year); the server says 2025 added 700.00 to the bank
  const result = buildUniformBooksInput(source({
    taxYear: '2026', accounts, invoices: [], payments: [], transactions: [],
    priorEntryBalances: { bank: 70000, loan: -20000, sales: -70000 },
  }));
  const opening = Object.fromEntries(result.input.accounts.map(entry => [entry.accountKey, entry.openingBalanceCents]));
  assert.deepEqual(opening, { 1000: 570000, 2200: -120000, 4000: 0 });
});

// ---- review follow-ups: mixed VAT rates, and the restatement and openings in JPY books ----

test('UF2 review: tax-included lines at different rates each lose only their own VAT', () => {
  // 118.00 at 18% (100.00 + 18.00 VAT) and 100.00 at 0%: net 200.00, VAT 18.00, total 218.00.
  // Spread by entered amount, the 0% line used to carry 91.74 and the 18% line 108.26.
  const result = buildUniformBooksInput(source({
    payments: [],
    invoices: [invoice({
      amountCents: 21800, taxAmountCents: 1800, pricesIncludeTax: true,
      items: [
        { id: 'i1', description: 'Taxed', quantity: 1, rateCents: 11800, amountCents: 11800, accountId: 'a2', taxRate: 18 },
        { id: 'i2', description: 'Zero', quantity: 1, rateCents: 10000, amountCents: 10000, accountId: 'a2', taxRate: 0 },
      ],
    } as Partial<Invoice>)],
  }));
  assert.deepEqual(d110(result, '1001').map(l => [l.description, l.unitPriceExclVatCents, l.lineTotalCents, l.vatRatePercent]), [
    ['Taxed', 10000, 10000, 18],
    ['Zero', 10000, 10000, 0],
  ]);
});

test('UF2 review: a JPY book restates tax-included lines in whole yen', () => {
  // ¥1,100 at 10% (¥1,000 + ¥100) and ¥550 at 10% (¥500 + ¥50), 3 units: net ¥1,500, VAT ¥150, total ¥1,650
  const result = buildUniformBooksInput(source({
    baseCurrency: 'JPY',
    payments: [],
    invoices: [invoice({
      currency: 'JPY', amountCents: 1650, taxAmountCents: 150, pricesIncludeTax: true,
      items: [
        { id: 'i1', description: 'Tea', quantity: 1, rateCents: 1100, amountCents: 1100, accountId: 'a2', taxRate: 10 },
        { id: 'i2', description: 'Cups', quantity: 3, rateCents: 183, amountCents: 550, accountId: 'a2', taxRate: 10 },
      ],
    } as Partial<Invoice>)],
  }));
  const lines = d110(result, '1001');
  // Cups: ¥500 over 3 units → unit ¥167 (rounded up), 3 × 167 = ¥501, line discount ¥1, total ¥500
  assert.deepEqual(lines.map(l => [l.unitPriceExclVatCents, l.lineDiscountCents, l.lineTotalCents]), [[1000, undefined, 1000], [167, 1, 500]]);
  assert.equal(result.baseCurrency, 'JPY');
  const out = writeUniformFiles(result.input, { ...OPTIONS, baseCurrency: result.baseCurrency });
  assert.ok(out.bkmvdataText.split('\r\n').some(row => row.startsWith('D110') && row.includes('+00000000000500')));
});

test('UF3 review: JPY opening balances carry earlier years in whole yen', () => {
  const accounts = [
    { id: 'bank', code: '1000', name: 'Bank', type: 'asset', openingBalanceCents: 100000 },
    { id: 'sales', code: '4000', name: 'Sales', type: 'revenue', openingBalanceCents: 0 },
  ] as ChartAccount[];
  // ¥100,000 stored opening + ¥5,000 earned in 2024 = ¥105,000 at 1 Jan 2025
  const fromHistory = buildUniformBooksInput(source({
    baseCurrency: 'JPY', accounts, invoices: [], payments: [],
    transactions: [tx('old', '2024-06-01', [line('o1', 'bank', 5000), line('o2', 'sales', -5000)])],
  }));
  assert.deepEqual(Object.fromEntries(fromHistory.input.accounts.map(e => [e.accountKey, e.openingBalanceCents])), { 1000: 105000, 4000: 0 });
  // the server's sums win over the loaded history: ¥100,000 + ¥7,000 = ¥107,000
  const fromServer = buildUniformBooksInput(source({
    baseCurrency: 'JPY', accounts, invoices: [], payments: [], transactions: [],
    priorEntryBalances: { bank: 7000, sales: -7000 },
  }));
  assert.deepEqual(Object.fromEntries(fromServer.input.accounts.map(e => [e.accountKey, e.openingBalanceCents])), { 1000: 107000, 4000: 0 });
});

test('UF2 review: mixed VAT rates preserve JPY minor units without a two-decimal assumption', () => {
  // ¥1,100 at 10% and ¥500 at 0%: net ¥1,500 plus ¥100 VAT.
  const result = buildUniformBooksInput(source({
    baseCurrency: 'JPY', payments: [],
    invoices: [invoice({
      currency: 'JPY', amountCents: 1600, taxAmountCents: 100, pricesIncludeTax: true,
      items: [
        { id: 'i1', description: 'Taxed', quantity: 1, rateCents: 1100, amountCents: 1100, accountId: 'a2', taxRate: 10 },
        { id: 'i2', description: 'Zero', quantity: 1, rateCents: 500, amountCents: 500, accountId: 'a2', taxRate: 0 },
      ],
    } as Partial<Invoice>)],
  }));
  assert.deepEqual(d110(result, '1001').map(l => [l.unitPriceExclVatCents, l.lineTotalCents, l.vatRatePercent]), [
    [1000, 1000, 10], [500, 500, 0],
  ]);
});
