/** EASE P-16 in the database: a save that does not mention the payment details keeps them; a change is in the audit log. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';

describe('how to pay, saved', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  before(async () => {
    app = await startCompanies('how-to-pay');
    c = await app.company({ name: 'Copper Kite', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
  });
  after(() => app?.stop());

  test('kept by other saves, changed and cleared only when named, each change with the old account', async () => {
    const pay = { text: 'Kite Bank 12-345' };
    const saved = async () => {
      const row = (await app.db.collection('workspaces').doc(c.id).get()).data()!;
      return [row.branding, row.brandingProfiles?.labels?.['brand:north']];
    };
    await c.run('workspace.branding', { branding: { footer: 'A', howToPay: pay } });
    await c.run('workspace.branding', { branding: { footer: 'B' } });
    await c.run('workspace.brandingprofiles', { label: 'brand:north', branding: { howToPay: { text: 'North 9' } } });
    await c.run('workspace.brandingprofiles', { profiles: { labels: { 'brand:north': { color: '#112233' } } } });
    assert.deepEqual(await saved(), [{ footer: 'B', howToPay: pay }, { color: '#112233', howToPay: { text: 'North 9' } }]);
    await c.run('workspace.branding', { branding: { footer: 'B', howToPay: null } });
    assert.deepEqual((await saved())[0], { footer: 'B' });
    await c.run('workspace.branding', { branding: { footer: 'B', companyName: 'Kite Works' } });
    await c.run('workspace.branding', { branding: { footer: 'B' } });
    assert.deepEqual((await saved())[0], { footer: 'B', companyName: 'Kite Works' }, 'the company name is kept in the same way');
    await c.run('workspace.branding', { branding: { footer: 'B', companyName: '' } });
    assert.deepEqual((await saved())[0], { footer: 'B' });
    const log = (await app.db.collection('auditLogs').where('workspaceId', '==', c.id).get()).docs.map(d => d.data()).filter(row => row.action === 'BRANDING_UPDATED');
    assert.equal(log.filter(row => row.details.howToPayAfter !== undefined).length, 2, 'the save that only changed the footer says nothing about payment');
    assert.deepEqual(log.find(row => row.details.howToPayAfter === null)?.details.howToPayBefore, pay);
  });
});
