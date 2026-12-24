/**
 * #1319 ANY-17, the owner's choice of 23 Dec: a credit of one branch used on a document of another. Fern & Flint
 * (fictional), two shops, pounds, November 2026. Worked by hand, North / South:
 *   nothing chosen: North's credit of 100.00 pays South's invoice of 100.00     receivable -100.00 / 100.00, as it always was
 *   with an account chosen, the same again                                      receivable no change; between -100.00 / 100.00
 *   credit North 100.00 on an invoice of 60.00 / 40.00, in two parts of 50.00:  first 50.00 / 0, then 10.00 / 40.00; between -40.00 / 40.00
 *   credit North 70.00 on another of 60.00 / 40.00, then 30.00 paid:            60.00 / 10.00, between -10.00 / 10.00; the money 0 / 30.00
 *   automatically: credits North 50.00 and South 50.00 on South's 100.00:       between -50.00 / 50.00
 *   automatically: one credit of 1.00 / 1.00 on 0.51 / 0.50 and 0.49 / 0.50:   both invoices are cleared, nothing between
 *   by hand: a credit of 1.00 / 1.00, 1.01 of it on 0.51 / 0.50, then 0.99 (0.49 / 0.50) on 1.49 / 1.50: that leaves
 *   1.00 / 1.00 open, so the 2.00 paid next is 1.00 / 1.00, and the receivable is nothing for both shops
 *   a supplier's credit North 20.00 on South's bill of 20.00:                   payable no change; between 20.00 / -20.00
 *   100 dollars at 1.30, credit North, on South's 100 dollars at 1.20:          between -130.00 / 130.00, gain 10.00 under South
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const N = { location: 'North' }, S = { location: 'South' };
const SHOPS = ['North', 'South'];
const ENOUGH = { timeout: 60_000 };

describe('a credit of one branch used on a document of another', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let customerId: string, vendorId: string, receivable: string, payable: string;
  const held = async (code: string) => {
    const lines = (await c.rows('transactions')).flatMap(t => t.lines as Row[]).filter(l => l.accountId === c.account(code));
    return SHOPS.map(shop => lines.filter(l => l.dimensions?.location === shop).reduce((sum, l) => sum + (l.baseAmountCents ?? l.amountCents), 0));
  };
  /** What `work` changed on each account, per shop. */
  const changed = async (codes: string[], work: () => Promise<unknown>) => {
    const start = await Promise.all(codes.map(held));
    await work();
    const end = await Promise.all(codes.map(held));
    return end.map((account, i) => account.map((cents, shop) => cents - start[i][shop]));
  };
  const credit = async (number: string, amountCents: number, dimensions: Record<string, string>, more: Row = {}) => {
    const from = await c.invoice(`${number}-I`, 'Acme', '2026-11-02', '2026-11-30', [['4000', amountCents, dimensions]], more);
    await c.run('payment.receive', { customerId, amountCents, paymentDate: '2026-11-03', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: [{ documentId: from, documentType: 'invoice', amountCents }] });
    const id = `${c.id}_${number}`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: id, data: { number, customerId, customerName: 'Acme', invoiceId: from, date: '2026-11-04', status: 'open', currency: 'GBP', ...more, amountCents, remainingCents: amountCents } });
    return id;
  };
  const use = (creditId: string, documentId: string, amountCents: number, kind = 'customer') => c.run('payment.creditapply', { kind, creditId, documentId, amountCents, date: '2026-11-11' });
  const choose = (code: string) => c.run('workspace.settings', { defaultAccountMappings: code ? { 'between labels': c.account(code) } : {} });

  before(async () => {
    app = await startCompanies('any4-between');
    c = await app.company({ name: 'Fern & Flint', kinds: ['multi_brand_ecommerce'], currency: 'GBP', timezone: 'Europe/London', labels: { location: { values: SHOPS, ownBalance: true } } });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    customerId = await c.idOf('customers', 'Acme');
    vendorId = await c.idOf('vendors', 'Claywork');
    receivable = c.codeOf('Receivables');
    payable = c.codeOf('Payables');
    await c.addAccount('1390', 'Between shops', 'asset', 'Other');
    await c.addAccount('4990', 'Exchange gain or loss', 'revenue', 'Rounding Differences');
  });
  after(async () => { await app?.stop(); });

  test('nothing chosen: nothing is posted, as before', ENOUGH, async () => {
    const note = await credit('CN-1', 100_00, N), sale = await c.invoice('I-1', 'Acme', '2026-11-05', '2026-11-30', [['4000', 100_00, S]]);
    const entries = (await c.rows('transactions')).length;
    await use(note, sale, 100_00);
    assert.equal((await c.rows('transactions')).length, entries);
    assert.deepEqual(await held(receivable), [-100_00, 100_00]);
  });

  test('an account chosen: each branch is cleared, and the account holds what they owe each other', ENOUGH, async () => {
    await choose('1390');
    assert.deepEqual(await changed([receivable, '1390'], async () => {
      const note = await credit('CN-2', 100_00, N), sale = await c.invoice('I-2', 'Acme', '2026-11-05', '2026-11-30', [['4000', 100_00, S]]);
      await use(note, sale, 100_00);
    }), [[0, 0], [-100_00, 100_00]]);
  });

  test('labels both have are cleared first, in two parts, and nothing is posted while they agree', ENOUGH, async () => {
    const note = await credit('CN-3', 100_00, N), sale = await c.invoice('I-3', 'Acme', '2026-11-05', '2026-11-30', [['4000', 60_00, N], ['4000', 40_00, S]]);
    assert.deepEqual(await changed([receivable, '1390'], () => use(note, sale, 50_00)), [[0, 0], [0, 0]]);
    assert.deepEqual(await changed([receivable, '1390'], () => use(note, sale, 50_00)), [[40_00, -40_00], [-40_00, 40_00]]);
  });

  test('what is paid afterwards belongs to the branch that is still owed', ENOUGH, async () => {
    assert.deepEqual(await changed([receivable, '1390'], async () => {
      const note = await credit('CN-4', 70_00, N), sale = await c.invoice('I-4', 'Acme', '2026-11-05', '2026-11-30', [['4000', 60_00, N], ['4000', 40_00, S]]);
      await use(note, sale, 70_00);
      assert.deepEqual(await changed(['1010'], () => c.run('payment.receive', { customerId, amountCents: 30_00, paymentDate: '2026-11-20', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: [{ documentId: sale, documentType: 'invoice', amountCents: 30_00 }] })), [[0, 30_00]]);
    }), [[0, 0], [-10_00, 10_00]]);
  });

  test('used automatically, two credits on one invoice', ENOUGH, async () => {
    assert.deepEqual(await changed([receivable, '1390'], async () => {
      await credit('CN-5', 50_00, N); await credit('CN-6', 50_00, S);
      await c.invoice('I-5', 'Acme', '2026-11-05', '2026-11-30', [['4000', 100_00, S]]);
      await c.run('payment.creditsautoapply', { kind: 'customer' });
    }), [[0, 0], [-50_00, 50_00]]);
  });

  test('used automatically, one credit on two invoices with the same branches: nothing is owed between them', ENOUGH, async () => {
    assert.deepEqual(await changed([receivable, '1390'], async () => {
      const from = await c.invoice('CN-8-I', 'Acme', '2026-11-02', '2026-11-30', [['4000', 1_00, N], ['4000', 1_00, S]]);
      await c.run('payment.receive', { customerId, amountCents: 2_00, paymentDate: '2026-11-03', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: [{ documentId: from, documentType: 'invoice', amountCents: 2_00 }] });
      await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: `${c.id}_CN-8`, data: { number: 'CN-8', customerId, customerName: 'Acme', invoiceId: from, date: '2026-11-04', status: 'open', currency: 'GBP', amountCents: 2_00, remainingCents: 2_00 } });
      await c.invoice('I-8', 'Acme', '2026-11-05', '2026-11-28', [['4000', 51, N], ['4000', 50, S]]);
      await c.invoice('I-9', 'Acme', '2026-11-06', '2026-11-30', [['4000', 49, N], ['4000', 50, S]]);
      await c.run('payment.creditsautoapply', { kind: 'customer' });
    }), [[0, 0], [0, 0]]);
  });

  test('used in two parts that need no entry: the payment after them finds each branch\'s own cent', ENOUGH, async () => {
    assert.deepEqual(await changed([receivable, '1390'], async () => {
      const received = (documentId: string, amountCents: number) => c.run('payment.receive', { customerId, amountCents, paymentDate: '2026-11-20', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: [{ documentId, documentType: 'invoice', amountCents }] });
      const from = await c.invoice('CN-9-I', 'Acme', '2026-11-02', '2026-11-30', [['4000', 1_00, N], ['4000', 1_00, S]]);
      await received(from, 2_00);
      const note = `${c.id}_CN-9`;
      await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: note, data: { number: 'CN-9', customerId, customerName: 'Acme', invoiceId: from, date: '2026-11-04', status: 'open', currency: 'GBP', amountCents: 2_00, remainingCents: 2_00 } });
      const entries = (await c.rows('transactions')).length;
      await use(note, await c.invoice('I-10', 'Acme', '2026-11-05', '2026-11-28', [['4000', 51, N], ['4000', 50, S]]), 1_01);
      const next = await c.invoice('I-11', 'Acme', '2026-11-06', '2026-11-30', [['4000', 1_49, N], ['4000', 1_50, S]]);
      await use(note, next, 99);
      assert.equal((await c.rows('transactions')).length, entries + 2, 'only the two invoices were posted');
      assert.deepEqual(await changed(['1010'], () => received(next, 2_00)), [[1_00, 1_00]]);
    }), [[0, 0], [0, 0]]);
  });

  test('a supplier\'s credit on another branch\'s bill', ENOUGH, async () => {
    const billOf = (number: string, shop: Record<string, string>) => c.bill(number, 'Claywork', '2026-11-02', '2026-11-30', [['5200', 20_00, shop]]);
    const from = await billOf('B-1', N);
    await c.run('payment.receive', { vendorId, amountCents: 20_00, paymentDate: '2026-11-03', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: [{ documentId: from, documentType: 'bill', amountCents: 20_00 }] });
    assert.deepEqual(await changed([payable, '1390'], async () => {
      const note = `${c.id}_VC-1`;
      await c.run('document.post', { action: 'create', collection: 'vendorCredits', docId: note, data: { number: 'VC-1', vendorId, vendorName: 'Claywork', billId: from, date: '2026-11-04', status: 'open', currency: 'GBP', amountCents: 20_00, remainingCents: 20_00 } });
      await use(note, await billOf('B-2', S), 20_00, 'vendor');
    }), [[0, 0], [20_00, -20_00]]);
  });

  test('in dollars at two rates: the gain is with the branch whose invoice is paid', ENOUGH, async () => {
    const note = await credit('CN-7', 100_00, N, { currency: 'USD', exchangeRate: 1.3 });
    const sale = await c.invoice('I-7', 'Acme', '2026-11-05', '2026-11-30', [['4000', 100_00, S]], { currency: 'USD', exchangeRate: 1.2 });
    assert.deepEqual(await changed([receivable, '1390', '4990'], () => use(note, sale, 100_00)), [[130_00, -120_00], [-130_00, 130_00], [0, -10_00]]);
  });

  test('every entry balances for each shop, and the account is zero for the company', ENOUGH, async () => {
    for (const entry of await c.rows('transactions')) for (const shop of SHOPS) {
      assert.equal((entry.lines as Row[]).filter(l => l.dimensions?.location === shop).reduce((sum, l) => sum + l.amountCents, 0), 0, entry.description);
    }
    assert.equal((await c.trialBalance('2026-12-31'))['1390'] || 0, 0);
  });
});
