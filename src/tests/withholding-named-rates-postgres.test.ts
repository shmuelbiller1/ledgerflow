/** CA-18: the named withholding rates and the tax profiles they stand with, as the server keeps them. */
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { WithholdingRate } from '../areas/purchases/domain/withholdingRates';
import { startCompanies, type Company } from './helpers/companyJourney';

describe('kept by the server', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  let app: Awaited<ReturnType<typeof startCompanies>>, c: Company;
  before(async () => {
    app = await startCompanies('withholding-rates');
    c = await app.company({ name: 'Lakeside Studio', kinds: ['service'], currency: 'USD', timezone: 'UTC', labels: {} });
  });
  after(async () => { await app?.stop(); });
  const kept = async () => (await app.db.collection('workspaces').doc(c.id).get()).data()?.taxProfiles as { books?: { name?: string }; withholdingRates?: WithholdingRate[] };

  test('the rates and the profiles each keep what the other saved, and two people adding at once both stay', async () => {
    await c.run('savedlist.taxprofiles', { profiles: { books: { name: 'Lakeside' } } });
    await c.run('savedlist.taxprofiles', { withholdingRates: [{ name: ' Services ', ratePercent: 20, yearlyFromCents: 500_000 }], opened: [] });
    const first = await kept();
    assert.equal(first.books?.name, 'Lakeside');
    assert.match(first.withholdingRates![0].id, /^wr_[0-9a-f]{12}$/);
    assert.deepEqual({ ...first.withholdingRates![0], id: '' }, { id: '', name: 'Services', ratePercent: 20, yearlyFromCents: 500_000 });

    await c.run('savedlist.taxprofiles', { withholdingRates: [...first.withholdingRates!, { name: 'Rent', ratePercent: 10 }], opened: first.withholdingRates });
    await c.run('savedlist.taxprofiles', { withholdingRates: [...first.withholdingRates!, { name: 'Design', ratePercent: 5 }], opened: first.withholdingRates });
    await c.run('savedlist.taxprofiles', { profiles: { books: { name: 'Lakeside Studio' } } });
    const now = await kept();
    assert.equal(now.books?.name, 'Lakeside Studio');
    assert.deepEqual(now.withholdingRates!.map(r => r.name).sort((a, b) => a.localeCompare(b)), ['Design', 'Rent', 'Services']);

    assert.match(JSON.stringify(await c.refused('savedlist.taxprofiles', { withholdingRates: [{ name: 'Too much', ratePercent: 120 }] })), /0 to 100/);
    await c.run('savedlist.taxprofiles', { withholdingRates: [], opened: now.withholdingRates });
    assert.deepEqual(await kept(), { books: { name: 'Lakeside Studio' } });
  });
});
