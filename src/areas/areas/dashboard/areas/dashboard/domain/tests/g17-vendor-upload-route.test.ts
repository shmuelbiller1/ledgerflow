import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import pg from 'pg';
import { Firestore } from '../server/db/pgFirestore';
import { applyJsonBodyParser } from '../server/http/securityMiddleware';
import { SharedRateLimiter } from '../server/middleware/sharedRateLimiter';
import { clientKey, registerVendorUploadRoutes } from '../server/routes/vendorUploadRoutes';
import { hashVendorToken, mintVendorLink } from '../server/services/vendorPortalService';
import { safeUploadName, VENDOR_UPLOAD_LIMITS } from '../server/services/vendorUploadService';

/**
 * G-17 (#1207) step 2 on the real migrated Postgres: the public upload route, tests 1–7 and 10 of
 * docs/design/G-17-vendor-portal-upload.md §5, through the real JSON body limit and shared rate limiter.
 */
describe('G-17 vendor upload route', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const suffix = crypto.randomBytes(5).toString('hex');
  const WS = `g17u_a_${suffix}`;
  const OTHER = `g17u_b_${suffix}`;
  const VENDOR = `${WS}_vendor`;
  const FULL_VENDOR = `${WS}_vendor_full`;
  let client: pg.Client;
  let db: Firestore;
  const servers: Server[] = [];
  const tokens: string[] = [];
  let base: string;

  const pdf = (marker = crypto.randomBytes(8).toString('hex')) =>
    Buffer.from(`%PDF-1.4\n%${marker}\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`, 'latin1');
  const dataUrl = (type: string, bytes: Buffer) => `data:${type};base64,${bytes.toString('base64')}`;

  const limiter = (name: string, max: number) =>
    new SharedRateLimiter({ keyPrefix: `g17u-${name}-${suffix}`, windowMs: 60 * 60 * 1000, max }, db);

  const serve = async (limits?: { perIp: SharedRateLimiter; perLink: SharedRateLimiter }) => {
    const app = express();
    applyJsonBodyParser(app);
    registerVendorUploadRoutes(app, { db: () => db, limiters: limits ?? { perIp: limiter(`ip${servers.length}`, 10_000), perLink: limiter(`link${servers.length}`, 10_000) } });
    const server = await new Promise<Server>(resolve => { const s = app.listen(0, () => resolve(s)); });
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };

  const link = async (vendorId = VENDOR, change: Record<string, unknown> = {}) => {
    const minted = mintVendorLink({ workspaceId: WS, vendorId, createdBy: 'g17u-owner', days: 90, now: new Date() });
    await client.query('insert into public."vendorPortalLinks" (id, data) values ($1, $2)', [minted.link.id, { ...minted.link, ...change }]);
    tokens.push(minted.token);
    return minted;
  };

  const send = (token: string, body: unknown, at = base) =>
    fetch(`${at}/api/v1/public/vendor-upload/${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

  const rows = async (table: string, ws = WS) =>
    (await client.query<{ id: string; data: Record<string, unknown> }>(`select id, data from public."${table}" where workspace_id = $1`, [ws])).rows;

  const ledgerCount = async () => {
    let n = 0;
    for (const table of ['transactions', 'bills', 'transactionLines']) {
      const exists = (await client.query<{ ok: boolean }>(`select to_regclass($1) is not null as ok`, [`public."${table}"`])).rows[0].ok;
      if (exists) n += (await client.query<{ n: number }>(`select count(*)::int as n from public."${table}" where workspace_id = $1`, [WS])).rows[0].n;
    }
    return n;
  };

  before(async () => {
    client = new pg.Client({ connectionString: process.env.LF_TEST_DATABASE_URL });
    await client.connect();
    db = new Firestore({ connectionString: process.env.LF_TEST_DATABASE_URL! });
    await client.query('insert into public.workspaces (id, data) values ($1, $2), ($3, $4)', [
      WS, { uid: 'g17u-owner', name: 'G-17 upload A', currency: 'USD', members: ['g17u-owner'] },
      OTHER, { uid: 'g17u-other', name: 'G-17 upload B', currency: 'EUR', members: ['g17u-other'] },
    ]);
    await client.query('insert into public.vendors (id, data) values ($1, $2), ($3, $4)', [
      VENDOR, { workspaceId: WS, name: 'Paper Supplies Ltd' }, FULL_VENDOR, { workspaceId: WS, name: 'Busy vendor' },
    ]);
    base = await serve();
  });

  after(async () => {
    for (const server of servers) await new Promise(resolve => server.close(resolve));
    await db?.terminate();
    if (!client) return;
    for (const ws of [WS, OTHER]) {
      for (const table of ['auditLogs', 'documents', 'vendorPortalLinks', 'vendorUploads', 'vendors']) {
        await client.query(`delete from public."${table}" where workspace_id = $1`, [ws]).catch(() => undefined);
      }
      await client.query('delete from public.workspaces where id = $1', [ws]);
    }
    await client.end();
  });

  test('1 + 7: a valid link keeps one pending inbox row and one inbox document for its own workspace and vendor, and nothing in the ledger', async () => {
    const { token, link: stored } = await link();
    const ledger = await ledgerCount();
    const response = await send(token, {
      fileName: 'invoice 1042.pdf', fileUrl: dataUrl('application/pdf', pdf()), invoiceNumber: 'INV-1042', amountText: '1.234,50 €', note: 'March',
      workspaceId: OTHER, vendorId: `${OTHER}_vendor`, status: 'accepted', billId: 'b1',
    });
    assert.equal(response.status, 201);
    const answer = await response.json() as Record<string, unknown>;
    assert.deepEqual(Object.keys(answer).sort(), ['received', 'reference']);
    assert.equal(answer.received, true);
    assert.match(String(answer.reference), /^VU-[0-9A-F]{10}$/);
    const uploads = await rows('vendorUploads');
    assert.equal(uploads.length, 1);
    const row = uploads[0].data;
    assert.equal(row.workspaceId, WS);
    assert.equal(row.vendorId, VENDOR);
    assert.equal(row.linkId, stored.id);
    assert.equal(row.status, 'pending');
    assert.equal(row.billId, null);
    assert.equal(row.amountText, '1.234,50 €', 'kept as text, never read as money');
    assert.equal(row.reference, answer.reference);
    const documents = await rows('documents');
    assert.equal(documents.length, 1);
    assert.equal(documents[0].id, row.documentId);
    assert.deepEqual(documents[0].data.tags, ['inbox', 'vendor_portal']);
    assert.equal(documents[0].data.source, 'vendor_portal');
    assert.equal(documents[0].data.mimeType, 'application/pdf');
    assert.equal((await rows('vendorUploads', OTHER)).length + (await rows('documents', OTHER)).length, 0, 'ids in the body are ignored');
    assert.equal(await ledgerCount(), ledger, 'nothing reaches the ledger');
    const audit = (await rows('auditLogs')).filter(r => r.data.action === 'VENDOR_UPLOAD_RECEIVED');
    assert.equal(audit.length, 1);
    assert.equal(audit[0].data.uid, `vendorlink:${stored.id}`);
  });

  test('2: unknown, expired, revoked and dead-vendor links get the identical 404; a malformed token is a 400; nothing is kept', async () => {
    const before = (await rows('vendorUploads')).length;
    const expired = await link(VENDOR, { expiresAt: new Date(Date.now() - 1000).toISOString() });
    const revoked = await link(VENDOR, { revokedAt: new Date().toISOString(), revokedBy: 'g17u-owner' });
    const gone = await link(`${WS}_no_such_vendor`);
    const unknown = `vup_${crypto.randomBytes(32).toString('base64url')}`;
    const body = { fileName: 'a.pdf', fileUrl: dataUrl('application/pdf', pdf()) };
    const answers = [];
    for (const token of [unknown, expired.token, revoked.token, gone.token]) {
      const response = await send(token, body);
      answers.push([response.status, await response.text()]);
    }
    assert.equal(answers[0][0], 404);
    for (const answer of answers) assert.deepEqual(answer, answers[0]);
    for (const bad of ['vup_short', `vup_${'a'.repeat(42)}!`, 'x'.repeat(47)]) {
      const response = await send(encodeURIComponent(bad), body);
      assert.equal(response.status, 400, bad);
    }
    assert.equal((await rows('vendorUploads')).length, before);
  });

  test('3: pages, SVG, programs, fake PDFs and other types are refused from their bytes; nothing is kept', async () => {
    const { token } = await link();
    const before = [(await rows('vendorUploads')).length, (await rows('documents')).length];
    const refused: Array<[string, string, Buffer]> = [
      ['page.html', 'text/html', Buffer.from('<html><script>alert(1)</script></html>')],
      ['logo.svg', 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')],
      ['invoice.pdf', 'application/pdf', Buffer.concat([Buffer.from('MZ'), crypto.randomBytes(64)])],
      ['invoice.pdf', 'application/pdf', Buffer.from('<html><!-- %PDF-1.4 --></html>')],
      ['invoice.pdf', 'application/pdf', Buffer.from('<p>%PDF-1.4\n%%EOF')],
      ['photo.png', 'image/png', Buffer.from('<html>not a png</html>')],
      ['sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])],
      ['invoice.pdf.html', 'application/pdf', pdf()],
    ];
    for (const [fileName, type, bytes] of refused) {
      const response = await send(token, { fileName, fileUrl: dataUrl(type, bytes) });
      assert.equal(response.status, 415, `${fileName} ${type}`);
    }
    assert.equal((await send(token, { fileName: 'x.pdf', fileUrl: 'https://example.com/x.pdf' })).status, 415, 'only the file itself, never a link');
    assert.equal((await send(token, { fileName: 'x.pdf' })).status, 400);
    assert.equal((await send(token, { fileName: 'x.pdf', fileUrl: dataUrl('application/pdf', pdf()), amountText: 'x'.repeat(33) })).status, 400);
    assert.deepEqual([(await rows('vendorUploads')).length, (await rows('documents')).length], before);
    // the four accepted kinds (small complete files, built here)
    const pngChunk = (chunkType: string, data: Buffer) => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(data.length, 0);
      return Buffer.concat([length, Buffer.from(chunkType, 'latin1'), data, Buffer.alloc(4)]);
    };
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      pngChunk('IHDR', Buffer.alloc(13)),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
    const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==', 'base64');
    const webpBody = Buffer.concat([Buffer.from('WEBPVP8 '), crypto.randomBytes(32)]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), webpBody]);
    webp.writeUInt32LE(webp.length - 8, 4);
    for (const [type, bytes] of [['image/png', png], ['image/jpeg', jpeg], ['image/webp', webp]] as const) {
      assert.equal((await send(token, { fileName: `scan.${type.split('/')[1]}`, fileUrl: dataUrl(type, bytes) })).status, 201, type);
    }
  });

  test('4: a file over 3 MB is a 413 and a body over 4.4 MB is a 413 (Vercel refuses 4.5 MB); nothing is kept', async () => {
    const { token } = await link();
    const before = (await rows('vendorUploads')).length;
    const overFile = Buffer.concat([pdf(), Buffer.alloc(VENDOR_UPLOAD_LIMITS.fileBytes + 1024, 0x20)]);
    const first = await send(token, { fileName: 'big.pdf', fileUrl: dataUrl('application/pdf', overFile) });
    assert.equal(first.status, 413);
    const overBody = Buffer.alloc(Math.ceil(VENDOR_UPLOAD_LIMITS.bodyBytes * 0.8), 0x20);
    const second = await send(token, { fileName: 'huge.pdf', fileUrl: dataUrl('application/pdf', overBody) });
    assert.equal(second.status, 413);
    assert.ok(VENDOR_UPLOAD_LIMITS.bodyBytes < 4.5 * 1024 * 1024, 'under the hosting limit');
    assert.ok(Math.ceil(VENDOR_UPLOAD_LIMITS.fileBytes / 3) * 4 + 4096 < VENDOR_UPLOAD_LIMITS.bodyBytes, 'a file at the limit fits the body');
    assert.equal((await rows('vendorUploads')).length, before);
  });

  test('a body is read only for a live link: a large body to an unknown link gets the plain 404', async () => {
    const response = await send(`vup_${crypto.randomBytes(32).toString('base64url')}`, { fileName: 'x.pdf', fileUrl: dataUrl('application/pdf', Buffer.alloc(3 * 1024 * 1024, 0x20)) });
    assert.equal(response.status, 404);
  });

  test('3: a long name keeps its extension when cut, so a refused extension cannot appear', async () => {
    assert.equal(safeUploadName(`${'x'.repeat(115)}.html.pdf`).endsWith('.pdf'), true);
    assert.equal(safeUploadName(`${'x'.repeat(115)}.html.pdf`).length, 120);
    assert.equal(safeUploadName('../../etc/a<b>.pdf'), 'a_b_.pdf');
    const { token } = await link();
    const response = await send(token, { fileName: `${'x'.repeat(115)}.html.pdf`, fileUrl: dataUrl('application/pdf', pdf()) });
    assert.equal(response.status, 201);
    const stored = (await rows('documents')).map(r => String(r.data.name)).find(name => name.startsWith('xxxxx'));
    assert.ok(stored?.endsWith('.pdf'), stored);
  });

  test('5: IPv6 clients share one per-IP count per /64', () => {
    assert.equal(clientKey('2001:db8:1:2:aaaa::1'), clientKey('2001:db8:1:2:bbbb:cccc:dddd:eeee'));
    assert.notEqual(clientKey('2001:db8:1:2::1'), clientKey('2001:db8:1:3::1'));
    assert.equal(clientKey('::ffff:203.0.113.9'), '203.0.113.9');
    assert.equal(clientKey('203.0.113.9'), '203.0.113.9');
    assert.equal(clientKey(undefined), 'unknown');
  });

  test('5: the 21st upload through one link in an hour and the 61st from one address are refused; so is the 51st pending item and the workspace\'s 200 MB', async () => {
    const perLink = await serve({ perIp: limiter('ip-big', 10_000), perLink: limiter('link-20', VENDOR_UPLOAD_LIMITS.perLinkPerHour) });
    const { token } = await link();
    for (let i = 0; i < VENDOR_UPLOAD_LIMITS.perLinkPerHour; i++) {
      assert.equal((await send(token, { fileName: `n${i}.pdf`, fileUrl: dataUrl('application/pdf', pdf()) }, perLink)).status, 201, `upload ${i + 1}`);
    }
    const blocked = await send(token, { fileName: 'n21.pdf', fileUrl: dataUrl('application/pdf', pdf()) }, perLink);
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get('retry-after')) > 0);

    const perIp = await serve({ perIp: limiter('ip-3', 3), perLink: limiter('link-big', 10_000) });
    for (let i = 0; i < 3; i++) assert.equal((await send(`vup_${crypto.randomBytes(32).toString('base64url')}`, {}, perIp)).status, 404);
    assert.equal((await send(`vup_${crypto.randomBytes(32).toString('base64url')}`, {}, perIp)).status, 429, 'guessing links counts too');

    // 50 pending items for one vendor: the 51st is refused, other vendors are not affected
    const busy = await link(FULL_VENDOR);
    const now = new Date().toISOString();
    for (let i = 0; i < VENDOR_UPLOAD_LIMITS.pendingPerVendor; i++) {
      await client.query('insert into public."vendorUploads" (id, data) values ($1, $2)', [`vu_fill_${suffix}_${i}`,
        { workspaceId: WS, vendorId: FULL_VENDOR, status: 'pending', sha256: `fill${i}`, size: 10, receivedAt: now, reference: `VU-FILL${i}` }]);
    }
    const full = await send(busy.token, { fileName: 'one-more.pdf', fileUrl: dataUrl('application/pdf', pdf()) });
    assert.equal(full.status, 429);
    assert.equal(((await full.json()) as { code: string }).code, 'INBOX_FULL');
    await client.query(`delete from public."vendorUploads" where id like $1`, [`vu_fill_${suffix}_%`]);

    // the workspace's pending files already hold almost 200 MB
    await client.query('insert into public."vendorUploads" (id, data) values ($1, $2)', [`vu_bytes_${suffix}`,
      { workspaceId: WS, vendorId: FULL_VENDOR, status: 'pending', sha256: 'bytes', size: VENDOR_UPLOAD_LIMITS.pendingBytesPerWorkspace - 10, receivedAt: now, reference: 'VU-BYTES' }]);
    const heavy = await send((await link()).token, { fileName: 'small.pdf', fileUrl: dataUrl('application/pdf', pdf()) });
    assert.equal(heavy.status, 429);
    await client.query('delete from public."vendorUploads" where id = $1', [`vu_bytes_${suffix}`]);
  });

  test('6: the same file twice from the same vendor is one row with the same reference', async () => {
    const { token } = await link();
    const file = dataUrl('application/pdf', pdf('same-file'));
    const first = await send(token, { fileName: 'a.pdf', fileUrl: file });
    const before = [(await rows('vendorUploads')).length, (await rows('documents')).length];
    const second = await send((await link()).token, { fileName: 'a-again.pdf', fileUrl: file });
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(((await second.json()) as { reference: string }).reference, ((await first.json()) as { reference: string }).reference);
    assert.deepEqual([(await rows('vendorUploads')).length, (await rows('documents')).length], before);
  });

  test('10: no token in any table, audit row or log line', async () => {
    const lines: string[] = [];
    const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
    const originals = methods.map(m => console[m]);
    const stdout = process.stdout.write.bind(process.stdout);
    methods.forEach(m => { console[m] = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); }; });
    process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      lines.push(String(chunk));
      return (stdout as (c: string | Uint8Array, ...r: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stdout.write;
    try {
      const { token } = await link();
      await send(token, { fileName: 'logged.pdf', fileUrl: dataUrl('application/pdf', pdf()) });
      await send(token, { fileName: 'bad.html', fileUrl: dataUrl('text/html', Buffer.from('<html>')) });
      await send(token, '{not json');
    } finally {
      methods.forEach((m, i) => { console[m] = originals[i]; });
      process.stdout.write = stdout;
    }
    for (const token of tokens) {
      assert.ok(!lines.some(line => line.includes(token.slice(4))), 'a log line holds a token');
    }
    const tables = (await client.query<{ table_name: string }>(
      `select c.table_name from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
        where c.table_schema = 'public' and c.column_name = 'data' and t.table_type = 'BASE TABLE'`)).rows.map(r => r.table_name);
    for (const token of tokens) {
      for (const table of tables) {
        const hits = await client.query(`select id from public."${table}" where data::text like $1`, [`%${token.slice(4)}%`]);
        assert.equal(hits.rowCount, 0, `${table} holds a token`);
      }
      const hash = hashVendorToken(token);
      const elsewhere = await client.query(`select id from public."auditLogs" where data::text like $1`, [`%${hash}%`]);
      assert.equal(elsewhere.rowCount, 0, 'the audit holds a full hash');
    }
  });

  test('11: a vendor portal upload over the workspace storage cap refuses without exposing usage or billing details', async () => {
    await client.query(`update public.workspaces set data = jsonb_set(data, '{maxStorageMb}', '0.00005'::jsonb) where id = $1`, [WS]);
    try {
      const before = await rows('vendorUploads');
      const response = await send((await link()).token, { fileName: 'over-cap.pdf', fileUrl: dataUrl('application/pdf', pdf()) });
      assert.equal(response.status, 402);
      const answer = await response.json() as { code: string; message: string };
      assert.equal(answer.code, 'STORAGE_CAPACITY_EXCEEDED');
      assert.doesNotMatch(answer.message, /MB|storage limit|Upgrade|Settings|Billing/i);
      assert.equal((await rows('vendorUploads')).length, before.length, 'no upload row is saved when the storage cap refuses it');
    } finally {
      await client.query(`update public.workspaces set data = data - 'maxStorageMb' where id = $1`, [WS]);
    }
  });
});
