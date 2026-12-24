import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';
import { Firestore } from '../server/db/pgFirestore';
import { findLiveVendorLink, hashVendorToken, VENDOR_LINK_TOKEN } from '../server/services/vendorPortalService';
import { vendorPortalLinkCreateCommand, vendorPortalLinkRevokeCommand } from '../server/commands/vendorPortal';
import { asPgBrowser, pgWorkspaceCommands } from './helpers/pgWriteBoundary';

/**
 * G-17 (#1207) step 1 on the real migrated Postgres with RLS: making and revoking a vendor's bill-upload link
 * (docs/design/G-17-vendor-portal-upload.md §1, §3, §4; tests 2, 9 and 10 of §5 for the link part).
 */
describe('G-17 vendor portal links', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const suffix = crypto.randomBytes(5).toString('hex');
  const WS = `g17_a_${suffix}`;
  const OTHER = `g17_b_${suffix}`;
  const VENDOR = `${WS}_vendor`;
  const OTHER_VENDOR = `${OTHER}_vendor`;
  let client: pg.Client;
  let db: Firestore;
  let commands: ReturnType<typeof pgWorkspaceCommands>;
  const tokens: string[] = [];

  const linkRow = async (id: string) => (await client.query<{ data: Record<string, unknown> }>('select data from public."vendorPortalLinks" where id = $1', [id])).rows[0]?.data;
  const create = (uid: string, input: Record<string, unknown>, ws = WS, headers: Record<string, string> = {}) => commands.run(uid, ws, 'vendor.portallinkcreate', input, headers);
  const revoke = (uid: string, input: Record<string, unknown>, ws = WS) => commands.run(uid, ws, 'vendor.portallinkrevoke', input);
  const made = async (days?: number) => {
    const outcome = await create('g17-owner', days ? { vendorId: VENDOR, days } : { vendorId: VENDOR });
    assert.ok(outcome.ok, JSON.stringify(outcome));
    const data = outcome.data as { token: string; link: { id: string; vendorId: string; workspaceId: string; expiresAt: string; hashPrefix: string } };
    tokens.push(data.token);
    return data;
  };

  before(async () => {
    client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await client.connect();
    db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL! });
    commands = pgWorkspaceCommands();
    await client.query('insert into public.workspaces (id, data) values ($1, $2), ($3, $4)', [
      WS, { uid: 'g17-owner', name: 'G-17 A', currency: 'USD', members: ['g17-owner', 'g17-acct', 'g17-book', 'g17-view'],
        roles: { 'g17-acct': 'accountant', 'g17-book': 'bookkeeper', 'g17-view': 'viewer' } },
      OTHER, { uid: 'g17-other', name: 'G-17 B', currency: 'JPY', members: ['g17-other'] },
    ]);
    await client.query('insert into public.vendors (id, data) values ($1, $2), ($3, $4)', [
      VENDOR, { workspaceId: WS, name: 'Paper Supplies Ltd' }, OTHER_VENDOR, { workspaceId: OTHER, name: 'B vendor' },
    ]);
  });
  after(async () => {
    await commands?.close();
    await db?.terminate();
    if (!client) return;
    for (const ws of [WS, OTHER]) {
      for (const table of ['auditLogs', 'vendorPortalLinks', 'vendorUploads', 'outboxEvents', 'idempotencyKeys', 'vendors']) {
        await client.query(`delete from public."${table}" where workspace_id = $1`, [ws]).catch(() => undefined);
      }
      await client.query('delete from public.workspaces where id = $1', [ws]);
    }
    await client.end();
  });

  test('an owner gets the token once; only its hash is stored, fixed to this workspace and vendor, 90 days by default', async () => {
    const before = Date.now();
    const { token, link } = await made();
    assert.match(token, VENDOR_LINK_TOKEN);
    assert.equal(token.length, 4 + 43);
    const row = await linkRow(link.id);
    assert.equal(row.tokenHash, hashVendorToken(token));
    assert.equal(row.hashPrefix, String(row.tokenHash).slice(0, 6));
    assert.equal(link.hashPrefix, row.hashPrefix);
    assert.equal(row.workspaceId, WS);
    assert.equal(row.vendorId, VENDOR);
    assert.equal(row.createdBy, 'g17-owner');
    assert.ok(!JSON.stringify(row).includes(token), 'the token itself is never stored');
    assert.ok(!('tokenHash' in link), 'the answer does not carry the hash');
    const days = (Date.parse(String(row.expiresAt)) - before) / 86_400_000;
    assert.ok(days > 89.99 && days < 90.01, `expires in 90 days, not ${days}`);
    const found = await findLiveVendorLink(db, token, new Date());
    assert.equal(found?.id, link.id);
    assert.equal(found?.vendorId, VENDOR);
  });

  test('an accountant may choose 7 to 365 days; outside that is refused and stores nothing', async () => {
    const outcome = await create('g17-acct', { vendorId: VENDOR, days: 7 });
    assert.ok(outcome.ok, JSON.stringify(outcome));
    tokens.push((outcome.data as { token: string }).token);
    const count = async () => (await client.query('select count(*)::int as n from public."vendorPortalLinks" where workspace_id = $1', [WS])).rows[0].n;
    const n = await count();
    for (const days of [6, 366, 30.5]) {
      const refused = await create('g17-owner', { vendorId: VENDOR, days });
      assert.equal(refused.ok, false, `days ${days}`);
      assert.equal(refused.status, 400);
    }
    assert.equal(await count(), n);
  });

  test('bookkeepers, viewers, outsiders and another workspace\'s vendor are refused; nothing is stored', async () => {
    const count = async () => (await client.query('select count(*)::int as n from public."vendorPortalLinks" where workspace_id = any($1)', [[WS, OTHER]])).rows[0].n;
    const n = await count();
    for (const [uid, code] of [['g17-book', 'ROLE_REQUIRED'], ['g17-view', 'ROLE_REQUIRED'], ['g17-other', 'NOT_A_MEMBER']]) {
      const refused = await create(uid, { vendorId: VENDOR });
      assert.equal(refused.ok, false);
      assert.equal(refused.code, code, uid);
    }
    // a vendor of workspace B named from workspace A: the same answer as a vendor that does not exist
    for (const vendorId of [OTHER_VENDOR, `${WS}_nobody`]) {
      const refused = await create('g17-owner', { vendorId });
      assert.equal(refused.ok, false);
      assert.equal(refused.status, 404);
    }
    assert.equal(await count(), n);
  });

  test('the commands are for signed-in people only, owners and accountants', () => {
    for (const command of [vendorPortalLinkCreateCommand, vendorPortalLinkRevokeCommand]) {
      assert.equal(command.peopleOnly, true, command.name);
      assert.deepEqual(command.roles, ['owner', 'accountant'], command.name);
    }
  });

  test('unknown, malformed, expired and revoked links all give the same null; revoking twice changes nothing more', async () => {
    const { token, link } = await made();
    const lookalike = `vup_${crypto.randomBytes(32).toString('base64url')}`;
    for (const bad of [lookalike, '', 'vup_short', `${token}x`, token.toUpperCase(), `cp_${'a'.repeat(48)}`]) {
      assert.equal(await findLiveVendorLink(db, bad, new Date()), null, bad.slice(0, 12));
    }
    // expiry: the same link one second after it ends
    assert.equal(await findLiveVendorLink(db, token, new Date(Date.parse(link.expiresAt) + 1000)), null);
    // a bookkeeper cannot turn it off; another workspace cannot see it
    const byBookkeeper = await revoke('g17-book', { linkId: link.id });
    assert.equal(byBookkeeper.ok, false);
    assert.equal(!byBookkeeper.ok && byBookkeeper.code, 'ROLE_REQUIRED');
    const foreign = await revoke('g17-other', { linkId: link.id }, OTHER);
    assert.equal(foreign.ok, false);
    assert.equal(foreign.status, 404);
    assert.ok(await findLiveVendorLink(db, token, new Date()), 'still live after refused revokes');

    const byViewer = await revoke('g17-view', { linkId: link.id });
    assert.equal(!byViewer.ok && byViewer.code, 'ROLE_REQUIRED');
    const off = await revoke('g17-acct', { linkId: link.id });
    assert.ok(off.ok, JSON.stringify(off));
    const row = await linkRow(link.id);
    assert.ok(row.revokedAt);
    assert.equal(row.revokedBy, 'g17-acct');
    assert.equal(await findLiveVendorLink(db, token, new Date()), null);

    const again = await revoke('g17-owner', { linkId: link.id });
    assert.ok(again.ok, JSON.stringify(again));
    assert.equal((again.data as { changed: boolean }).changed, false);
    assert.equal((await linkRow(link.id)).revokedBy, 'g17-acct', 'the first revoke is kept');
  });

  test('a retry with the same idempotency key replays without the token, and the token is stored nowhere', async () => {
    const key = `g17-retry-${suffix}`;
    const first = await create('g17-owner', { vendorId: VENDOR }, WS, { 'idempotency-key': key });
    assert.ok(first.ok, JSON.stringify(first));
    const { token, link } = first.data as { token: string; link: { id: string } };
    tokens.push(token);
    assert.match(token, VENDOR_LINK_TOKEN);
    const again = await create('g17-owner', { vendorId: VENDOR }, WS, { 'idempotency-key': key });
    assert.ok(again.ok, JSON.stringify(again));
    assert.equal(again.replayed, true);
    assert.equal((again.data as { link: { id: string } }).link.id, link.id, 'the same link, not a second one');
    assert.ok(!('token' in (again.data as object)), 'a replay never hands the token out again');
    // every table with a data column: the token appears nowhere, and the full hash only on the link itself
    const hash = hashVendorToken(token);
    const tables = (await client.query<{ table_name: string }>(
      `select c.table_name from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
        where c.table_schema = 'public' and c.column_name = 'data' and t.table_type = 'BASE TABLE'`)).rows.map(r => r.table_name);
    assert.ok(tables.includes('idempotencyKeys') && tables.includes('outboxEvents') && tables.includes('auditLogs'));
    for (const table of tables) {
      const hits = await client.query<{ id: string }>(`select id from public."${table}" where data::text like $1 or data::text like $2`, [`%${token.slice(4)}%`, `%${hash}%`]);
      const allowed = table === 'vendorPortalLinks' ? [link.id] : [];
      assert.deepEqual(hits.rows.map(r => r.id), allowed, `${table} holds the token or its full hash`);
    }
  });

  test('a link stops working when its vendor is deleted, merged away, moved or blocked', async () => {
    const extra = `${WS}_vendor_gone`;
    await client.query('insert into public.vendors (id, data) values ($1, $2)', [extra, { workspaceId: WS, name: 'Short-lived vendor' }]);
    const outcome = await create('g17-owner', { vendorId: extra });
    assert.ok(outcome.ok, JSON.stringify(outcome));
    const { token } = outcome.data as { token: string };
    tokens.push(token);
    assert.ok(await findLiveVendorLink(db, token, new Date()));
    await client.query(`update public.vendors set data = data || '{"status":"blocked"}' where id = $1`, [extra]);
    assert.equal(await findLiveVendorLink(db, token, new Date()), null, 'blocked');
    await client.query(`update public.vendors set data = data || '{"status":"inactive"}' where id = $1`, [extra]);
    assert.ok(await findLiveVendorLink(db, token, new Date()), 'an inactive vendor may still send a bill');
    await client.query(`update public.vendors set data = jsonb_set(data, '{workspaceId}', to_jsonb($2::text)) where id = $1`, [extra, OTHER]);
    assert.equal(await findLiveVendorLink(db, token, new Date()), null, 'the vendor record now belongs to another workspace');
    await client.query('delete from public.vendors where id = $1', [extra]);
    assert.equal(await findLiveVendorLink(db, token, new Date()), null, 'deleted or merged away (contact.merge deletes the duplicate)');
  });

  test('the browser cannot read another workspace\'s links or write either table', async () => {
    const { link } = await made();
    const read = (uid: string) => asPgBrowser(client, uid, async () =>
      (await client.query('select id from public."vendorPortalLinks" where id = $1', [link.id])).rows.length);
    assert.equal(await read('g17-view'), 1, 'members read their own workspace\'s links');
    assert.equal(await read('g17-other'), 0, 'another workspace sees nothing');
    for (const table of ['vendorPortalLinks', 'vendorUploads']) {
      await assert.rejects(asPgBrowser(client, 'g17-owner', () =>
        client.query('select public.lf_set($1, $2, $3, false)', [table, `${WS}_x`, { workspaceId: WS, vendorId: VENDOR, tokenHash: 'x', status: 'accepted' }])),
      { code: '42501' }, table);
      await assert.rejects(asPgBrowser(client, 'g17-owner', () =>
        client.query(`insert into public."${table}" (id, data) values ($1, $2)`, [`${WS}_y`, { workspaceId: WS }])), Error, table);
    }
    await assert.rejects(asPgBrowser(client, 'g17-owner', () =>
      client.query('select public.lf_update($1, $2, $3)', ['vendorPortalLinks', link.id, { revokedAt: null, expiresAt: '2099-01-01T00:00:00Z' }])),
    { code: '42501' });
  });

  test('audit lines name the link and the hash prefix, never the token', async () => {
    const rows = (await client.query<{ data: Record<string, unknown> }>(
      `select data from public."auditLogs" where workspace_id = $1 and data->>'action' like 'VENDOR_PORTAL_LINK_%'`, [WS])).rows;
    assert.ok(rows.some(r => r.data.action === 'VENDOR_PORTAL_LINK_CREATED'));
    assert.ok(rows.some(r => r.data.action === 'VENDOR_PORTAL_LINK_REVOKED'));
    const text = JSON.stringify(rows);
    assert.ok(tokens.length >= 3);
    for (const token of tokens) {
      assert.ok(!text.includes(token), 'token in an audit line');
      assert.ok(!text.includes(token.slice(4, 20)), 'part of a token in an audit line');
      assert.ok(!text.includes(hashVendorToken(token)), 'the whole hash in an audit line');
    }
    const ledger = await client.query(`select count(*)::int as n from public.transactions where workspace_id = $1`, [WS]);
    assert.equal(ledger.rows[0].n, 0, 'making links posts nothing');
  });
});
