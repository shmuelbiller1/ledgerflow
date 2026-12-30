/** The assistant prepares CRM changes on the real database: it sees the live leads and deals, and changes them only when accepted. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Firestore } from '../server/db/firestore';
import { sandboxFixture } from './helpers/floSandbox';

const url = process.env.LF_TEST_DATABASE_URL;
describe('CRM drafts and acceptance on PostgreSQL', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let live: Firestore;
  before(() => { live = new Firestore({ connectionString: url, max: 4 }); });
  after(() => live.terminate());

  test('a new deal, and a move of a deal that is there, stay in the draft until they are accepted', async t => {
    const f = await sandboxFixture(live, t, { prefix: 'crm-draft', tables: ['deals', 'leads'] });
    const path = `deals/${f.id('deal')}`;
    await live.doc(path).create({
      id: f.id('deal'), uid: f.owner.uid, workspaceId: f.workspaceId, title: 'Office refit', expectedAmountCents: 1000, currency: 'USD',
      expectedCloseDate: '2027-01-31', stage: 'new', ownerUid: f.owner.uid, labels: {}, createdBy: f.owner.uid,
      createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    });
    await f.add('crm.dealstage', { dealId: f.id('deal'), stage: 'won' });
    const draft = await f.add('crm.dealcreate', { deal: { title: 'Second shop', expectedAmountCents: 2500, currency: 'KWD', expectedCloseDate: '2027-02-28' } });
    assert.equal((await f.data(path, f.draft))?.stage, 'won');
    assert.equal((await f.data(path))?.stage, 'new');
    const mine = async () => (await live.collection('deals').where('workspaceId', '==', f.workspaceId).get()).docs.map(doc => String(doc.data()?.title)).sort();
    assert.deepEqual(await mine(), ['Office refit']);
    assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
    assert.equal((await f.data(path))?.stage, 'won');
    assert.deepEqual(await mine(), ['Office refit', 'Second shop']);
  });
});
