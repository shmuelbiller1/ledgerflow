/**
 * C-56 (AI #2's note, 2 Dec): the facts of the books and of label values are saved by the server, which stamps
 * who verified a fact and when. By hand, in a Los Angeles workspace at 03:00 UTC on 21 Oct (still the 20th there):
 * - the accountant saves "legalForm llc, certificate of formation, verify": stored verifiedBy acct-1, verifiedAt 2026-10-20;
 * - a "verifiedBy: mallory, verifiedAt 1999-01-01" sent by the browser is dropped: that fact stays declared;
 * - saved again unchanged by the owner (no verify): it keeps the accountant's stamp;
 * - its reference edited: the stamp is gone, the fact is declared again until someone verifies it;
 * - "verify" on a declared fact, an unknown attribute, a bad date: refused with the reason;
 * - a bookkeeper: refused; every save writes one audit line.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { factSourcesProblem, stampFactSources } from '../lib/rules/factSourcesSave';
import { composeFacts, isVerified, type FactSources } from '../lib/rules/facts';

const llc = (evidence: Record<string, unknown>) => ({ attribute: 'legalForm', value: 'llc', evidence: { kind: 'document', ref: 'Certificate of formation', ...evidence } });

describe('C-56: the check', () => {
  test('what can be saved, and the reason when it cannot', () => {
    assert.equal(factSourcesProblem({ books: [llc({ verify: true })], labels: { 'world:tx': [{ attribute: 'state', value: 'TX', validFrom: '2026-01-01' }] } }), null);
    assert.equal(factSourcesProblem({}), null, 'no facts at all');
    assert.match(String(factSourcesProblem([])), /\{ books, labels \}/);
    assert.match(String(factSourcesProblem({ books: [], extra: 1 })), /Unknown part of the facts: extra/);
    assert.match(String(factSourcesProblem({ books: [{ attribute: 'shoeSize', value: '9' }] })), /unknown attribute "shoeSize"/);
    assert.match(String(factSourcesProblem({ books: [{ attribute: 'legalForm', value: ' ' }] })), /legalForm needs a value/);
    assert.match(String(factSourcesProblem({ books: [{ attribute: 'state', value: 'TX', validFrom: '1/1/2026' }] })), /validFrom is a date/);
    for (const day of ['2026-02-31', '2026-13-01', '2025-02-29']) assert.match(String(factSourcesProblem({ books: [{ attribute: 'state', value: 'TX', validTo: day }] })), /validTo is a date/, `${day} is no day`);
    assert.match(String(factSourcesProblem({ books: [{ attribute: 'state', value: 'TX', validFrom: '2026-02-01', validTo: '2026-01-01' }] })), /validFrom is after validTo/);
    assert.match(String(factSourcesProblem({ books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'declared', verify: true } }] })), /a declared fact cannot be verified/);
    assert.match(String(factSourcesProblem({ books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'rumour' } }] })), /evidence is declared, a document/);
    assert.match(String(factSourcesProblem({ labels: { 'no colon': [] } })), /not a label value key/);
    // label IDs as the dimension commands accept them: any script, up to 120 characters each (Codex on #1142)
    assert.equal(factSourcesProblem({ labels: { 'world:חברה': [{ attribute: 'country', value: 'IL' }], [`${'d'.repeat(120)}:x`]: [] } }), null);
    assert.match(String(factSourcesProblem({ labels: { [`${'d'.repeat(121)}:x`]: [] } })), /not a label value key/);
    assert.match(String(factSourcesProblem({ labels: { 'world:a/b': [] } })), /not a label value key/);
    // a list where a word belongs is refused, never read as the word (Codex on #1142)
    assert.match(String(factSourcesProblem({ books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: ['declared'], verify: true } }] })), /evidence is declared, a document/);
    assert.match(String(factSourcesProblem({ books: [{ attribute: ['registration'], value: 'x' }] })), /unknown attribute/);
  });

  test("the stamp is the server's: asked for, kept while unchanged, dropped when edited, never taken from the browser", () => {
    const first = stampFactSources({ books: [llc({ verify: true }), llc({ verifiedBy: 'mallory', verifiedAt: '1999-01-01', ref: 'Operating agreement' })] } as FactSources, undefined, 'acct-1', '2026-10-20');
    assert.deepEqual(first.facts.books, [
      { attribute: 'legalForm', value: 'llc', evidence: { kind: 'document', ref: 'Certificate of formation', verifiedBy: 'acct-1', verifiedAt: '2026-10-20' } },
      { attribute: 'legalForm', value: 'llc', evidence: { kind: 'document', ref: 'Operating agreement' } },
    ]);
    assert.equal(first.verified, 1);
    const again = stampFactSources({ books: [llc({})] } as FactSources, first.facts, 'owner-1', '2026-11-01');
    assert.deepEqual(again.facts.books?.[0].evidence, { kind: 'document', ref: 'Certificate of formation', verifiedBy: 'acct-1', verifiedAt: '2026-10-20' });
    const edited = stampFactSources({ books: [llc({ ref: 'Certificate of formation (amended)' })] } as FactSources, first.facts, 'owner-1', '2026-11-01');
    assert.deepEqual(edited.facts.books?.[0].evidence, { kind: 'document', ref: 'Certificate of formation (amended)' });
    assert.equal(isVerified(edited.facts.books![0]), false, 'an edited fact is declared until checked again');
    // the stored facts compose like any others, verified where stamped
    const composed = composeFacts(again.facts, {}, [], '2026-11-01');
    assert.deepEqual([composed.facts.legalForm?.values, composed.facts.legalForm?.verified], [['llc'], true]);
  });
});

describe('C-56: saving through the server (database)', { skip: !process.env.LF_TEST_DATABASE_URL && 'LF_TEST_DATABASE_URL not set' }, () => {
  const ws = `ws_c56_${crypto.randomBytes(4).toString('hex')}`;
  let server: Server;
  let base = '';
  let db: import('../server/db/pgFirestore').Firestore;
  const put = async (uid: string, body: unknown, key?: string) => {
    const res = await fetch(`${base}/api/v1/workspaces/${ws}/facts`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-test-uid': uid, ...(key ? { 'Idempotency-Key': key } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };
  const stored = async () => (await db.collection('workspaces').doc(ws).get()).data()?.factSources as FactSources | undefined;
  before(async () => {
    process.env.DATABASE_URL = process.env.LF_TEST_DATABASE_URL;
    const express = (await import('express')).default;
    const { workspaceRouter } = await import('../server/routes/workspaceRoutes');
    const { getDb } = await import('../server/db/firestore');
    db = getDb();
    await db.collection('workspaces').doc(ws).set({ currency: 'USD', uid: 'owner-1', name: 'Facts', timezone: 'America/Los_Angeles', members: ['owner-1', 'acct-1', 'book-1'], roles: { 'acct-1': 'accountant', 'book-1': 'bookkeeper' } });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string; email: string } }).user = { uid: String(req.header('x-test-uid')), email: 'x@example.test' }; next(); });
    app.use('/api/v1/workspaces', workspaceRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server?.close();
    for (const table of ['auditLogs', 'workspaces']) await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
    await db.terminate();
  });

  test('owners and accountants save; the server stamps the verification; refusals say why; audited', async () => {
    assert.equal((await put('book-1', { facts: { books: [llc({})] } })).status, 403);
    const declared = await put('owner-1', { facts: { books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'declared', verify: true } }] } });
    assert.equal(declared.status, 400);
    assert.match(String(declared.body.message), /a declared fact cannot be verified/);

    const saved = await put('acct-1', { facts: { books: [llc({ verify: true })], labels: { 'world:tx': [{ attribute: 'state', value: 'TX' }] } } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const first = await stored();
    // stamped with the caller and the workspace's own day (Los Angeles), whatever the clock's UTC date is
    assert.equal(first?.books?.[0].evidence?.verifiedBy, 'acct-1');
    assert.match(String(first?.books?.[0].evidence?.verifiedAt), /^\d{4}-\d{2}-\d{2}$/);
    assert.deepEqual(first?.labels, { 'world:tx': [{ attribute: 'state', value: 'TX' }] });

    // a forged stamp is dropped; the unchanged verified fact keeps the accountant's stamp
    assert.equal((await put('owner-1', { facts: { books: [llc({}), { attribute: 'exemptStatus', value: 'recognized_exempt', evidence: { kind: 'authority', ref: 'IRS letter', verifiedBy: 'mallory', verifiedAt: '1999-01-01' } }] } })).status, 200);
    const second = await stored();
    assert.deepEqual(second?.books?.[0].evidence, first?.books?.[0].evidence);
    assert.deepEqual(second?.books?.[1].evidence, { kind: 'authority', ref: 'IRS letter' });
    assert.equal(second?.labels, undefined, 'the list is replaced whole');

    const audit = await db.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id = $1 and data->>'action' = 'FACT_SOURCES_SET'`, [ws]);
    assert.equal(audit.rows[0].n, 2);
  });

  test('one transaction: a retried save is a replay, with the facts and one audit line written once', async () => {
    const count = async () => (await db.pool.query(`select count(*)::int as n from public."auditLogs" where workspace_id = $1 and data->>'action' = 'FACT_SOURCES_SET'`, [ws])).rows[0].n as number;
    const before = await count();
    const key = `c56-retry-${crypto.randomBytes(6).toString('hex')}`;
    const body = { facts: { books: [{ attribute: 'state', value: 'FL' }] } };
    const first = await put('owner-1', body, key);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const again = await put('owner-1', body, key);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(await count(), before + 1, 'the retry wrote no second audit line');
    assert.deepEqual((await stored())?.books, [{ attribute: 'state', value: 'FL' }]);
    assert.equal((await put('owner-1', { facts: { books: [{ attribute: 'state', value: 'TX' }] } }, key)).status, 409, 'the same key for a different save is refused');
    assert.deepEqual((await stored())?.books, [{ attribute: 'state', value: 'FL' }]);
  });
});
