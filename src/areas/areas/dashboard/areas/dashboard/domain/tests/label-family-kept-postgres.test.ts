/** Who stands under whom, as the books keep it for the tax numbers: two codes that differ only in capitals, and a backup restored. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { resolveSellerProfile, type TaxProfiles } from '../areas/tax/domain/tax/profile';
import { exportWorkspaceBackup, restoreWorkspaceBackup } from '../server/services/workspaceRestoreService';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('the family of label values', { skip: process.env.LF_TEST_DATABASE_URL ? false : 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company;
  before(async () => {
    app = await startCompanies('label-family');
    c = await app.company({ name: 'Cobble Yard', kinds: ['retail'], currency: 'ILS', timezone: 'UTC', labels: { location: { values: ['Wharf', 'Lane', 'Mill'] } } });
  });
  after(async () => { await app?.stop(); });

  const books = async () => (await app.db.collection('workspaces').doc(c.id).get()).data() as { taxProfiles: TaxProfiles };
  const place = { country: 'IL' };
  const number = (value: string) => ({ place, registrations: [{ kind: 'vat' as const, number: value, place }] });
  const numberOf = async (location: string) => resolveSellerProfile((await books()).taxProfiles, { location }, ['location']).registrations?.[0].number;
  const under = (id: string, parentId: string) => c.run('workspace.dimensionnodes', { nodes: [{ id, dimensionId: 'location', description: `${id} ${parentId}`, status: 'active', parentId }] });

  test('Dock under Wharf and dock under Lane each file under their own', async () => {
    await c.run('savedlist.taxprofiles', { profiles: { books: number('510000001'), labels: { 'location:Wharf': number('510000002'), 'location:Lane': number('510000003') } } });
    await under('Dock', 'Wharf');
    await under('dock', 'Lane');
    assert.deepEqual([await numberOf('Dock'), await numberOf('dock'), await numberOf('Mill')], ['510000002', '510000003', '510000001']);
    const { family } = (await books()).taxProfiles;
    await app.db.pool.query("update public.workspaces set data = data #- '{taxProfiles,family}' where id = $1", [c.id]);
    await app.db.pool.query(readFileSync('supabase/migrations/20261226020000_label_families.sql', 'utf8'));
    assert.deepEqual((await books()).taxProfiles.family, family, 'the database update gives what the program keeps');
  });

  test('a backup of the values alone, or of everything, brings back the parent it holds', async () => {
    await under('Crane', 'Wharf');
    const backup = JSON.parse(JSON.stringify(await exportWorkspaceBackup(app.db, c.id, app.owner))) as Record<string, unknown>;
    delete backup.metadata;
    const onlyValues = { ...backup };
    delete onlyValues.workspace;
    for (const kept of [onlyValues, backup]) {
      await under('Crane', 'Lane');
      await under('Later', 'Lane');
      assert.equal(await numberOf('Crane'), '510000003');
      await restoreWorkspaceBackup(app.db, c.id, kept);
      assert.equal(await numberOf('Crane'), '510000002');
      assert.equal(Object.keys((await books()).taxProfiles.family!).some(key => /later/i.test(key)), false, 'a value that is gone is nobody\'s child');
    }
  });
});
