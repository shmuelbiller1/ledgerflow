/**
 * #1319 ANY-4, company 5: Quartz Lane Studio (fictional), an agency of four people, books in Australian dollars, November
 * 2026. Two clients, three projects: hours billed from the time log, a retainer paid in advance, a deposit on a fixed price.
 *
 * Worked out by hand, in dollars. A person's rate an hour, unless the project has its own (Booking app, 160.00):
 *   owner 180.00, designer 120.00, developer 150.00, junior 90.00
 *   Website, for Palmfern:    owner 5:00 = 900.00, designer 7:30 = 900.00 and 5:00 = 600.00            2,400.00
 *   Booking app, for Nimbus:  developer 8:00 = 1,280.00 and 0:50 = 133.33, junior 6:00 = 960.00        2,373.33
 *   not billed: junior 2:00 of training (not billable) and 1:00 on the Website, never submitted
 *   Brand refresh, for Palmfern: a fixed price                                                          800.00
 * Income 5,573.33. Contractor 1,100.00 (Website 400.00, Booking app 700.00), software 240.00, rent 900.00: profit 3,333.33.
 *
 * Cash: 5,000.00 from the owner + retainer 3,000.00 + deposit 500.00 + Nimbus 2,373.33 - contractor 1,100.00 = 9,773.33.
 * Palmfern still owes 300.00 on the brand (800.00 - 500.00). The agency still holds 600.00 of the retainer (3,000.00 -
 * 2,400.00) and owes 1,140.00 for software and rent. 10,073.33 = 600.00 + 1,140.00 + 5,000.00 + 3,333.33.
 *
 *   project        profit       cash   owed by clients   advances held
 *   Website      2,000.00    -400.00                         -2,400.00  (used from the retainer, which came in for no project)
 *   Booking app  1,673.33   1,673.33
 *   Brand          800.00                      300.00          -500.00
 *   no project  -1,140.00   8,500.00                          3,500.00
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { timeByPersonProject } from '../areas/work/domain/timeByPersonProject';
import { invoiceLinesFromTime, projectLabelOf, type TimeEntry, type TimeRates } from '../areas/work/domain/timeEntries';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const PROJECTS = ['Website', 'Booking app', 'Brand refresh'];

describe('an agency of four people', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  let c: Company;
  let palmfern = '';
  let nimbus = '';
  const project: Record<string, string> = {};
  const person: Record<string, { uid: string; token: string }> = {};
  before(async () => { app = await startCompanies('any4-agency'); });
  after(async () => { await app?.stop(); });
  const timeLog = async () => (await c.rows('documents')).filter(d => d.kind === 'timeEntry') as unknown as TimeEntry[];

  test('setup and import: Australian dollars, three projects, clients from a spreadsheet, four people', { timeout: 60_000 }, async () => {
    c = await app.company({ name: 'Quartz Lane Studio', kinds: ['software_agency'], currency: 'AUD', timezone: 'Australia/Sydney', labels: { project: { values: PROJECTS } } });
    await c.importRows('customers', [{ name: 'Palmfern Foods' }, { name: 'Nimbus Ferries' }]);
    await c.importRows('vendors', [{ name: 'Mossgate Freelance' }, { name: 'Upper Lane Lettings' }]);
    [palmfern, nimbus] = [await c.idOf('customers', 'Palmfern Foods'), await c.idOf('customers', 'Nimbus Ferries')];
    for (const name of PROJECTS) await c.run('project.create', { name });
    for (const name of PROJECTS) project[name] = await c.idOf('projects', name);
    // billed hours name no account, so the books say which one takes them
    await c.run('workspace.settings', { defaultAccountMappings: { revenue: c.account('4000') } });
    person.owner = { uid: app.owner, token: app.token };
    // the free plan is for one person; the agency pays for a plan with five, which billing records on the books
    const free = await c.refused('workspace.addmember', { email: 'nobody@example.test' });
    assert.equal(free.status, 402, JSON.stringify(free.body));
    await app.db.collection('workspaces').doc(c.id).update({ plan: 'growth' });
    for (const name of ['designer', 'developer', 'junior']) person[name] = await c.colleague(name);
    await c.run('time.rates', { rates: { people: { [person.owner.uid]: 180_00, [person.designer.uid]: 120_00, [person.developer.uid]: 150_00, [person.junior.uid]: 90_00 }, projects: { [project['Booking app']]: 160_00 } } });
  });

  test('each person logs and submits their own time, and only the owner approves it', { timeout: 60_000 }, async () => {
    const log = (who: string, date: string, minutes: number, on: string | undefined, customerId: string | undefined, description: string) =>
      c.run('time.log', { entry: { date, minutes, description, billable: !!customerId, ...(customerId ? { customerId } : {}), ...(on ? { projectId: project[on] } : {}) } }, person[who].token);
    const submitted: Record<string, string[]> = { owner: [], designer: [], developer: [], junior: [] };
    submitted.owner.push((await log('owner', '2026-11-04', 300, 'Website', palmfern, 'Site plan')).id);
    submitted.designer.push((await log('designer', '2026-11-05', 450, 'Website', palmfern, 'Page designs')).id, (await log('designer', '2026-11-06', 300, 'Website', palmfern, 'More designs')).id);
    submitted.developer.push((await log('developer', '2026-11-09', 480, 'Booking app', nimbus, 'Timetable')).id, (await log('developer', '2026-11-10', 50, 'Booking app', nimbus, 'Seat map fix')).id);
    submitted.junior.push((await log('junior', '2026-11-11', 360, 'Booking app', nimbus, 'Testing')).id, (await log('junior', '2026-11-12', 120, undefined, undefined, 'Training')).id);
    await log('junior', '2026-11-13', 60, 'Website', palmfern, 'Not finished');

    const others = await c.refused('time.log', { entry: { date: '2026-11-04', minutes: 60, description: 'For someone else', billable: false, person: person.owner.uid } }, person.junior.token);
    assert.equal(others.status, 403, 'nobody logs time for the owner');
    for (const [who, entryIds] of Object.entries(submitted)) await c.run('time.move', { entryIds, to: 'submitted' }, person[who].token);
    const own = await c.refused('time.move', { entryIds: submitted.junior, to: 'approved' }, person.junior.token);
    assert.equal(own.status, 409, `nobody approves their own time: ${JSON.stringify(own.body)}`);
    assert.deepEqual((await timeLog()).filter(e => e.status === 'approved'), []);
    await c.run('time.move', { entryIds: Object.values(submitted).flat(), to: 'approved' });

    const { people, rows } = timeByPersonProject({ entries: await timeLog(), projects: PROJECTS.map(name => ({ id: project[name], name })), month: '2026-11' });
    assert.deepEqual(Object.fromEntries(people.map(p => [Object.keys(person).find(k => person[k].uid === p.person), [p.minutes, p.billableMinutes]])), { owner: [300, 300], designer: [750, 750], developer: [530, 530], junior: [540, 420] });
    assert.equal(rows.filter(r => r.projectName === 'Website').reduce((sum, r) => sum + r.minutes, 0), 1110);
  });

  test('November: hours billed, the retainer used, a deposit on a fixed price, bills and the bank matched', { timeout: 120_000 }, async () => {
    await c.entry('2026-11-02', 'Owner puts money in', [['1010', 5_000_00], ['3000', -5_000_00]]);
    const retainer = await c.run('payment.receive', { amountCents: 3_000_00, paymentDate: '2026-11-03', cashAccountId: c.account('1010'), customerId: palmfern, entityName: 'Palmfern Foods', allocations: [] });
    await c.entry('2026-11-03', 'Deposit for the brand refresh', [['1010', 500_00], ['2200', -500_00]]);

    // "Make a draft invoice" on the Time screen: the same lines, saved as a draft, the hours marked; then it is sent
    const { rates } = (await c.rows('documents')).find(d => d.kind === 'timeRates') as unknown as { rates: TimeRates };
    const labels = projectLabelOf(await c.rows('projects') as unknown as Array<{ id: string; name: string }>, [{ id: 'client' }, { id: 'project' }], (await app.db.collection('dimensionNodes').where('workspaceId', '==', c.id).get()).docs.map(d => d.data()) as never);
    const billHours = async (number: string, customerId: string, customerName: string, amountCents: number) => {
      const hours = (await timeLog()).filter(e => e.customerId === customerId);
      const items = invoiceLinesFromTime(hours, rates, labels);
      const docId = `${c.id}_${number}`;
      const data = { number, customerId, customerName, date: '2026-11-20', dueDate: '2026-12-20', status: 'draft', currency: 'AUD', amountCents, items, metadata: { fromTime: true } };
      await c.run('document.post', { action: 'create', collection: 'invoices', docId, data });
      await c.run('time.invoice', { entryIds: items.map(i => i.metadata.timeEntryId), invoiceId: docId });
      await c.run('document.post', { action: 'update', collection: 'invoices', docId, data: { ...data, status: 'sent' } });
      return docId;
    };
    const website = await billHours('T-1', palmfern, 'Palmfern Foods', 2_400_00);
    const booking = await billHours('T-2', nimbus, 'Nimbus Ferries', 2_373_33);
    assert.deepEqual((await timeLog()).filter(e => e.status !== 'invoiced').map(e => e.description).sort(), ['Not finished', 'Training'], 'the rest is billed, once');
    await c.run('payment.apply', { paymentId: retainer.id ?? retainer.paymentId, allocations: [{ documentId: website, documentType: 'invoice', amountCents: 2_400_00 }], date: '2026-11-20' });
    await c.invoice('F-1', 'Palmfern Foods', '2026-11-23', '2026-12-23', [['4000', 800_00, { project: 'Brand refresh' }]], { depositCents: 500_00 });

    const contractor = await c.bill('B-1', 'Mossgate Freelance', '2026-11-16', '2026-11-30', [['5000', 400_00, { project: 'Website' }], ['5000', 700_00, { project: 'Booking app' }]]);
    await c.bill('B-2', 'Upper Lane Lettings', '2026-11-24', '2026-12-24', [['5100', 240_00], ['5300', 900_00]]);
    await c.importStatement(['Date,Description,Amount', '2026-11-25,MOSSGATE FREELANCE,-1100.00', '2026-11-27,NIMBUS FERRIES,2373.33'].join('\n'));
    await c.payFromLine('MOSSGATE', [[contractor, 1_100_00]]);
    await c.payFromLine('NIMBUS', [[booking, 2_373_33]]);
  });

  const figuresHold = async () => {
    const { tb, balances, profit, columns, sheets } = await c.booksAgree('2026-11-01', '2026-11-30', 'project', PROJECTS, { ownBalance: true });
    const payable = c.codeOf('Payables');
    assert.deepEqual(tb, { 1010: 9_773_33, 1200: 300_00, [payable]: -1_140_00, 2200: -600_00, 3000: -5_000_00, 4000: -5_573_33, 5000: 1_100_00, 5100: 240_00, 5300: 900_00 });
    assert.equal(profit.netIncome, 3_333_33);
    assert.deepEqual([balances.totalAssets, balances.totalLiabilities, balances.totalEquity], [10_073_33, 1_740_00, 5_000_00]);
    assert.deepEqual(Object.fromEntries(columns.columns.map((x: Row) => [x.value, x.netIncome])), { Website: 2_000_00, 'Booking app': 1_673_33, 'Brand refresh': 800_00, Unassigned: -1_140_00 });
    const [cash, owed, held] = ['1010', '1200', '2200'].map(code => c.account(code));
    assert.deepEqual([...PROJECTS, 'notLabelled'].map(p => [sheets[p].assets[cash] || 0, sheets[p].assets[owed] || 0, sheets[p].liabilities[held] || 0]), [[-400_00, 0, -2_400_00], [1_673_33, 0, 0], [0, 300_00, -500_00], [8_500_00, 0, 3_500_00]]);
    assert.deepEqual([(await c.report('aging', { type: 'ar' })).total, (await c.report('aging', { type: 'ap' })).total], [300_00, 1_140_00]);
  };

  test('the reports show the figures worked out by hand, for the agency and each project', { timeout: 60_000 }, async () => {
    await figuresHold();
    // billed hours name no income account: Data Health says, at its lowest level, that both invoices used the chosen default
    assert.deepEqual((await c.healthProblems('2026-12-01')).map(h => h.counts), [{ high: 0, medium: 0, low: 2 }]);
  });

  test('November is reconciled and closed; the closed month refuses an entry and the figures are the same', { timeout: 60_000 }, async () => {
    await c.reconcile('1010', '2026-11-30', 9_773_33);
    await c.closeMonth('2026-11');
    await c.refusedAsClosed('2026-11-30', [['5300', 1_00], ['1010', -1_00]]);
    await figuresHold();
  });
});
