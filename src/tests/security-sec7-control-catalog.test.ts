import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { restoreEnv, saveEnv, setTestEnv, type Db } from './helpers/secHarness';
import { setCredit } from './helpers/creditFixtures';
import { getDb } from '../server/db/firestore';

/**
 * SEC-7 batches 1-3 of docs/security/control-catalog.json, assessed against the tests that pin
 * them: batch 1 the fourteen `Financial logic` controls (DEF-096…106, 153, 165 — all PASS), batch
 * 2 the `Identity & session`, `Authorization` and `Files & content` categories (26 PASS, 3 FAIL —
 * DEF-078 Cache-Control on authenticated PDF bytes P0 with the pinned LF-04 finding as its
 * tracking record; DEF-043 revoked-session tokens usable until expiry P1; DEF-079 no
 * quarantine/AV scan of stored attachments P1 — and 5 NOT_APPLICABLE session/cookie/OAuth
 * surfaces owned by Supabase GoTrue or absent), batch 3 the `Input & parsing`, `Injection` and
 * `HTTP & network` categories (30 PASS, 1 FAIL — DEF-033 no Cache-Control on document bytes, the
 * LF-04 root cause shared with DEF-078, P1 — and 2 NOT_APPLICABLE: no shared cache exists, no
 * server WebSocket; Supabase realtime is RLS-owned), batch 4 the `Supply chain` category
 * (9 PASS, 4 FAIL — DEF-116 no artifact attestation P2, DEF-117 no trusted-extension allowlist
 * P2, DEF-118 main is not branch-protected P1, DEF-158 no KEV/exploitation triage P2 — and 1
 * NOT_APPLICABLE: no release/publish pipeline exists). The catalog carries
 * the per-control evidence (status, priority re-ranked so only a FAILING control is P0, the
 * proving files); this suite keeps it honest: an assessed control's evidence tests must exist,
 * statusCounts must match the actual distribution, a PASS must never stay P0, and the unassessed
 * remainder must stay honestly NOT_ASSESSED rather than silently rewritten.
 *
 * The one control whose guard had no live pin — DEF-106 (settlement bounds): applying more than
 * the credit still holds — is pinned here over real HTTP (400 refusal, credit note and invoice
 * untouched), next to the existing settlement facts in credits.test.ts.
 */

interface CatalogControl {
  id: string;
  category: string;
  weakness: string;
  requirement: string;
  proposedPriority?: string;
  status: string;
  priority?: string | null;
  assessedAt?: string;
  assessedBy?: string;
  evidence?: string | null;
  evidenceTests?: string[];
  trackingIssue?: string | null;
  notApplicableReason?: string | null;
}

const CATALOG_PATH = 'docs/security/control-catalog.json';

/** Batch 1 (Financial logic): every control assessed PASS. */
const BATCH1_IDS = ['DEF-096', 'DEF-097', 'DEF-098', 'DEF-099', 'DEF-100', 'DEF-101', 'DEF-102', 'DEF-103', 'DEF-104', 'DEF-105', 'DEF-106', 'DEF-107', 'DEF-153', 'DEF-165'];

/** Batch 2 (Identity & session, Authorization, Files & content): expected status per control. */
const BATCH2_EXPECTED: Record<string, 'PASS' | 'FAIL' | 'NOT_APPLICABLE'> = {
  'DEF-040': 'PASS', 'DEF-041': 'PASS', 'DEF-042': 'NOT_APPLICABLE', 'DEF-043': 'FAIL', 'DEF-044': 'NOT_APPLICABLE',
  'DEF-045': 'NOT_APPLICABLE', 'DEF-046': 'PASS', 'DEF-047': 'PASS', 'DEF-048': 'NOT_APPLICABLE', 'DEF-049': 'PASS',
  'DEF-050': 'PASS', 'DEF-152': 'PASS', 'DEF-154': 'NOT_APPLICABLE',
  'DEF-051': 'PASS', 'DEF-052': 'PASS', 'DEF-053': 'PASS', 'DEF-054': 'PASS', 'DEF-055': 'PASS', 'DEF-056': 'PASS',
  'DEF-057': 'PASS', 'DEF-058': 'PASS', 'DEF-059': 'PASS', 'DEF-060': 'PASS',
  'DEF-070': 'PASS', 'DEF-071': 'PASS', 'DEF-072': 'PASS', 'DEF-073': 'PASS', 'DEF-074': 'PASS', 'DEF-075': 'PASS',
  'DEF-076': 'PASS', 'DEF-077': 'PASS', 'DEF-078': 'FAIL', 'DEF-079': 'FAIL', 'DEF-155': 'PASS',
};

/** Batch 3 (Input & parsing, Injection, HTTP & network): expected status per control. */
const BATCH3_EXPECTED: Record<string, 'PASS' | 'FAIL' | 'NOT_APPLICABLE'> = {
  'DEF-001': 'PASS', 'DEF-002': 'PASS', 'DEF-003': 'PASS', 'DEF-004': 'PASS', 'DEF-005': 'PASS',
  'DEF-006': 'PASS', 'DEF-007': 'PASS', 'DEF-008': 'PASS', 'DEF-009': 'PASS', 'DEF-010': 'PASS',
  'DEF-011': 'PASS', 'DEF-012': 'PASS', 'DEF-013': 'PASS', 'DEF-014': 'PASS', 'DEF-015': 'PASS',
  'DEF-016': 'PASS', 'DEF-017': 'PASS', 'DEF-018': 'PASS', 'DEF-019': 'PASS', 'DEF-020': 'PASS',
  'DEF-027': 'PASS', 'DEF-028': 'PASS', 'DEF-029': 'PASS', 'DEF-030': 'PASS', 'DEF-031': 'PASS',
  'DEF-032': 'PASS', 'DEF-033': 'FAIL', 'DEF-034': 'NOT_APPLICABLE', 'DEF-035': 'PASS', 'DEF-036': 'PASS',
  'DEF-037': 'PASS', 'DEF-038': 'NOT_APPLICABLE', 'DEF-039': 'PASS',
};

/** Batch 4 (Supply chain): expected status per control. */
const BATCH4_EXPECTED: Record<string, 'PASS' | 'FAIL' | 'NOT_APPLICABLE'> = {
  'DEF-108': 'PASS', 'DEF-109': 'PASS', 'DEF-110': 'PASS', 'DEF-111': 'PASS', 'DEF-112': 'PASS',
  'DEF-113': 'PASS', 'DEF-114': 'PASS', 'DEF-115': 'NOT_APPLICABLE', 'DEF-116': 'FAIL', 'DEF-117': 'FAIL',
  'DEF-118': 'FAIL', 'DEF-119': 'PASS', 'DEF-157': 'PASS', 'DEF-158': 'FAIL',
};

const evidenceFileExists = (test: string): boolean => {
  try {
    readFileSync(test);
    return true;
  } catch {
    return false;
  }
};

describe('SEC-7 batch 1: the Financial-logic controls are assessed and their evidence is real', () => {
  const catalog = JSON.parse(readFileSync(CATALOG_PATH, 'utf8')) as { statusCounts: Record<string, number>; controls: CatalogControl[] };

  it('every batch-1 control is assessed PASS with evidence whose tests exist on disk', () => {
    const byId = new Map(catalog.controls.map(c => [c.id, c]));
    for (const id of BATCH1_IDS) {
      const c = byId.get(id);
      assert.ok(c, `${id} exists in the catalog`);
      assert.equal(c.status, 'PASS', `${id} is assessed (found: ${c.status})`);
      assert.equal(c.priority, 'P2', `${id} re-ranked: a PASS is not P0 (only a FAIL is)`);
      assert.ok(c.assessedAt && c.assessedBy, `${id} records when and by whom it was assessed`);
      assert.ok(c.evidence && c.evidence.length > 40, `${id} carries prose evidence`);
      assert.ok(Array.isArray(c.evidenceTests) && c.evidenceTests.length > 0, `${id} names the tests that pin it`);
      for (const test of c.evidenceTests!) {
        assert.ok(evidenceFileExists(test), `${id}: evidence test file missing: ${test}`);
      }
    }
  });

  it('every batch-2 control matches its assessed status with the right evidence shape', () => {
    const byId = new Map(catalog.controls.map(c => [c.id, c]));
    for (const [id, expected] of Object.entries(BATCH2_EXPECTED)) {
      const c = byId.get(id);
      assert.ok(c, `${id} exists in the catalog`);
      assert.equal(c.status, expected, `${id} is assessed ${expected} (found: ${c.status})`);
      assert.ok(c.assessedAt && c.assessedBy, `${id} records when and by whom it was assessed`);
      if (expected === 'PASS') {
        assert.equal(c.priority, 'P2', `${id}: a PASS re-ranks below P0`);
        assert.ok(c.evidence && c.evidence.length > 40, `${id} carries prose evidence`);
        assert.ok(Array.isArray(c.evidenceTests) && c.evidenceTests.length > 0, `${id} names the tests that pin it`);
        for (const test of c.evidenceTests!) {
          assert.ok(evidenceFileExists(test), `${id}: evidence test file missing: ${test}`);
        }
      } else if (expected === 'FAIL') {
        assert.ok(c.priority === 'P0' || c.priority === 'P1', `${id}: a FAIL carries P0 (direct reachability) or P1 (contained blast radius) — and only a FAIL may be P0`);
        assert.ok(c.trackingIssue && c.trackingIssue.length > 20, `${id}: a FAIL carries its tracking record`);
        assert.ok(c.evidence && c.evidence.length > 40, `${id} carries prose evidence`);
        assert.ok(Array.isArray(c.evidenceTests) && c.evidenceTests.length > 0, `${id} names the test that pins the gap`);
        for (const test of c.evidenceTests!) {
          assert.ok(evidenceFileExists(test), `${id}: evidence test file missing: ${test}`);
        }
      } else {
        assert.equal(c.evidence ?? null, null, `${id}: NOT_APPLICABLE carries no evidence`);
        assert.ok(c.notApplicableReason && c.notApplicableReason.length > 40, `${id}: NOT_APPLICABLE states the reason`);
      }
    }
  });

  it('every batch-4 control matches its assessed status with the right evidence shape', () => {
    const byId = new Map(catalog.controls.map(c => [c.id, c]));
    for (const [id, expected] of Object.entries(BATCH4_EXPECTED)) {
      const c = byId.get(id);
      assert.ok(c, `${id} exists in the catalog`);
      assert.equal(c.status, expected, `${id} is assessed ${expected} (found: ${c.status})`);
      assert.ok(c.assessedAt && c.assessedBy, `${id} records when and by whom it was assessed`);
      if (expected === 'PASS') {
        assert.equal(c.priority, 'P2', `${id}: a PASS re-ranks below P0`);
        assert.ok(c.evidence && c.evidence.length > 40, `${id} carries prose evidence`);
        assert.ok(Array.isArray(c.evidenceTests) && c.evidenceTests.length > 0, `${id} names the tests that pin it`);
        for (const test of c.evidenceTests!) {
          assert.ok(evidenceFileExists(test), `${id}: evidence test file missing: ${test}`);
        }
      } else if (expected === 'FAIL') {
        assert.ok(c.priority === 'P0' || c.priority === 'P1' || c.priority === 'P2', `${id}: a FAIL carries P0/P1/P2 — and only a FAIL may be P0`);
        assert.ok(c.trackingIssue && c.trackingIssue.length > 20, `${id}: a FAIL carries its tracking record`);
        assert.ok(c.evidence && c.evidence.length > 40, `${id} carries prose evidence`);
        assert.ok(Array.isArray(c.evidenceTests) && c.evidenceTests.length > 0, `${id} names the test that pins the gap`);
        for (const test of c.evidenceTests!) {
          assert.ok(evidenceFileExists(test), `${id}: evidence test file missing: ${test}`);
        }
      } else {
        assert.equal(c.evidence ?? null, null, `${id}: NOT_APPLICABLE carries no evidence`);
        assert.ok(c.notApplicableReason && c.notApplicableReason.length > 40, `${id}: NOT_APPLICABLE states the reason`);
      }
    }
  });

  it('every batch-3 control matches its assessed status with the right evidence shape', () => {
    const byId = new Map(catalog.controls.map(c => [c.id, c]));
    for (const [id, expected] of Object.entries(BATCH3_EXPECTED)) {
      const c = byId.get(id);
      assert.ok(c, `${id} exists in the catalog`);
      assert.equal(c.status, expected, `${id} is assessed ${expected} (found: ${c.status})`);
      assert.ok(c.assessedAt && c.assessedBy, `${id} records when and by whom it was assessed`);
      if (expected === 'PASS') {
        assert.equal(c.priority, 'P2', `${id}: a PASS re-ranks below P0`);
        assert.ok(c.evidence && c.evidence.length > 40, `${id} carries prose evidence`);
        assert.ok(Array.isArray(c.evidenceTests) && c.evidenceTests.length > 0, `${id} names the tests that pin it`);
        for (const test of c.evidenceTests!) {
          assert.ok(evidenceFileExists(test), `${id}: evidence test file missing: ${test}`);
        }
      } else if (expected === 'FAIL') {
        assert.ok(c.priority === 'P0' || c.priority === 'P1', `${id}: a FAIL carries P0 or P1 — and only a FAIL may be P0`);
        assert.ok(c.trackingIssue && c.trackingIssue.length > 20, `${id}: a FAIL carries its tracking record`);
        assert.ok(c.evidence && c.evidence.length > 40, `${id} carries prose evidence`);
        assert.ok(Array.isArray(c.evidenceTests) && c.evidenceTests.length > 0, `${id} names the test that pins the gap`);
        for (const test of c.evidenceTests!) {
          assert.ok(evidenceFileExists(test), `${id}: evidence test file missing: ${test}`);
        }
      } else {
        assert.equal(c.evidence ?? null, null, `${id}: NOT_APPLICABLE carries no evidence`);
        assert.ok(c.notApplicableReason && c.notApplicableReason.length > 40, `${id}: NOT_APPLICABLE states the reason`);
      }
    }
  });

  it('statusCounts matches the actual distribution of control statuses', () => {
    const actual: Record<string, number> = {};
    for (const c of catalog.controls) actual[c.status] = (actual[c.status] || 0) + 1;
    assert.deepEqual(catalog.statusCounts, actual);
  });

  it('only a FAILING control may be P0, and the unassessed remainder stays honestly NOT_ASSESSED', () => {
    for (const c of catalog.controls) {
      if (c.priority === 'P0') assert.equal(c.status, 'FAIL', `${c.id}: P0 is reserved for FAILING controls`);
      if (c.status === 'NOT_ASSESSED') {
        assert.equal(c.evidence ?? null, null, `${c.id}: an unassessed control carries no evidence`);
        assert.equal(c.priority ?? null, null, `${c.id}: an unassessed control has no re-ranked priority`);
      }
    }
    const unassessed = catalog.controls.filter(c => c.status === 'NOT_ASSESSED');
    assert.equal(unassessed.length, 70, 'batches 5+ are still pending assessment, not silently marked');
    assert.equal(catalog.controls.length, 165);
  });
});

describe('SEC-7 DEF-106: settlement bounds refuse an over-application (needs LF_TEST_DATABASE_URL)', { skip: process.env.LF_TEST_DATABASE_URL ? false : 'needs LF_TEST_DATABASE_URL' }, () => {
  const tag = crypto.randomBytes(4).toString('hex');
  const ws = `ws_s7_${tag}`;
  let savedEnv: Record<string, string | undefined> = {};
  let server: Server | undefined;
  let db: Db;

  const base = () => `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  const call = (path: string, body: unknown, uid = 'owner1') =>
    fetch(`${base()}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': uid }, body: JSON.stringify({ workspaceId: ws, ...body as Record<string, unknown> }) });

  before(async () => {
    savedEnv = saveEnv();
    setTestEnv('s7');
    db = getDb();
    const now = new Date().toISOString();
    await db.collection('workspaces').doc(ws).set({ id: ws, uid: 'owner1', name: 'SEC7', ownerUid: 'owner1', currency: 'USD', baseCurrency: 'USD', members: ['owner1'], roles: { owner1: 'owner' }, createdAt: now });
    const account = (n: string, data: Record<string, unknown>) => db.collection('chartAccounts').doc(`${ws}_${n}`).set({ id: `${ws}_${n}`, workspaceId: ws, ...data, createdAt: now });
    await account('cash', { name: 'Checking', type: 'asset', category: 'Cash', code: '1000', currency: 'USD', status: 'active', isActive: true, balanceCents: 0 });
    await account('ar', { name: 'Accounts Receivable', type: 'asset', category: 'Receivables', code: '1100', currency: 'USD', status: 'active', isActive: true, balanceCents: 0 });
    // setCredit also writes the issuance entry, exactly as issuing the credit does — the guard
    // under test is the amount bound, not the has-a-book-entry precondition (that one is #646's).
    await setCredit(db, 'creditNotes', `${ws}_cn`, { id: `${ws}_cn`, workspaceId: ws, customerId: 'c1', customerName: 'Acme', number: 'CN-SEC7', amountCents: 30000, remainingCents: 30000, date: '2026-06-01', status: 'open', currency: 'USD', createdAt: now });
    await db.collection('invoices').doc(`${ws}_inv`).set({ id: `${ws}_inv`, workspaceId: ws, customerId: 'c1', number: 'INV-SEC7', amountCents: 60000, amountPaidCents: 0, status: 'sent', dueDate: '2026-07-01', currency: 'USD', createdAt: now });
    // The minimal mount, like credits.test.ts: the payment router with a test identity, so the
    // suite exercises the settlement guard itself (the full app's auth is pinned elsewhere).
    const express = (await import('express')).default;
    const { paymentRouter } = await import('../server/routes/paymentRoutes');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { uid: string } }).user = { uid: String(req.header('x-test-uid')) }; next(); });
    app.use('/api/v1/payments', paymentRouter);
    server = app.listen(0);
  });

  after(async () => {
    if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
    if (db) {
      for (const table of ['transactions', 'creditNotes', 'invoices', 'chartAccounts', 'auditLogs', 'outboxEvents', 'workspaces']) {
        await db.pool.query(`delete from public."${table}" where workspace_id = $1 or id = $1`, [ws]);
      }
    }
    restoreEnv(savedEnv);
  });

  it('applying more than the credit holds is refused; credit, invoice and ledger stay untouched', async () => {
    const res = await call('/api/v1/payments/credits/apply', { kind: 'customer', creditId: `${ws}_cn`, documentId: `${ws}_inv`, amountCents: 99999, date: '2026-06-30' });
    assert.equal(res.status, 400, `an over-application must be refused 400 with the remaining bound, got ${res.status}`);
    const body = await res.text();
    assert.match(body, /Only 30000 cents are left/, 'the refusal states the exact remaining bound');

    const cn = (await db.collection('creditNotes').doc(`${ws}_cn`).get()).data();
    assert.equal(cn?.remainingCents, 30000, 'the credit is untouched');
    assert.equal(cn?.status, 'open', 'the credit is still open');
    const inv = (await db.collection('invoices').doc(`${ws}_inv`).get()).data();
    assert.equal(inv?.amountPaidCents, 0, 'the invoice is untouched');
    assert.equal(inv?.status, 'sent', 'the invoice did not settle');
    const tx = await db.collection('transactions').where('workspaceId', '==', ws).get();
    assert.equal(tx.docs.filter(d => !String(d.id).endsWith('_posting')).length, 0, 'no ledger entry was written');

    // The exact remaining amount still applies (the positive control): a 300.00 credit against a
    // 600.00 invoice settles exactly 300.00 of it and zeroes the credit.
    const ok = await call('/api/v1/payments/credits/apply', { kind: 'customer', creditId: `${ws}_cn`, documentId: `${ws}_inv`, amountCents: 30000, date: '2026-06-30' });
    assert.equal(ok.status, 200, `the exact application succeeds, got ${ok.status}: ${await ok.text()}`);
    const invAfter = (await db.collection('invoices').doc(`${ws}_inv`).get()).data();
    assert.equal(invAfter?.amountPaidCents, 30000, 'the invoice records exactly what the credit settled');
    const cnAfter = (await db.collection('creditNotes').doc(`${ws}_cn`).get()).data();
    assert.equal(cnAfter?.remainingCents, 0, 'the credit accounting is exact');
  });
});
