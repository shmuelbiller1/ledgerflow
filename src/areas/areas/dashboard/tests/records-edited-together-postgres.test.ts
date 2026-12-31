/**
 * Two people on one record that is not a document (#1659, "Several people at once"), against the running server and a real
 * PostgreSQL: a purchase order, a customer, a supplier, an item, an order's milestones, a person, a credit note.
 * Each save sends what its screen showed (`opened`). Whoever is second gets told, and nothing of the first is lost; a change
 * of something else goes through, and so does the second change of one person.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { openedRecord, rememberSaved } from '../lib/openedRecord';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const DAY = '2026-03-02', DUE = '2026-04-01';
/** Versions less than 100 ms apart count as one (a database that rounds), so the first person's save is given that long. */
const aMoment = () => new Promise(resolve => setTimeout(resolve, 150));

describe('two people on one record', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies, c: Company;
  before(async () => {
    app = await startCompanies('records-together');
    c = await app.company({ name: 'Heron & Reed', currency: 'KWD', timezone: 'Asia/Kuwait', labels: {}, kinds: ['multi_brand_ecommerce'] });
  });
  after(() => app?.stop());

  const row = async (table: string, id: string) => (await c.rows(table)).find(r => r.id === id)!;
  const told = async (command: string, input: Row) => {
    const refused = await c.refused(command, input);
    assert.deepEqual([refused.status, refused.body.code], [409, 'CONFLICT']);
    assert.match(refused.body.message, /Somebody changed this after you opened it/);
  };
  const saveRecord = (collection: string, shown: Row, data: Row) => ({ collection, id: shown.id, data, ...openedRecord(collection, 'each-person-has-their-own', shown, data) });

  test('two deliveries on one purchase order: the first stays', async () => {
    const line = { id: 'l1', description: 'Lamps', quantity: 10, unitPriceCents: 1_500, totalCents: 15_000, receivedQuantity: 0 };
    const { id } = await c.run('record.save', { collection: 'purchaseOrders', create: true, data: { poNumber: 'PO-1', vendorId: 'v', vendorName: 'Saltmarsh', issueDate: DAY, status: 'approved', items: [line], receipts: [], totalAmountCents: 15_000, currency: 'KWD' } });
    const shown = await row('purchaseOrders', id);
    const delivery = (name: string, quantity: number) => ({ items: [{ ...shown.items[0], receivedQuantity: quantity }], receipts: [...shown.receipts, { id: name, receiptNumber: name, items: [{ poItemId: 'l1', quantityReceived: quantity, serialNumbers: [`${name}-1`] }] }], status: 'partially_received' });
    await aMoment();
    await c.run('record.save', saveRecord('purchaseOrders', shown, delivery('morning', 4)));
    await told('record.save', saveRecord('purchaseOrders', shown, delivery('noon', 5)));
    const now = await row('purchaseOrders', id);
    assert.deepEqual(now.receipts.map((r: Row) => r.id), ['morning']);
    // opened again, the second delivery comes on top: 4 and 5 are 9
    await c.run('record.save', saveRecord('purchaseOrders', now, { items: [{ ...now.items[0], receivedQuantity: 9 }], receipts: [...now.receipts, { id: 'noon', items: [] }] }));
    assert.deepEqual((await row('purchaseOrders', id)).receipts.map((r: Row) => r.id), ['morning', 'noon']);
  });

  test('a field inside a field: two places of one item', async () => {
    const { id } = await c.run('inventoryitem.save', { name: 'Shade', unitPriceCents: 900, unitCostCents: 400, reorderPoint: 0 });
    const shown = await row('inventory', id);
    await aMoment();
    await c.run('record.save', saveRecord('inventory', shown, { 'binLocations.north': 'A1' }));
    await c.run('record.save', saveRecord('inventory', shown, { 'binLocations.south': 'B2' }));
    await told('record.save', saveRecord('inventory', shown, { 'binLocations.north': 'C3' }));
    const { opened } = openedRecord('inventory', 'x', shown, { 'binLocations.north': null });
    await told('record.save', { collection: 'inventory', id, data: {}, unset: ['binLocations.north'], opened });
    assert.deepEqual((await row('inventory', id)).binLocations, { north: 'A1', south: 'B2' });
  });

  // a supplier's bank account is where the payments go
  const account = (accountNumber: string) => ({ accountName: 'Fernhollow', accountNumber });
  for (const [kind, table, field, first, second] of [['customer', 'customers', 'address', '1 Old Road', '2 New Road'], ['vendor', 'vendors', 'bankDetails', account('111'), account('222')]] as const) test(`a ${kind}: the colleague's ${field} and note are not put back`, async () => {
    await c.run(`${kind}.create`, { [kind]: { name: `Fernhollow ${kind}`, email: 'old@example.test', [field]: first, metadata: { vatNumber: 'A1' } } });
    const id = await c.idOf(table, `Fernhollow ${kind}`), shown = await row(table, id);
    const save = (data: Row, from = shown) => ({ id, data, ...openedRecord(table, 'each-person-has-their-own', from, data) });
    await aMoment();
    await c.run(`${kind}.update`, save({ [field]: second, metadata: { vatNumber: 'B2' } }));
    // the whole form, opened before that
    await told(`${kind}.update`, save({ email: 'new@example.test', [field]: shown[field] }));
    await told(`${kind}.update`, save({ metadata: { vatNumber: 'A1', documentTerms: '30 days' } }));
    // what the colleague did not touch goes through, a part of the metadata too; so does the same value from both
    await c.run(`${kind}.update`, save({ email: 'new@example.test', metadata: { documentTerms: '30 days', vatNumber: 'B2' } }));
    const now = await row(table, id);
    assert.deepEqual([now.email, now[field], now.metadata.vatNumber, now.metadata.documentTerms], ['new@example.test', second, 'B2', '30 days']);
    // an app that does not say what it read is not checked, as before
    await c.run(`${kind}.update`, { id, data: { email: 'app@example.test' } });
  });

  test('an item card: a price changed meanwhile stays', async () => {
    const { id } = await c.run('inventoryitem.save', { name: 'Vase', unitPriceCents: 9_000, unitCostCents: 4_000, reorderPoint: 0, documentDefaults: { note: 'Fragile' } });
    const shown = await row('inventory', id);
    const form = (data: Row) => ({ id, ...data, opened: { ...shown } });
    await aMoment();
    await c.run('inventoryitem.save', form({ name: 'Vase', unitPriceCents: 9_500 }));
    await told('inventoryitem.save', form({ name: 'Tall vase', unitPriceCents: 9_000 }));
    await c.run('inventoryitem.save', form({ name: 'Tall vase', documentDefaults: { note: 'This side up' } }));
    await told('inventoryitem.save', form({ documentDefaults: null }));
    const now = await row('inventory', id);
    assert.deepEqual([now.name, now.unitPriceCents, now.metadata.documentDefaults.note, now.opened], ['Tall vase', 9_500, 'This side up', undefined]);
  });

  test('milestones of an order: two people invoice two of them, and both stay invoiced', async () => {
    const milestones = [{ id: 'start', label: 'Start', percent: 30 }, { id: 'half', label: 'Half', percent: 30 }, { id: 'end', label: 'End', percent: 40 }];
    const { id } = await c.run('estimate.save', { number: 'Q-1', customerId: 'x', customerName: 'Fernhollow', date: DAY, expiryDate: DUE, amountCents: 100_000, currency: 'KWD', milestones });
    const shown = await row('estimates', id);
    await aMoment();
    await c.run('estimate.save', { id, invoicedMilestoneId: 'start' });
    await c.run('estimate.save', { id, invoicedMilestoneId: 'half' });
    const marked = await row('estimates', id);
    assert.deepEqual(marked.milestones.map((m: Row) => Boolean(m.invoicedAt)), [true, true, false]);
    assert.deepEqual([marked.invoicedMilestoneId, marked.opened], [undefined, undefined]);
    // the schedule changed on a screen from before would open both again
    await told('estimate.save', { id, milestones: [...milestones.slice(0, 2), { id: 'end', label: 'Handover', percent: 40 }], opened: { milestones: shown.milestones, updatedAt: shown.updatedAt } });
    await c.run('estimate.save', { id, invoicedMilestoneId: 'start' });
    assert.equal((await row('estimates', id)).milestones[0].invoicedAt, marked.milestones[0].invoicedAt, 'marked twice, it keeps its first day');
  });

  test('a person\'s deductions, and a credit note\'s reason', async () => {
    const deduction = (id: string) => ({ id, name: id, kind: 'pre_tax', amountCents: 5_000 });
    await c.run('employee.create', { id: `${c.id}_ruth`, name: 'Ruth Alder', salaryCents: 1_200_000, payFrequency: 'monthly', filingStatus: 'Single', workerType: 'employee' });
    const ruth = await row('employees', `${c.id}_ruth`);
    await aMoment();
    await c.run('employee.update', { id: ruth.id, deductions: [deduction('pension')], opened: { deductions: null, updatedAt: ruth.updatedAt } });
    await told('employee.update', { id: ruth.id, deductions: [deduction('union')], opened: { deductions: null, updatedAt: ruth.updatedAt } });
    const now = await row('employees', ruth.id);
    assert.deepEqual([now.deductions.map((d: Row) => d.id), now.opened], [['pension'], undefined]);

    await c.importRows('customers', [{ name: 'Alder & Co' }]);
    const credit = `${c.id}_credit`;
    await c.run('creditnote.create', { creditNote: { id: credit, number: 'CN-1', date: DAY, customerId: await c.idOf('customers', 'Alder & Co'), customerName: 'Alder & Co', amountCents: 5_000, reason: 'Damaged', status: 'open' } });
    const shown = await row('creditNotes', credit);
    await aMoment();
    const save = (reason: string) => ({ id: credit, data: { reason }, opened: { reason: shown.reason, updatedAt: shown.updatedAt } });
    await c.run('creditnote.update', save('Returned'));
    const late = await c.refused('creditnote.update', save('Late'));
    assert.equal(late.status, 409);
    assert.equal((await row('creditNotes', credit)).reason, 'Returned');
  });

  test('one person\'s second quick change, before the list came back, is no conflict', async () => {
    const { id } = await c.run('inventoryitem.save', { name: 'Clock', unitPriceCents: 7_000, unitCostCents: 3_000, reorderPoint: 0 });
    const shown = await row('inventory', id); // the list on the screen stays this one
    await aMoment();
    const change = async (data: Row) => {
      const { opened } = openedRecord('inventory', id, shown, data);
      const said = await c.run('record.save', { collection: 'inventory', id, data, opened });
      rememberSaved('inventory', id, shown, data);
      return said;
    };
    await change({ category: 'Wall', tags: ['a'] });
    await change({ category: 'Table' });
    await change({ tags: ['a', 'b'] });
    const now = await row('inventory', id);
    assert.deepEqual([now.category, now.tags], ['Table', ['a', 'b']]);
    // once a colleague changes it, the same tab is told
    await c.run('record.save', { collection: 'inventory', id, data: { category: 'Mantel' } });
    const { opened } = openedRecord('inventory', id, shown, { category: 'Desk' });
    await told('record.save', { collection: 'inventory', id, data: { category: 'Desk' }, opened });
  });
});
