/** Older books keep their label values as a list on the workspace, read only while the table has none: a rename through the API must not hide them. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { LABEL_CHOICES } from '../lib/businessPresets';
import { partMatches, resolveLabelExpression } from '../lib/labelExpression';
import { profitByLabel } from '../server/reports/byLabel';
import { loadLabelCatalog, loadLabelValues } from '../server/reports/labelledReports';
import { startCompanies, type Companies, type Row } from './helpers/companyJourney';

describe('a job renamed in books that keep their label values on the workspace', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies;
  beforeEach(async () => { app = await startCompanies('job-names'); });
  afterEach(async () => { await app?.stop(); });

  test('every value moves to the table with it, and the job keeps its entries', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Hazel & Rafter', kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'UTC', labels: {}, extraLabels: LABEL_CHOICES.filter(d => d.id === 'project') });
    const job = (await c.run('project.create', { name: 'Kitchen' }) as Row).project;
    for (const row of (await app.db.collection('dimensionNodes').where('workspaceId', '==', c.id).get()).docs) await row.ref.delete();
    const listed = [{ id: 'K', dimensionId: 'project', description: 'Refit', aliases: ['Kitchen'], status: 'active' }, { id: 'N', dimensionId: 'location', description: 'North yard', status: 'active' }];
    const workspace = app.db.collection('workspaces').doc(c.id);
    await workspace.update({ dimensionNodes: listed });
    const table = async () => (await c.rows('dimensionNodes')).map(n => [n.dimensionId, n.id.split('_').at(-1), n.description, n.aliases ?? []]).sort((a, b) => String(a[1]).localeCompare(String(b[1])));

    await c.run('project.create', { name: 'Garden' });
    assert.deepEqual([await table(), ((await workspace.get()).data() as Row).dimensionNodes.length], [[], 2], 'a new job writes no value, so the list stays as it is');
    for (const [project, cents] of [['Refit', 700], ['Kitchen', 200], [job.id, 100]] as const) await c.run('journal.create', { transaction: { workspaceId: c.id, date: '2026-03-01', description: 'Van hire', currency: 'EUR', status: 'completed', type: 'actual',
      lines: [{ accountId: c.account('5000'), amountCents: cents, dimensions: { project } }, { accountId: c.account('1010'), amountCents: -cents }] } });

    await c.run('record.fields', { collection: 'projects', id: job.id, fields: { name: 'Pantry' } });
    assert.deepEqual(await table(), [['project', 'K', 'Pantry', ['Kitchen', 'Refit']], ['location', 'N', 'North yard', []]]);
    assert.equal(((await workspace.get()).data() as Row).dimensionNodes, undefined, 'one place says what the values are');
    const { columns } = profitByLabel(await c.rows('chartAccounts') as never[], await c.rows('transactions') as never[], 'project', '2026-01-01', '2026-12-31', 'EUR', await loadLabelValues(app.db, c.id));
    assert.deepEqual(columns.filter(x => x.netIncome).map(x => x.netIncome), [-1000], 'all three entries are one job');
  });

  test('a job without a value is one in the reports by label, and other words under the label can still be asked for', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Hazel & Rafter', kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'UTC', labels: {}, extraLabels: LABEL_CHOICES.filter(d => d.id === 'project') });
    const job = (await c.run('project.create', { name: 'Kitchen' }) as Row).project;
    for (const row of (await app.db.collection('dimensionNodes').where('workspaceId', '==', c.id).get()).docs) await row.ref.delete();
    const entry = (project: string, cents: number) => ({ id: project, date: '2026-03-01', status: 'completed', type: 'actual', currency: 'EUR', lines: [{ accountId: c.account('5000'), amountCents: cents, dimensions: { project } }] });
    const entries = [entry('Kitchen', 200), entry(job.id, 100), entry('Old yard', 40)], values = await loadLabelValues(app.db, c.id);
    const { columns } = profitByLabel(await c.rows('chartAccounts') as never[], entries as never[], 'project', '2026-01-01', '2026-12-31', 'EUR', values);
    assert.deepEqual(columns.filter(x => x.netIncome).map(x => x.netIncome).sort((a, b) => a - b), [-300, -40]);
    const workspace = (await app.db.collection('workspaces').doc(c.id).get()).data() as Row, catalog = await loadLabelCatalog(app.db, c.id, workspace);
    const found = (value: string) => { const asked = resolveLabelExpression({ clauses: [{ dimensionId: 'project', values: [value] }] }, catalog); return entries.filter(e => partMatches(e.lines[0] as never, e as never, asked)).map(e => e.lines[0].amountCents); };
    assert.deepEqual([found('Kitchen'), found(job.id), found('Old yard')], [[200, 100], [200, 100], [40]]);
  });

  test('older books that spell the label "Project" keep one value for the job', { timeout: 120_000 }, async () => {
    const c = await app.company({ name: 'Hazel & Rafter', kinds: ['multi_brand_ecommerce'], currency: 'EUR', timezone: 'UTC', labels: {}, extraLabels: LABEL_CHOICES.filter(d => d.id === 'project') });
    const job = (await c.run('project.create', { name: 'Kitchen' }) as Row).project, other = (await c.run('project.create', { name: 'Garden' }) as Row).project;
    for (const row of (await app.db.collection('dimensionNodes').where('workspaceId', '==', c.id).get()).docs) await row.ref.delete();
    const workspace = app.db.collection('workspaces').doc(c.id), dimensions = ((await workspace.get()).data() as Row).dimensions as Row[];
    await workspace.update({ dimensions: dimensions.map(d => (d.id === 'project' ? { ...d, id: 'Project' } : d)) });
    await app.db.collection('dimensionNodes').doc(`${c.id}_Project_K`).set({ workspaceId: c.id, id: 'K', dimensionId: 'Project', description: 'Kitchen', aliases: [], status: 'active' });
    await c.run('record.fields', { collection: 'projects', id: job.id, fields: { name: 'Pantry' } });
    await c.run('record.fields', { collection: 'projects', id: other.id, fields: { name: 'Orchard' } });
    const rows = (await app.db.collection('dimensionNodes').where('workspaceId', '==', c.id).get()).docs.map(d => d.data() as Row);
    assert.deepEqual(rows.map(n => [n.dimensionId, n.id, n.description, n.aliases]).sort((a, b) => String(a[2]).localeCompare(String(b[2]))), [['Project', other.id, 'Orchard', ['Garden']], ['Project', 'K', 'Pantry', ['Kitchen']]]);
  });
});
