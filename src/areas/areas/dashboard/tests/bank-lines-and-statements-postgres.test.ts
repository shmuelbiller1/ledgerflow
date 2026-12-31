/**
 * #1659 Bank: what a bank line, a statement file and a finished statement may do, on the real server and PostgreSQL. Two bank
 * accounts, because most of what can go wrong needs a second one: a transfer is one entry that two statements show.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { generateImportIdentity } from '../lib/algorithms';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('bank lines and statements', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company, main = '', savings = '', number = 0;
  before(async () => {
    app = await startCompanies('bank-lines');
    c = await app.company({ name: 'Fern & Slate', kinds: ['software_agency'], currency: 'EUR', timezone: 'Europe/Dublin', labels: { project: { values: ['Alpha'] } } });
    await c.addAccount('1020', 'Savings', 'asset', 'Cash');
    [main, savings] = [c.account('1010'), c.account('1020')];
  });
  after(async () => { await app?.stop(); });

  /** Lines as the import screen sends them. */
  const importLines = async (accountId: string | undefined, lines: Array<[date: string, description: string, amount: number]>): Promise<Row> => {
    const seen: Record<string, number> = {};
    return c.run('journal.bulk', { bankLines: lines.map(([date, description, amountCents]) => {
      const key = `${date}|${Math.abs(amountCents)}|${description}`;
      const occurrence = seen[key] ?? 0;
      seen[key] = occurrence + 1;
      return { id: `${c.id}_line_${++number}`, date, description, amountCents, status: 'pending', ...(accountId ? { accountId } : {}), importIdentity: generateImportIdentity('statement_csv', 'line', { date, amountCents, description }, occurrence) };
    }) });
  };
  const lines = async (description: string) => (await c.rows('bankLines')).filter(l => l.description === description);
  const lineOf = async (description: string, accountId?: string) => {
    const [found] = (await lines(description)).filter(l => !accountId || l.accountId === accountId);
    assert.ok(found, description);
    return found;
  };
  const entryOf = async (description: string) => {
    const found = (await c.rows('transactions')).find(t => t.description === description);
    assert.ok(found, description);
    return found;
  };
  const matching = (line: Row, entry: Row) => ({ operations: [
    { type: 'updateBankLine', id: line.id, data: { status: 'matched', matchedTransactionId: entry.id } },
    { type: 'updateTransaction', id: entry.id, data: { status: 'reconciled' } },
  ] });
  const undoing = (line: Row, entry: Row) => ({ operations: [
    { type: 'updateBankLine', id: line.id, data: { status: 'pending', matchedTransactionId: null } },
    { type: 'updateTransaction', id: entry.id, data: { status: 'completed' } },
  ] });
  const statement = (accountId: string, statementDate: string, statementBalanceCents: number, entries: Row[]) =>
    ({ accountId, statementDate, statementBalanceCents, reconciledTransactionIds: entries.map(e => e.id) });

  test('the same fee on the same day in two bank accounts is two lines', async () => {
    await importLines(main, [['2026-03-31', 'Monthly fee', -500]]);
    await importLines(savings, [['2026-03-31', 'Monthly fee', -500]]);
    await importLines(savings, [['2026-03-31', 'Monthly fee', -500]]);
    assert.deepEqual((await lines('Monthly fee')).map(l => l.accountId === main ? 'main' : 'savings').toSorted((a, b) => a.localeCompare(b)), ['main', 'savings']);
  });

  test('a purchase and its refund on one day: a second file that lists the refund first adds the refund, not the purchase again', async () => {
    await importLines(main, [['2026-03-05', 'Card shop', -1200]]);
    await importLines(main, [['2026-03-05', 'Card shop', 1200], ['2026-03-05', 'Card shop', -1200]]);
    assert.deepEqual((await lines('Card shop')).map(l => l.amountCents).toSorted((a, b) => a - b), [-1200, 1200]);
  });

  test('a second line cannot take an entry that has cleared, whichever way it is asked', async () => {
    await c.entry('2026-03-06', 'Desk', [['5000', 900], ['1010', -900]]);
    await importLines(main, [['2026-03-06', 'Desk line', -900], ['2026-03-07', 'Desk line again', -900]]);
    const entry = await entryOf('Desk');
    await c.run('reconciliations.reconcile', matching(await lineOf('Desk line'), entry));
    const again = await lineOf('Desk line again');
    for (const [name, input] of [['reconciliations.reconcile', matching(again, entry)], ['reconciliations.bankline', { id: again.id, data: { status: 'matched', matchedTransactionId: entry.id } }]] as const) {
      const answer = await c.refused(name, input);
      assert.ok(answer.status >= 400 && answer.status < 500, `${name} answered ${answer.status}`);
    }
    assert.equal((await lineOf('Desk line again')).status, 'pending');
  });

  test('a transfer clears in both accounts; taking one side back leaves the other side cleared', async () => {
    await c.entry('2026-03-10', 'To savings', [['1020', 5000], ['1010', -5000]]);
    await importLines(main, [['2026-03-10', 'Out', -5000]]);
    await importLines(savings, [['2026-03-12', 'In', 5000]]);
    const entry = await entryOf('To savings');
    await c.run('reconciliations.reconcile', matching(await lineOf('Out'), entry));
    await c.run('reconciliations.reconcile', matching(await lineOf('In'), entry));
    await c.run('reconciliations.reconcile', undoing(await lineOf('Out'), entry));
    assert.equal((await lineOf('In')).status, 'matched');
    assert.equal((await entryOf('To savings')).status, 'reconciled', 'savings still has it');
    await c.run('reconciliations.reconcile', undoing(await lineOf('In'), entry));
    assert.equal((await entryOf('To savings')).status, 'completed', 'nothing holds it any more');
    await c.run('reconciliations.reconcile', matching(await lineOf('Out'), entry));
    await c.run('reconciliations.reconcile', matching(await lineOf('In'), entry));
  });

  test('an entry is on one statement of an account, and a transfer on one of each', async () => {
    await c.entry('2026-04-02', 'Sale', [['1010', 7000], ['4000', -7000]]);
    const sale = await entryOf('Sale'), transfer = await entryOf('To savings'), desk = await entryOf('Desk');
    await c.run('reconciliations.complete', statement(main, '2026-04-30', 7000 - 5000 - 900, [sale, transfer, desk]));
    const twice = await c.refused('reconciliations.complete', statement(main, '2026-05-31', 8100, [sale]));
    assert.equal(twice.status, 409, JSON.stringify(twice.body));
    await c.run('reconciliations.complete', statement(savings, '2026-04-30', 5000, [transfer]));
    // two people finish the same month at the same moment: one statement is kept
    await c.entry('2026-05-02', 'Second sale', [['1010', 300], ['4000', -300]]);
    const second = await entryOf('Second sale');
    const both = await Promise.all([1, 2].map(() => c.refused('reconciliations.complete', statement(main, '2026-05-31', 1400, [second]))));
    assert.deepEqual(both.map(a => a.status < 300).toSorted((a, b) => Number(a) - Number(b)), [false, true], JSON.stringify(both.map(a => a.body)));
    assert.equal((await c.rows('reconciliations')).filter(r => r.accountId === main && r.statementDate === '2026-05-31').length, 1);
  });

  test('taking a match back does not take the entry off a statement that is finished', async () => {
    await c.run('reconciliations.reconcile', undoing(await lineOf('Out'), await entryOf('To savings')));
    await c.run('reconciliations.reconcile', undoing(await lineOf('In'), await entryOf('To savings')));
    assert.equal((await entryOf('To savings')).status, 'reconciled');
  });
});
