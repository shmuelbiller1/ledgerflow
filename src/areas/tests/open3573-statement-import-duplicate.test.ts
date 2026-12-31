/**
 * OPEN-3573 / #1659: importing the same statement again must not add the same money a second time.
 *
 * A statement is the same when its lines say the same thing: same bank account, day, amount and
 * text (spaces and case ignored), with equal rows counted as separate payments. The filename is
 * not part of it. The server checks this from the rows themselves; it does not need a browser-made
 * fingerprint, and the answer keeps the bulk shape with `skippedDuplicates`.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startCompanies, type Companies, type Company } from './helpers/companyJourney';
import { callApi } from './helpers/liveApiServer';

describe('OPEN-3573 duplicate bank statements', { skip: !process.env.LF_TEST_DATABASE_URL && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  let calls = 0;

  before(async () => {
    app = await startCompanies('open3573-dup');
    c = await app.company({ name: 'Dup Check', currency: 'USD', timezone: 'UTC', labels: {}, kinds: ['multi_brand_ecommerce'] });
  });
  after(() => app?.stop());

  const account = () => c.account('1010');
  const rows = (date: string, description: string, amountCents: number) => ({ date, description, amountCents });
  const lines = (tag: string, file: string, list: ReturnType<typeof rows>[]) => list.map((row, i) => ({
    id: `${c.id}_bl_${tag}_${i + 1}`,
    ...row,
    status: 'pending' as const,
    accountId: account(),
    importFile: file,
    importRow: i + 2,
  }));
  const importFile = async (list: ReturnType<typeof lines>) => callApi(app.base, 'POST', '/api/v1/transactions/bulk', {
    token: app.token,
    body: { workspaceId: c.id, transactions: [], bankLines: list },
    headers: { 'Idempotency-Key': randomUUID(), 'X-Forwarded-For': `198.51.100.${1 + (calls++ % 250)}` },
  });
  const stored = async () => (await c.rows('bankLines'));

  test('the same file twice adds one set of lines and marks the second set as duplicates', async () => {
    const file = [rows('2026-10-01', 'Rent October', -10000), rows('2026-10-02', 'Card fee', -250)];
    const first = await importFile(lines('oct-a', 'october.csv', file));
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal((await stored()).length, 2);

    const again = await importFile(lines('oct-b', 'october-copy.csv', file));
    assert.equal(again.status, 200, JSON.stringify(again.json));
    assert.equal((again.json as { skippedDuplicates?: number }).skippedDuplicates, 2);
    assert.equal((again.json as { count?: number }).count, 0);
    assert.equal((await stored()).length, 2, 'no second set of lines');
  });

  test('two different files with different rows both import', async () => {
    const before = (await stored()).length;
    const first = await importFile(lines('nov-a', 'november.csv', [rows('2026-11-01', 'November rent', -12000)]));
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal((first.json as { skippedDuplicates?: number }).skippedDuplicates, undefined);
    const second = await importFile(lines('nov-b', 'december.csv', [rows('2026-12-01', 'December rent', -12000)]));
    assert.equal(second.status, 200, JSON.stringify(second.json));
    assert.equal((second.json as { skippedDuplicates?: number }).skippedDuplicates, undefined);
    assert.equal((await stored()).length, before + 2, 'both different files were added');
  });

  test('the same rows in a different file, in another order, are still marked duplicates and not added', async () => {
    const before = (await stored()).length;
    const file = [
      rows('2027-01-05', 'Coffee', -500),
      rows('2027-01-05', 'Coffee', -500),
      rows('2027-01-06', 'Office supplies', -7300),
    ];
    const first = await importFile(lines('jan-a', 'january.csv', file));
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal((await stored()).length, before + 3, 'two equal coffees are two payments');

    const differentFile = [...file].reverse();
    const again = await importFile(lines('jan-b', 'bank-export.txt', differentFile));
    assert.equal(again.status, 200, JSON.stringify(again.json));
    assert.equal((again.json as { skippedDuplicates?: number }).skippedDuplicates, 3);
    assert.equal((await stored()).length, before + 3, 'nothing was added from the different file');
  });
});
