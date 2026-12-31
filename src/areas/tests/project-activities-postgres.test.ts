/**
 * CF-02 with the database. Tallow & Reed (fictional), a boat builder: the project "Harbour launch" has two kinds of work.
 * By hand: Hull at 80.00 an hour for 1:30 = 120.00; Paint has no rate of its own, so the project's 50.00 for 2:00 = 100.00.
 */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { activitiesOf } from '../areas/work/domain/activities';
import { entryValueCents, type TimeEntry, type TimeRates } from '../areas/work/domain/timeEntries';
import type { Project } from '../types';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('kinds of work', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Companies, c: Company, other: Company;
  const launch = () => `${c.id}_launch`;
  const buckets = [{ id: 'hull', name: 'Hull', estimatedHours: 40 }, { id: 'paint', name: 'Paint', estimatedHours: 0 }];
  const addProject = (of: Company, id: string, laborBuckets: typeof buckets) => app.db.collection('projects').doc(id).set({ workspaceId: of.id, uid: 'owner', name: id, type: 'general', status: 'active', budgetCents: 0, dimensions: [], laborBuckets, createdAt: '2026-01-02T00:00:00Z' });
  before(async () => {
    app = await startCompanies('kinds-of-work');
    c = await app.company({ name: 'Tallow & Reed', kinds: ['service'], currency: 'EUR', timezone: 'Europe/Paris', labels: {} });
    other = await app.company({ name: 'Somebody Else', kinds: ['service'], currency: 'EUR', timezone: 'Europe/Paris', labels: {} });
    await addProject(c, launch(), buckets);
    await addProject(c, `${c.id}_skiff`, [{ id: 'sail', name: 'Sail', estimatedHours: 5 }]);
    await addProject(other, `${other.id}_theirs`, buckets);
  });
  after(async () => { await app?.stop(); });

  const rates = async () => ((await c.rows('documents')).find(d => d.kind === 'timeRates') as unknown as { rates: TimeRates }).rates;
  const stored = async (id: string) => (await app.db.collection('documents').doc(id).get()).data() as TimeEntry;
  const day = { date: '2026-05-04', billable: false };

  test('the screen saves the list on the project', async () => {
    const more = [...buckets, { id: 'trim', name: 'Trim', estimatedHours: 7.5 }];
    await c.run('record.save', { collection: 'projects', id: launch(), data: { laborBuckets: more } });
    const saved = (await app.db.collection('projects').doc(launch()).get()).data() as Project;
    assert.deepEqual(activitiesOf(saved).map(a => [a.name, a.plannedMinutes]), [['Hull', 2_400], ['Paint', 0], ['Trim', 450]]);
  });

  test('time is worth its kind of work\'s rate, else the project\'s', async () => {
    await c.run('time.rates', { rates: { projects: { [launch()]: 50_00 }, activities: { [`${launch()}/hull`]: 80_00 } } });
    const hull = await c.run('time.log', { entry: { ...day, minutes: 90, description: 'Planking', projectId: launch(), activityId: 'hull' } });
    const paint = await c.run('time.log', { entry: { ...day, minutes: 120, description: 'First coat', projectId: launch(), activityId: 'paint' } });
    assert.deepEqual([entryValueCents(await stored(hull.id), await rates()), entryValueCents(await stored(paint.id), await rates())], [120_00, 100_00]);
    await c.run('time.rates', { rates: { projects: { [launch()]: 60_00 } } });
    assert.deepEqual(await rates(), { projects: { [launch()]: 60_00 }, activities: { [`${launch()}/hull`]: 80_00 } }, 'an app that sends the rates it knows keeps the others');
  });

  test('a kind of work of another project, of other books, or none at all is refused', async () => {
    for (const [projectId, activityId] of [[launch(), 'sail'], [`${other.id}_theirs`, 'hull'], ['nowhere', 'hull']]) {
      const no = await c.refused('time.log', { entry: { ...day, minutes: 30, description: 'Work', projectId, activityId } });
      assert.equal(no.status, 400, `${projectId} ${activityId}: ${JSON.stringify(no.body)}`);
    }
    await c.refused('time.log', { entry: { ...day, minutes: 30, description: 'Work', activityId: 'hull' } });
  });

  test('it goes with its project, and time on one taken off the list can still be corrected', async () => {
    const { id } = await c.run('time.log', { entry: { ...day, minutes: 30, description: 'Caulking', projectId: launch(), activityId: 'hull' } });
    await c.run('time.update', { entryId: id, entry: { minutes: 45 } });
    assert.equal((await stored(id)).activityId, 'hull');
    await c.run('record.save', { collection: 'projects', id: launch(), data: { laborBuckets: [buckets[1]] } });
    await c.run('time.update', { entryId: id, entry: { minutes: 50 } });
    assert.deepEqual([(await stored(id)).minutes, (await stored(id)).activityId], [50, 'hull']);
    assert.equal((await c.refused('time.update', { entryId: id, entry: { projectId: `${c.id}_skiff`, activityId: 'hull' } })).status, 400);
    await c.run('time.update', { entryId: id, entry: { projectId: `${c.id}_skiff` } });
    assert.deepEqual([(await stored(id)).projectId, (await stored(id)).activityId ?? null], [`${c.id}_skiff`, null]);
  });
});
