/**
 * Hours that are billed belong to the invoice that bills them, and to their customer, whatever happens after.
 * Fernlight Studio (fictional), euro books. Two pieces of work for Marrow Bakery at 90.00 an hour: 2:00 = 180.00 and
 * 1:20 = 120.00, on one invoice of 300.00.
 *   - the invoice is voided, deleted, or loses a line: the hours can be billed again, and only those
 *   - the voided invoice comes back: it takes its hours again, unless another invoice has billed them since
 *   - the customer was entered twice and the two are merged: the hours, their rate, the price list, the sales rep, the
 *     return, the consignment place and the comments are all the kept customer's; nothing names the other one any more
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { invoiceLinesFromTime, type TimeEntry, type TimeRates } from '../areas/work/domain/timeEntries';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

describe('hours and what they belong to', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let bakery = '';
  before(async () => {
    app = await startCompanies('hours-follow');
    c = await app.company({ name: 'Fernlight Studio', kinds: ['software_agency'], currency: 'EUR', timezone: 'Europe/Paris', labels: { project: { values: ['Shopfront'] } } });
    await c.importRows('customers', [{ name: 'Marrow Bakery' }, { name: 'Marrow Bakery Ltd' }]);
    await c.importRows('vendors', [{ name: 'Flintlock Paper' }, { name: 'Flintlock Paper Co' }]);
    bakery = await c.idOf('customers', 'Marrow Bakery');
    await c.run('workspace.settings', { defaultAccountMappings: { revenue: c.account('4000') } });
    await c.run('time.rates', { rates: { customers: { [bakery]: 90_00 } } });
  });
  after(async () => { await app?.stop(); });

  const hours = async () => (await c.rows('documents')).filter(d => d.kind === 'timeEntry') as unknown as TimeEntry[];
  const standing = async () => Object.fromEntries((await hours()).map(e => [e.description, e.status === 'invoiced' ? String(e.invoiceId).split('_').pop() : e.status]));
  const rates = async () => ((await c.rows('documents')).find(d => d.kind === 'timeRates') as unknown as { rates: TimeRates }).rates;
  const log = async (description: string, minutes: number) => {
    const { id } = await c.run('time.log', { entry: { date: '2026-05-04', minutes, description, billable: true, customerId: bakery } });
    for (const to of ['submitted', 'approved']) await c.run('time.move', { entryIds: [id], to });
  };
  /** What the Time screen does: the lines of the approved hours on a draft, the hours marked, then sent. */
  const bill = async (number: string, wanted?: string[]) => {
    const items = invoiceLinesFromTime((await hours()).filter(e => !wanted || wanted.includes(e.description)), await rates());
    const docId = `${c.id}_${number}`;
    const data: Row = { number, customerId: bakery, customerName: 'Marrow Bakery', date: '2026-05-31', dueDate: '2026-06-30', status: 'draft', currency: 'EUR', amountCents: items.reduce((sum, i) => sum + i.amountCents, 0), items };
    await c.run('document.post', { action: 'create', collection: 'invoices', docId, data });
    await c.run('time.invoice', { entryIds: items.map(i => i.metadata.timeEntryId), invoiceId: docId });
    await change(number, { ...data, status: 'sent' });
    return { ...data, status: 'sent' } as Row;
  };
  const change = (number: string, data: Row) => c.run('document.post', { action: 'update', collection: 'invoices', docId: `${c.id}_${number}`, data });

  test('a voided invoice gives its hours back, and takes them again when it is made live', async () => {
    await log('Shop sign', 120);
    await log('Menu cards', 80);
    const first = await bill('H-1');
    assert.equal(first.amountCents, 300_00);
    assert.deepEqual(await standing(), { 'Shop sign': 'H-1', 'Menu cards': 'H-1' });

    await change('H-1', { ...first, status: 'void' });
    assert.deepEqual(await standing(), { 'Shop sign': 'approved', 'Menu cards': 'approved' });
    await change('H-1', first);
    assert.deepEqual(await standing(), { 'Shop sign': 'H-1', 'Menu cards': 'H-1' });

    await change('H-1', { ...first, status: 'void' });
    await bill('H-2', ['Menu cards']);
    assert.deepEqual(await standing(), { 'Shop sign': 'approved', 'Menu cards': 'H-2' });
    const back = await c.refused('document.post', { action: 'update', collection: 'invoices', docId: `${c.id}_H-1`, data: first });
    assert.equal(back.status, 409, `the menu cards are not billed twice: ${JSON.stringify(back.body)}`);
    assert.deepEqual(await standing(), { 'Shop sign': 'approved', 'Menu cards': 'H-2' });
  });

  test('hours billed and voided twice are on one live invoice only; a line put back takes its hours, one taken off does not', async () => {
    const back = (number: string, data: Row) => c.refused('document.post', { action: 'update', collection: 'invoices', docId: `${c.id}_${number}`, data });
    await log('Price board', 120);
    await log('Door sign', 60);
    const five = await bill('H-5', ['Price board', 'Door sign']);
    await change('H-5', { ...five, status: 'void' });
    const six = await bill('H-6', ['Price board']);
    await change('H-6', { ...six, status: 'void' });
    // the one voided first comes back: its hours are its own again, and the other cannot come back beside it
    await change('H-5', five);
    const now = await standing();
    assert.deepEqual([now['Price board'], now['Door sign']], ['H-5', 'H-5']);
    assert.equal((await back('H-6', six)).status, 409);

    // voided, one line taken off, live again: only the hours of the line that is left
    const [sign] = five.items.filter((i: Row) => i.amountCents === 90_00);
    const less = { ...five, items: [sign], amountCents: 90_00 };
    await change('H-5', { ...five, status: 'void' });
    await change('H-5', { ...less, status: 'void' });
    await change('H-5', less);
    let left = await standing();
    assert.deepEqual([left['Price board'], left['Door sign']], ['approved', 'H-5']);
    // the line put back on the live invoice takes its hours again
    await change('H-5', five);
    left = await standing();
    assert.deepEqual([left['Price board'], left['Door sign']], ['H-5', 'H-5']);

    // hours deleted while the invoice was void: it does not come back with them
    await change('H-5', { ...five, status: 'void' });
    await app.db.collection('documents').doc(sign.metadata.timeEntryId).delete();
    const { status, body } = await back('H-5', five);
    assert.deepEqual([status, /was deleted since it was voided/.test(JSON.stringify(body))], [409, true]);
    await app.db.collection('documents').doc((await hours()).find(e => e.description === 'Price board')!.id).delete();
  });

  test('a line taken off gives back its hours alone; a deleted invoice gives back the rest', async () => {
    const third = await bill('H-3');
    await log('Window poster', 40);
    const both = await bill('H-4', ['Window poster']);
    assert.deepEqual([third.amountCents, both.amountCents], [180_00, 60_00]);

    const items = [...third.items, { id: 'own', description: 'Printing', quantity: 1, rateCents: 25_00, amountCents: 25_00 }];
    await change('H-3', { ...third, items, amountCents: 205_00 });
    assert.equal((await standing())['Shop sign'], 'H-3', 'a line of its own changes nothing');
    await change('H-3', { ...third, items: items.slice(1), amountCents: 25_00 });
    assert.deepEqual(await standing(), { 'Shop sign': 'approved', 'Menu cards': 'H-2', 'Window poster': 'H-4' });

    await c.run('document.post', { action: 'delete', collection: 'invoices', docId: `${c.id}_H-4`, data: {} });
    assert.deepEqual(await standing(), { 'Shop sign': 'approved', 'Menu cards': 'H-2', 'Window poster': 'approved' });
  });

  test('a customer with hours is not deleted, and an undone import keeps it', async () => {
    const { batchId } = await c.importRows('customers', [{ name: 'Tidewell Cafe' }, { name: 'Saltmarsh Books' }]);
    const cafe = await c.idOf('customers', 'Tidewell Cafe');
    await c.run('time.log', { entry: { date: '2026-05-05', minutes: 30, description: 'First talk', billable: true, customerId: cafe } });
    const { deleteContact } = await import('../server/services/contactMergeService');
    await assert.rejects(deleteContact(app.db, { workspaceId: c.id, uid: app.owner, side: 'customer', id: cafe }), /is used by 1 time entry: archive it instead/);
    await c.run('workspace.undoimport', { batchId });
    assert.deepEqual((await c.rows('customers')).map(r => r.name).sort(), ['Marrow Bakery', 'Marrow Bakery Ltd', 'Tidewell Cafe']);
  });

  /** Every row of these books that still names the id, but for the history of what was done. */
  const naming = async (id: string) => {
    const history = new Set(['auditLogs', 'idempotencyKeys', 'outboxEvents', 'webhookDeliveries', 'notifications', 'backgroundJobs', 'jobRuns']);
    const { rows: tables } = await app.db.pool.query(`select table_name as name from information_schema.columns where table_schema = 'public' and column_name = 'data' order by 1`);
    const found: string[] = [];
    for (const { name } of tables as Array<{ name: string }>) {
      if (history.has(name)) continue;
      const { rows } = await app.db.pool.query(`select id from public."${name}" where data::text like $1`, [`%${id}%`]);
      // the note of the merge itself says what was merged
      for (const row of rows as Array<{ id: string }>) found.push(`${name}/${row.id}`);
    }
    return found;
  };

  test('two copies of a customer merged: everything is the kept one\'s, and its own details stand', async () => {
    const [keep, other] = [await c.idOf('customers', 'Marrow Bakery Ltd'), bakery];
    const set = (table: string, id: string, data: Row) => app.db.collection(table).doc(`${c.id}_${id}`).set({ workspaceId: c.id, ...data });
    const goodsBack = (id: string, customerId: string) => ({ [id]: { id, customerId, number: id, status: 'requested' } });
    await app.db.collection('customers').doc(keep).update({ metadata: { creditLimitCents: 5_000_00, returnAuthorizations: goodsBack('rma_kept', keep) } });
    await app.db.collection('customers').doc(other).update({ metadata: { creditLimitCents: 100_00, paymentTerms: 'net_15', returnAuthorizations: goodsBack('rma_other', other) } });
    await app.db.collection('workspaces').doc(c.id).update({
      priceLists: [{ id: 'pl_wholesale', name: 'Wholesale', discountPercent: 10, customerIds: [other] }],
      salesReps: [{ id: 'rep1', name: 'Ines', commissionPercent: 5, customerIds: [other] }, { id: 'rep2', name: 'Olav', commissionPercent: 4, customerIds: [keep] }],
    });
    await set('dimensionNodes', 'shelf', { id: 'shelf', dimensionId: 'location', description: 'Shelf at the bakery', consignment: { kind: 'at-customer', customerId: other } });
    await set('autoRules', 'rule', { name: 'Bakery', condition: {}, action: { contactId: other } });
    await set('documents', 'comment', { kind: 'comment', entityType: 'customer', entityId: other, body: 'Pays on Fridays' });
    await set('stockMoves', 'move', { itemId: 'cards', date: '2026-05-06', kind: 'sale', quantity: -2, unitCostCents: 0, customerId: other });

    await c.run('contact.merge', { side: 'customer', keepId: keep, mergeId: other });
    assert.deepEqual((await naming(other)).filter(row => row !== `customers/${keep}`), []);
    assert.deepEqual([...new Set((await hours()).filter(e => e.description !== 'First talk').map(e => e.customerId))], [keep]);
    assert.deepEqual((await rates()).customers, { [keep]: 90_00 });
    const books = (await app.db.collection('workspaces').doc(c.id).get()).data() as Row;
    assert.deepEqual([books.priceLists[0].customerIds, books.salesReps.map((r: Row) => r.customerIds)], [[keep], [[], [keep]]], 'on the list of the other, with its own sales rep');
    const kept = (await c.rows('customers')).find(r => r.id === keep) as Row;
    assert.deepEqual([kept.metadata.creditLimitCents, kept.metadata.paymentTerms, Object.keys(kept.metadata.returnAuthorizations).sort(), kept.metadata.returnAuthorizations.rma_other.customerId], [5_000_00, 'net_15', ['rma_kept', 'rma_other'], keep]);
  });

  test('two copies of a vendor merged: consignment, stock, projects and its upload link too', async () => {
    const [keep, other] = [await c.idOf('vendors', 'Flintlock Paper'), await c.idOf('vendors', 'Flintlock Paper Co')];
    const set = (table: string, id: string, data: Row) => app.db.collection(table).doc(`${c.id}_${id}`).set({ workspaceId: c.id, ...data });
    await set('dimensionNodes', 'rack', { id: 'rack', dimensionId: 'location', description: 'Flintlock rack', consignment: { kind: 'from-supplier', vendorId: other } });
    await set('stockMoves', 'in', { itemId: 'paper', date: '2026-05-06', kind: 'purchase', quantity: 5, unitCostCents: 0, vendorId: other, ownedBy: { vendorId: other } });
    await set('projects', 'job', { name: 'Shopfront', status: 'active', subcontractCosts: [{ id: 's1', vendorId: other, description: 'Printing', amountCents: 40_00 }, { id: 's2', vendorId: 'someone', description: 'Fitting', amountCents: 10_00 }] });
    await c.run('vendor.portallinkcreate', { vendorId: other, days: 30 });
    await c.run('contact.merge', { side: 'vendor', keepId: keep, mergeId: other });
    assert.deepEqual((await naming(other)).filter(row => row !== `vendors/${keep}`), []);
    const job = (await c.rows('projects')).find(p => p.name === 'Shopfront') as Row;
    assert.deepEqual(job.subcontractCosts.map((s: Row) => s.vendorId), [keep, 'someone']);
  });
});
