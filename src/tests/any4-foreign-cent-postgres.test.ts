/**
 * #1319 ANY-18: a foreign credit used in parts leaves nothing open. Alder & Quill (fictional), euro books, November 2026,
 * everything in dollars at 1.30. Worked by hand, in euros: 100.02 is 130.026, so 130.03; 50.01 is 65.013, so 65.01, and
 * two of those are 130.02.
 *   a credit of 100.02 on two invoices of 50.01:   receivable -130.03 + 65.01 + 65.01 = -0.01; the last use posts 0.01, a gain
 *   two credits of 50.01 on an invoice of 100.02:  receivable 130.03 - 65.01 - 65.01 = 0.01; the last use posts 0.01, a loss
 *   a supplier's credit of 100.02 on two bills:    payable 130.03 - 65.01 - 65.01 = 0.01; the last use posts 0.01, a loss
 *   the last part not used yet, or books with no exchange account: nothing is posted, and nothing is refused
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const USD = { currency: 'USD', exchangeRate: 1.3 };
const ENOUGH = { timeout: 60_000 };

describe('a foreign credit used in parts', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let customerId: string, vendorId: string, receivable: string, payable: string;
  /** What `work` changed on each account, in the books' currency. */
  const changed = async (codes: string[], work: () => Promise<unknown>) => {
    const held = async () => {
      const lines = (await c.rows('transactions')).flatMap(t => t.lines as Row[]);
      return codes.map(code => lines.filter(l => l.accountId === c.account(code)).reduce((sum, l) => sum + (l.baseAmountCents ?? l.amountCents), 0));
    };
    const start = await held();
    await work();
    return (await held()).map((cents, i) => cents - start[i]);
  };
  const sale = (number: string, amountCents: number) => c.invoice(number, 'Acme', '2026-11-05', '2026-11-30', [['4000', amountCents]], USD);
  const credit = async (number: string, amountCents: number) => {
    const id = `${c.id}_${number}`;
    await c.run('document.post', { action: 'create', collection: 'creditNotes', docId: id, data: { number, customerId, customerName: 'Acme', date: '2026-11-04', status: 'open', ...USD, amountCents, remainingCents: amountCents } });
    return id;
  };
  const use = (creditId: string, documentId: string, amountCents: number, kind = 'customer') => c.run('payment.creditapply', { kind, creditId, documentId, amountCents, date: '2026-11-11' });

  before(async () => {
    app = await startCompanies('any4-cent');
    c = await app.company({ name: 'Alder & Quill', kinds: ['service'], currency: 'EUR', timezone: 'Europe/Dublin', labels: {} });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.importRows('vendors', [{ name: 'Claywork' }]);
    customerId = await c.idOf('customers', 'Acme');
    vendorId = await c.idOf('vendors', 'Claywork');
    receivable = c.codeOf('Receivables');
    payable = c.codeOf('Payables');
  });
  after(async () => { await app?.stop(); });

  test('no exchange account: the credit is used, not refused', ENOUGH, async () => {
    // the ready-made chart brings one
    for (const a of (await c.rows('chartAccounts')).filter(x => x.category === 'Rounding Differences')) await c.run('chartaccount.update', { id: a.id, archived: true });
    assert.deepEqual(await changed([receivable], async () => {
      const note = await credit('CN-0', 100_02);
      await use(note, await sale('I-0A', 50_01), 50_01);
      await use(note, await sale('I-0B', 50_01), 50_01);
    }), [-1]);
  });

  test('one credit on two invoices, by hand', ENOUGH, async () => {
    await c.addAccount('4990', 'Exchange gain or loss', 'revenue', 'Rounding Differences');
    const note = await credit('CN-1', 100_02), first = await sale('I-1A', 50_01), second = await sale('I-1B', 50_01);
    assert.deepEqual(await changed([receivable, '4990'], () => use(note, first, 50_01)), [0, 0], 'the first part');
    assert.deepEqual(await changed([receivable, '4990'], () => use(note, second, 50_01)), [1, -1], 'the last part');
  });

  test('one credit on two invoices, automatically', ENOUGH, async () => {
    assert.deepEqual(await changed([receivable, '4990'], async () => {
      await credit('CN-2', 100_02); await sale('I-2A', 50_01); await sale('I-2B', 50_01);
      await c.run('payment.creditsautoapply', { kind: 'customer' });
    }), [0, -1]);
  });

  test('two credits on one invoice, by hand and automatically', ENOUGH, async () => {
    assert.deepEqual(await changed([receivable, '4990'], async () => {
      const invoice = await sale('I-3', 100_02);
      await use(await credit('CN-3A', 50_01), invoice, 50_01);
      await use(await credit('CN-3B', 50_01), invoice, 50_01);
    }), [0, 1]);
    assert.deepEqual(await changed([receivable, '4990'], async () => {
      await sale('I-4', 100_02); await credit('CN-4A', 50_01); await credit('CN-4B', 50_01);
      await c.run('payment.creditsautoapply', { kind: 'customer' });
    }), [0, 1]);
  });

  test('a supplier\'s credit on two bills', ENOUGH, async () => {
    const billOf = (number: string) => c.bill(number, 'Claywork', '2026-11-05', '2026-11-30', [['5200', 50_01]], USD);
    assert.deepEqual(await changed([payable, '4990'], async () => {
      const note = `${c.id}_VC-1`;
      await c.run('document.post', { action: 'create', collection: 'vendorCredits', docId: note, data: { number: 'VC-1', vendorId, vendorName: 'Claywork', date: '2026-11-04', status: 'open', ...USD, amountCents: 100_02, remainingCents: 100_02 } });
      await use(note, await billOf('B-1A'), 50_01, 'vendor');
      await use(note, await billOf('B-1B'), 50_01, 'vendor');
    }), [0, 1]);
  });
});
