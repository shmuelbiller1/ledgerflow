/**
 * #1671 BUG-25: a label is one label, however a record or the books' own list writes its id. Birch & Bell (fictional), two
 * shops, pounds, November 2026. The books' list says "Shop", as an app could write it before 25 Dec 2026, and each shop has
 * its own balance sheet. The records say Shop, shop and SHOP. Worked by hand:
 *   the owner puts in 500.00 (North 300.00, South 200.00)
 *   invoice 100.00: North 60.00, South 40.00; its entry is put back as it stood before, under "Shop"
 *   50.00 is paid: North 30.00, South 20.00; still owed 30.00 and 20.00
 *   rent 80.00 on one line shared half and half: 40.00 each
 *   profit: North 60.00 - 40.00 = 20.00, South 40.00 - 40.00 = 0.00
 *   an older entry, 10.00 of North's rent under "Shop", is undone: nothing is left of it
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { lineLabel } from '../lib/canonicalLineDimensions';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('a label is one label, whatever its capitals (PostgreSQL)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let rent: string;
  const START = '2026-11-01', END = '2026-11-30';
  const books = async () => (await app.db.collection('workspaces').doc(c.id).get()).data() as Row;
  const labels = async () => (await books()).dimensions as Row[];
  const entries = () => c.rows('transactions');
  const held = async (code: string) => {
    const lines = (await entries()).flatMap(t => t.lines as Row[]).filter(l => l.accountId === c.account(code));
    return ['North', 'South'].map(shop => lines.filter(l => lineLabel(l, 'shop') === shop).reduce((sum, l) => sum + l.amountCents, 0));
  };
  /** The entry as it stood in the database before: the id with a capital. */
  const asBefore = async (id: string) => {
    const entry = (await entries()).find(t => t.id === id)!;
    const lines = entry.lines.map((l: Row) => (l.dimensions?.shop ? { ...l, dimensions: { Shop: l.dimensions.shop } } : l));
    assert.ok(lines.some((l: Row) => l.dimensions?.Shop), 'the entry has the label');
    await app.db.collection('transactions').doc(id).update({ lines });
  };
  const post = (lines: Row[], more: Row = {}) => c.refused('journal.create', { transaction: { workspaceId: c.id, date: '2026-11-20', description: 'typed', currency: 'GBP', status: 'completed', type: 'actual', lines, ...more } });

  before(async () => {
    app = await startCompanies('label-any-case');
    c = await app.company({ name: 'Birch & Bell', kinds: ['multi_brand_ecommerce'], currency: 'GBP', timezone: 'Europe/London', labels: {} });
    const shop = { id: 'Shop', name: 'Shop', role: 'self-balancing', enforceOnPost: true };
    await app.db.collection('workspaces').doc(c.id).update({ dimensions: [...await labels(), shop] });
    // values sent under another spelling stand with the label's own
    await c.run('workspace.dimensionnode', { node: { id: 'North', dimensionId: 'shop', description: 'North' } });
    await c.run('workspace.dimensionnodes', { nodes: [{ id: 'South', dimensionId: 'SHOP', description: 'South' }] });
    await c.run('workspace.dimensionnode', { dimensionId: 'shop', nodeId: 'North', fields: { aliases: ['Old North'] } });
    await c.importRows('customers', [{ name: 'Acme' }]);
    await c.addAccount('5991', 'Shop rent', 'expense', 'Expense');
    rent = c.account('5991');
  });
  after(async () => { await app?.stop(); });

  test('the list keeps an id its values stand under, and a new one is in small letters', { timeout: 60_000 }, async () => {
    assert.deepEqual((await c.rows('dimensionNodes')).filter(n => /shop/i.test(String(n.dimensionId))).map(n => [n.dimensionId, n.id.split('_').at(-1), n.aliases ?? []]).sort(), [['Shop', 'North', ['Old North']], ['Shop', 'South', []]]);
    const saved = await c.run('workspace.dimensionaxes', { dimensions: [...await labels(), { id: 'Region', name: 'Region' }] });
    assert.deepEqual(saved.dimensions.slice(-2).map((d: Row) => d.id), ['Shop', 'region']);
    assert.deepEqual((await labels()).slice(-2).map(d => [d.id, d.name]), [['Shop', 'Shop'], ['region', 'Region']]);
    const twice = await c.refused('workspace.dimensionaxes', { dimensions: [...await labels(), { id: 'REGION', name: 'Again' }] });
    assert.equal(twice.status, 409);
  });

  test('a rule about the label holds for every spelling', { timeout: 60_000 }, async () => {
    const cash = c.account('1010');
    const between = await post([{ accountId: rent, amountCents: 1000, dimensions: { SHOP: 'North' } }, { accountId: cash, amountCents: -1000, dimensions: { shop: 'South' } }]);
    assert.ok(between.status >= 400 && /Shop/.test(JSON.stringify(between.body)), `each shop has to balance: ${JSON.stringify(between.body)}`);
    const without = await post([{ accountId: rent, amountCents: 1000, dimensions: { Shop: 'North' } }, { accountId: cash, amountCents: -1000 }]);
    assert.ok(without.status >= 400, 'a line without the label is refused');
  });

  test('what is owed, paid and shared stays with its shop, and every report says the same', { timeout: 120_000 }, async () => {
    const equity = '3000', receivable = c.codeOf('Receivables');
    await c.entry('2026-11-02', 'The owner puts money in', [['1010', 300_00, { SHOP: 'North' }], [equity, -300_00, { shop: 'North' }], ['1010', 200_00, { Shop: 'South' }], [equity, -200_00, { Shop: 'South' }]]);
    const sale = await c.invoice('I-1', 'Acme', '2026-11-05', END, [['4000', 60_00, { Shop: 'North' }], ['4000', 40_00, { shop: 'South' }]]);
    await asBefore((await entries()).find(t => t.metadata?.invoiceId === sale)!.id);
    assert.deepEqual(await held(receivable), [60_00, 40_00]);
    const customerId = await c.idOf('customers', 'Acme');
    await c.run('payment.receive', { customerId, amountCents: 50_00, paymentDate: '2026-11-20', paymentMethod: 'bank_transfer', cashAccountId: c.account('1010'), allocations: [{ documentId: sale, documentType: 'invoice', amountCents: 50_00 }] });
    assert.deepEqual(await held(receivable), [30_00, 20_00]);
    const half = (id: string) => ({ splitAllocations: [{ weight: 0.5, dimensions: { [id]: 'North' } }, { weight: 0.5, dimensions: { [id]: 'South' } }] });
    const shared = await post([{ accountId: rent, amountCents: 80_00, dimensions: { shop: 'North' }, ...half('Shop') }, { accountId: c.account('1010'), amountCents: -80_00, dimensions: { shop: 'North' }, ...half('SHOP') }]);
    assert.ok(shared.status < 300, JSON.stringify(shared.body));

    const old = await c.entry('2026-11-21', 'Rent typed twice', [['5991', 10_00, { shop: 'North' }], ['1010', -10_00, { shop: 'North' }]]);
    const oldId = String(old.transaction?.id ?? old.id ?? old.txId);
    await asBefore(oldId);
    await c.run('journal.reverse', { id: oldId, reversalDate: '2026-11-22' });

    for (const axis of ['Shop', 'shop']) {
      const { sheets, columns } = await c.booksAgree(START, END, axis, ['North', 'South'], { ownBalance: true });
      const of = (value: string) => columns.columns.find((column: Row) => column.value === value);
      assert.deepEqual(['North', 'South'].map(value => [of(value).income, of(value).netIncome]), [[60_00, 20_00], [40_00, 0]], axis);
      // cash North 300 + 30 - 40, South 200 + 20 - 40; owed 30 and 20
      assert.deepEqual([sheets.North.totalAssets, sheets.South.totalAssets, sheets.notLabelled.totalAssets], [320_00, 200_00, 0], axis);
    }
    // everything saved from now on is under the plain id
    const ids = (await entries()).filter(t => t.id !== oldId && t.metadata?.type !== 'invoice-accrual').flatMap(t => t.lines as Row[]).flatMap(l => [l, ...(l.splitAllocations ?? [])]).flatMap(l => Object.keys(l.dimensions ?? {}));
    assert.deepEqual([...new Set(ids)], ['shop']);
  });
});
