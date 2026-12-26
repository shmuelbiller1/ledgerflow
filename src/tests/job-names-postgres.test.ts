/** Older books keep their label values as a list on the workspace, read only while the table has none: a rename through the API must not hide them. */
import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { LABEL_CHOICES } from '../lib/businessPresets';
import { profitByLabel } from '../server/reports/byLabel';
import { loadLabelValues } from '../server/reports/labelledReports';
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
});
