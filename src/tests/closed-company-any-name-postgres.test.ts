/**
 * One set of books for three companies (fictional), and January closed for one of them. The month is closed however an entry
 * names that company: by its code, in small letters, by its name, by a name it had before, through a tag, an older field, the
 * entry's heading, or one share of a shared line. The other companies stay open. Every way is put to the running server and
 * to the database's own rule, which must agree. The same names decide what counts as trade between two companies.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, test } from 'node:test';
import pg from 'pg';
import { postingLock, worldValuesOfEntry, type PeriodLockSettings } from '../lib/periodLock';
import { startCompanies, type Companies, type Company, type Row } from './helpers/companyJourney';

const url = process.env.LF_TEST_DATABASE_URL;
const on = (world: string) => ({ dimensions: { world } });
const shared = (...worlds: string[]) => ({ splitAllocations: worlds.map(world => ({ weight: 1 / worlds.length, ...on(world) })) });
/** how it is written, on the lines and on the heading, and whether January takes it */
const WAYS: Array<[string, Row, Row, 'open' | 'closed']> = [
  ['the code', on('ALPHA'), {}, 'closed'],
  ['small letters', on('alpha'), {}, 'closed'],
  ['spaces around it', on(' Alpha '), {}, 'closed'],
  ['the name', on('Alpha Café Ltd'), {}, 'closed'],
  ['the name with separate accents, as a Mac types it', on('Alpha Café Ltd'.normalize('NFD')), {}, 'closed'],
  ['another name', on('old alpha'), {}, 'closed'],
  ['a tag', { tags: ['paid', 'World: ALPHA'] }, {}, 'closed'],
  ['the heading', {}, on('alpha café ltd'), 'closed'],
  ['a share of the line', shared('BETA', 'Old Alpha'), {}, 'closed'],
  ['another company', on('BETA'), {}, 'open'],
  ['another company by name', on('beta ltd'), {}, 'open'],
  ['two open companies', shared('BETA', 'GAMMA'), {}, 'open'],
  ['a company with a longer name', on('ALPHA2'), {}, 'open'],
  ['no company', {}, {}, 'open'],
  ['a tag that is no label', { tags: ['ALPHA'] }, {}, 'open'],
  // the line's own label is the answer; a tag only fills in for a line that has none
  ['a tag beside the line’s own label', { ...on('BETA'), tags: ['world:ALPHA'] }, {}, 'open'],
];

describe('a closed month of one company', { skip: !url && 'needs LF_TEST_DATABASE_URL' }, () => {
  let app: Companies;
  let c: Company;
  let client: pg.Client;
  let codes: Map<string, string>;
  let n = 0;
  const entry = (line: Row, heading: Row = {}, more: Row = {}) => ({
    workspaceId: c.id, date: '2026-01-15', description: `entry ${++n}`, currency: 'JPY', status: 'completed', type: 'actual', ...heading,
    lines: [{ accountId: codes.get('1010'), amountCents: 501, ...line }, { accountId: codes.get('4000'), amountCents: -501, ...line }], ...more,
  });
  const post = async (line: Row, heading?: Row, more?: Row) => {
    const answer = await c.refused('journal.create', { transaction: entry(line, heading, more) });
    if (answer.status < 300) return 'open';
    assert.equal(answer.body.code, 'PERIOD_LOCKED', JSON.stringify(answer.body));
    assert.match(String(answer.body.message), /world ALPHA/, 'the refusal names the company by its code');
    return 'closed';
  };
  const idOf = (saved: Row) => (saved.transaction?.id ?? saved.id ?? saved.txId) as string;
  const books = async () => (await client.query('select data from public.workspaces where id = $1', [c.id])).rows[0].data as PeriodLockSettings;

  before(async () => {
    app = await startCompanies('closed-company');
    client = new pg.Client({ connectionString: url });
    await client.connect();
    c = await app.company({ name: 'Three firms', currency: 'JPY', timezone: 'Asia/Tokyo', labels: {}, kinds: ['holding_company'] } as never);
    await c.run('workspace.dimensionnodes', { nodes: [
      { id: 'ALPHA', dimensionId: 'world', description: 'Alpha Café Ltd', aliases: ['Old Alpha', 'BETA'] }, // a name that is another company's code is that company's
      { id: 'BETA', dimensionId: 'world', description: 'Beta Ltd', aliases: ['The firm'] },
      { id: 'GAMMA', dimensionId: 'world', description: 'Gamma Ltd', aliases: ['The firm'] },
    ] });
    codes = new Map((await c.rows('chartAccounts')).map(a => [String(a.code), a.id as string]));
  });
  after(async () => { await client?.end(); await app?.stop(); });

  test('is closed however the company is named, in the program and in the database', async () => {
    const before = await c.run('journal.create', { transaction: entry(on('Old Alpha')) });
    const draft = await c.run('journal.create', { transaction: entry(on('old alpha'), {}, { status: 'draft' }) });
    const stuck = await c.refused('period.close', { month: '2026-01', mode: 'hard', world: 'ALPHA' });
    assert.equal(stuck.status, 409, 'a draft that names the company another way would be stuck in the closed month');
    await c.run('journal.delete', { id: idOf(draft) });
    const closed = await c.run('period.close', { month: '2026-01', mode: 'hard', world: 'alpha café ltd' });
    assert.equal(closed.world, 'ALPHA', 'closing it by its name closes the company, not a second one');
    const ws = await books();
    assert.deepEqual(Object.keys(ws.worldPeriodLocks!), ['ALPHA']);
    const wrong: string[] = [];
    for (const [how, line, heading, want] of WAYS) {
      const written = entry(line, heading);
      const program = postingLock(written.date, ws, 'someone', worldValuesOfEntry(written, ws)) ? 'closed' : 'open';
      const database = (await client.query('select private.lf_period_open_row($1, $2, $3::jsonb) as open', [c.id, written.date, JSON.stringify(written)])).rows[0].open ? 'open' : 'closed';
      const server = await post(line, heading);
      if ([program, database, server].some(got => got !== want)) wrong.push(`${how}: program ${program}, database ${database}, server ${server}, want ${want}`);
    }
    assert.deepEqual(wrong, []);
    // the entry from before the close is in the closed month as well: it can be neither moved out nor undone there
    assert.equal((await c.refused('journal.reverse', { id: idOf(before), reversalDate: '2026-01-20' })).status, 400);
    assert.equal(await post(on('alpha'), {}, { date: '2026-02-01' }), 'open', 'February is open');
  });

  test('stays closed when the company is given a new name, under the new name and the old', async () => {
    await c.run('workspace.dimensionnode', { dimensionId: 'world', nodeId: 'ALPHA', fields: { description: 'Alpha Group' } });
    assert.deepEqual([await post(on('alpha group')), await post(on('Alpha Café Ltd')), await post(on('ALPHA'))], ['closed', 'closed', 'closed']);
    // a name handed to another company is that company's from then on
    await c.run('workspace.dimensionnodes', { nodes: [
      { id: 'ALPHA', dimensionId: 'world', description: 'Alpha Group' }, { id: 'BETA', dimensionId: 'world', description: 'Beta Ltd', aliases: ['The firm', 'Old Alpha'] },
    ] });
    assert.deepEqual([await post(on('Old Alpha')), await post(on('Alpha Café Ltd'))], ['open', 'closed']);
  });

  test('a month closed before today learns the names from the migration', async () => {
    const now = await books();
    const older = { ...now, worldPeriodLocks: { ALPHA: { lockDate: '2026-01-31' }, 'beta ltd': { lockDate: '2025-12-31' } } };
    await client.query('update public.workspaces set data = $2::jsonb where id = $1', [c.id, JSON.stringify(older)]);
    assert.equal(await post(on('alpha group')), 'open', 'this is the fault: the older lock knows only its code');
    const migration = fs.readFileSync('supabase/migrations/20261224050000_world_lock_names.sql', 'utf8');
    const fill = migration.slice(migration.indexOf('with axes as'));
    await client.query(fill);
    const first = (await books()).worldPeriodLocks!;
    // BETA is one of ALPHA's names no longer; ALPHA is not a name of BETA's lock, which was closed under its name
    assert.deepEqual([first.ALPHA.names, [...first['beta ltd'].names!].sort()], [['Alpha Group'], ['BETA', 'Old Alpha', 'The firm']]);
    await client.query(fill);
    assert.deepEqual((await books()).worldPeriodLocks, first, 'run twice, it changes nothing');
    assert.equal(await post(on('alpha group')), 'closed');
    await client.query('update public.workspaces set data = $2::jsonb where id = $1', [c.id, JSON.stringify(now)]);
  });

  test('a name two companies share: it cannot say which to close, and is refused once either is closed', async () => {
    const which = await c.refused('period.close', { month: '2026-01', mode: 'hard', world: 'the firm' });
    assert.equal(which.status, 400);
    assert.match(JSON.stringify(which.body), /More than one value is called the firm/);
    assert.equal(await post(on('The firm')), 'open');
    await c.run('period.close', { month: '2026-01', mode: 'hard', world: 'GAMMA' });
    const either = await c.refused('journal.create', { transaction: entry(on('The firm')) });
    assert.deepEqual([either.status, either.body.code], [400, 'PERIOD_LOCKED'], 'it may be the closed one');
    assert.equal(await post(on('BETA')), 'open');
    await c.run('period.reopen', { month: '2026-01', reason: 'only for this test', world: 'gamma ltd' });
  });

  test('opens again by any of its names', async () => {
    await c.run('period.reopen', { month: '2026-01', reason: 'a late supplier bill', world: 'Alpha Group' });
    assert.deepEqual([await post(on('alpha group')), await post(on('ALPHA')), await post(shared('BETA', 'alpha'))], ['open', 'open', 'open']);
  });

  test('trade between two companies is not an entry inside one that is named two ways', async () => {
    const trade = (description: string, amount: number, seller: string, buyer: string) => c.run('journal.create', { transaction: {
      workspaceId: c.id, date: '2026-03-05', description, currency: 'JPY', status: 'completed', type: 'actual',
      lines: [{ accountId: codes.get('4000'), amountCents: -amount, ...on(seller) }, { accountId: codes.get('5000'), amountCents: amount, ...on(buyer) }],
    } });
    await trade('stock used for a sale, one company', 9_000, 'ALPHA', 'Alpha Group');
    await trade('sold by one to the other', 4_000, 'alpha group', 'BETA');
    const done = await c.run('consolidation.postworldeliminations', { asOfDate: '2026-03-31', postDate: '2026-03-31' });
    // by hand: only the ¥4,000 between ALPHA and BETA; the ¥9,000 is ALPHA's own income and cost
    assert.deepEqual([done.totalEliminatedCents, done.worlds, done.posted.length], [4_000, ['ALPHA', 'BETA'], 1]);
  });
});
