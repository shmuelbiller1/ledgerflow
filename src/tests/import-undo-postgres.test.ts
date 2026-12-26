/** Undoing an import takes away only what nothing uses yet: not an account or a product that a draft, a rule, a schedule or a setting names. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('undoing an import', { skip: !process.env.LF_TEST_DATABASE_URL }, () => {
  let app: Companies, c: Company;
  before(async () => {
    app = await startCompanies('import-undo');
    c = await app.company({ name: 'Quill & Moss', kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'UTC', labels: { location: { values: ['Lane'] } } });
    await c.importRows('customers', [{ name: 'Acme' }]); await c.importRows('vendors', [{ name: 'Claywork' }]);
  });
  after(async () => { await app.stop(); });
  let nth = 0;
  const keep = (table: string, data: Row) => app.db.collection(table).doc(`${c.id}_${table}${nth}`).set({ workspaceId: c.id, uid: app.owner, ...data });
  /** Two are brought in; the first is used, the second by nothing. */
  const bringIn = async (kind: 'accounts' | 'items') => {
    const names = [`Used ${nth += 1}`, `Spare ${nth}`];
    const { batchId } = await c.importRows(kind, names.map((name, i): Record<string, string> => (kind === 'items' ? { name } : { code: String(8000 + nth * 2 + i), name, type: 'expense' })));
    const table = kind === 'items' ? 'inventory' : 'chartAccounts';
    return { batchId, names, table, id: await c.idOf(table, names[0]) };
  };
  const undo = async ({ batchId, names, table }: { batchId: string; names: string[]; table: string }) => {
    const answer = await c.run('workspace.undoimport', { batchId });
    const there = new Set((await c.rows(table)).map(r => r.name));
    return { kept: answer.kept as string[], there: names.map(name => there.has(name)) };
  };

  const accounts: Record<string, (id: string) => Promise<unknown>> = {
    'an invoice still in draft': id => keep('invoices', { number: `D${nth}`, status: 'draft', customerName: 'Acme', currency: 'EUR', amountCents: 500, date: '2026-03-05', dueDate: '2026-04-05', items: [{ id: 'l1', description: 'Line', quantity: 1, rateCents: 500, amountCents: 500, accountId: id }] }),
    'an account inside it': id => c.run('chartaccount.create', { code: String(9000 + nth), name: `Inside ${nth}`, type: 'expense', category: 'Expense', parentId: id }),
    'a repeating bill': id => keep('recurring', { isActive: false, billTemplate: { vendorName: 'Claywork', splits: [{ accountId: id, amountCents: 500 }] } }),
    'a bank rule': id => keep('autoRules', { name: 'Paint shop', action: { accountId: id } }),
    'a product': id => keep('inventory', { name: `Easel ${nth}`, assetAccountId: id }),
    'a default setting': id => app.db.collection('workspaces').doc(c.id).update({ stockMovesAccountId: id }),
  };
  const items: Record<string, (id: string) => Promise<unknown>> = {
    'a purchase order': id => keep('purchaseOrders', { number: `PO${nth}`, status: 'draft', vendorName: 'Claywork', currency: 'EUR', items: [{ id: 'l1', itemId: id, description: 'Mug', quantity: 2, rateCents: 400, amountCents: 800 }] }),
    'a repeating invoice': id => keep('recurring', { isActive: false, invoiceTemplate: { customerName: 'Acme', items: [{ itemId: id, quantity: 1, rateCents: 900, amountCents: 900 }] } }),
    'a quote': id => keep('estimates', { number: `Q${nth}`, status: 'draft', customerName: 'Acme', currency: 'EUR', amountCents: 900, date: '2026-03-01', items: [{ id: 'l1', itemId: id, description: 'Mug', quantity: 1, rateCents: 900, amountCents: 900 }] }),
  };
  for (const [kind, ways] of [['accounts', accounts], ['items', items]] as const) for (const [what, use] of Object.entries(ways)) {
    test(`${kind}: one that ${what} names stays, the other goes`, async () => {
      const batch = await bringIn(kind);
      await use(batch.id);
      assert.deepEqual(await undo(batch), { kept: [batch.names[0]], there: [true, false] });
    });
  }
  test('what nothing uses goes, whole', async () => {
    for (const kind of ['accounts', 'items'] as const) assert.deepEqual(await undo(await bringIn(kind)), { kept: [], there: [false, false] });
  });
});
