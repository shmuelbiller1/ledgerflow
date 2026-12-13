/**
 * #1319 Trust (line 89): the audit hash chain is shown as tamper evidence, never as proof the trail is complete, and
 * never as "verified" when nothing was checked: the shared wording (`describeAuditChain`), the lender certificate,
 * and Settings → Security → Audit evidence pack (the browser's capped list versus the server's full check).
 */
import './helpers/dom';
import test, { afterEach, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AUDIT_CHAIN_LIMITS, chainAuditEntries, describeAuditChain, verifyAuditHashChain } from '../lib/auditHashChain';
import { buildLenderReadyPackage } from '../lib/lenderReadyPackage';
import AuditEvidencePackPanel from '../components/platform/settings/AuditEvidencePackPanel';
import AuditTrail from '../components/forensics/AuditTrail';
import { getSupabase } from '../lib/db/client';
import { useLedgerStore } from '../stores/useLedgerStore';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';

const chain = (n: number) => chainAuditEntries(Array.from({ length: n }, (_, i) => ({
  id: `a${i + 1}`, workspaceId: 'component-workspace', uid: 'test-user', action: 'post', entityType: 'transaction', entityId: `t${i + 1}`, details: {},
  timestamp: `2026-10-0${i + 1}T12:00:00.000Z`,
})));

describe('describeAuditChain', () => {
  test('an empty log and a log with only pre-chain records are not called verified', () => {
    const empty = describeAuditChain(verifyAuditHashChain([]), 'all-records');
    assert.equal(empty.state, 'no-chained-records');
    assert.match(empty.headline, /No hash-chained audit records in this workspace, so there is nothing to verify\.$/);
    const legacy = describeAuditChain(verifyAuditHashChain([{ id: 'old1' }, { id: 'old2' }]), 'loaded-window');
    assert.equal(legacy.state, 'no-chained-records');
    assert.match(legacy.headline, /loaded in this browser.*\(2 older records from before chaining\)/);
  });

  test('an intact chain says how many records and where, and never claims completeness', () => {
    const intact = describeAuditChain(verifyAuditHashChain(chain(3)), 'all-records');
    assert.equal(intact.state, 'intact');
    assert.equal(intact.headline, 'No tampering found in the 3 hash-chained audit records in this workspace.');
    assert.doesNotMatch(intact.headline + intact.limits, /verified intact|proves|complete trail/i);
    assert.match(intact.limits, /removed from the start or the end, or a whole log removed, still pass/);
    // the limits are true of the verifier: slices from either end and an empty log pass
    const records = chain(4);
    assert.equal(verifyAuditHashChain(records.slice(1)).valid, true);
    assert.equal(verifyAuditHashChain(records.slice(0, 3)).valid, true);
    assert.equal(verifyAuditHashChain([records[0], records[2]]).valid, false);
  });

  test('a broken chain names the reason; the browser window asks for the full check instead of crying tamper', () => {
    const records = chain(3);
    const edited = verifyAuditHashChain([records[0], { ...records[1], action: 'edited' }, records[2]]);
    const full = describeAuditChain(edited, 'all-records');
    assert.equal(full.state, 'broken');
    assert.match(full.headline, /^The audit chain does not verify: Tampered payload at seq 2/);
    const windowed = describeAuditChain(edited, 'loaded-window');
    assert.match(windowed.headline, /loaded in this browser do not verify: .*Run the full check to confirm\.$/);
  });
});

describe('the lender certificate', () => {
  const base = {
    workspace: { id: 'ws1', name: 'Acme', currency: 'USD' },
    period: { from: '2026-10-01', to: '2026-10-31' },
    generatedAt: '2026-10-31T23:59:59',
    accounts: [], transactions: [], invoices: [], bills: [],
  };
  const certificate = (auditLogs: Parameters<typeof buildLenderReadyPackage>[0]['auditLogs']) =>
    buildLenderReadyPackage({ ...base, auditLogs }).files.find(f => f.name === '00-INTEGRITY-CERTIFICATE.txt')!.text;

  test('no chained records: not checked, no head hash, not "verified intact"', () => {
    const text = certificate([]);
    assert.match(text, /Audit Trail Hash-Chain Status: +NOT CHECKED \(no hash-chained records in this package\)/);
    assert.match(text, /Audit Trail Head Hash: +\(none: no chained records\)/);
    assert.doesNotMatch(text, /VERIFIED INTACT/);
  });

  test('chained records: the count checked, the head hash and the scope of the claim', () => {
    const records = chain(2);
    const text = certificate(records);
    assert.match(text, /Audit Trail Hash-Chain Status: +NO TAMPERING FOUND IN THE 2 CHAINED RECORDS PRESENT/);
    assert.match(text, new RegExp(`Audit Trail Head Hash: +${records[1].entryHash}`));
    assert.match(text, /Chained Audit Entries Checked: +2 \(legacy pre-chain: 0\)/);
    assert.ok(text.includes(`Hash-Chain Scope:                              ${AUDIT_CHAIN_LIMITS}`));
  });

  test('a broken chain is reported as broken with its reason', () => {
    const records = chain(2);
    const text = certificate([records[0], { ...records[1], entityId: 'other' }]);
    assert.match(text, /Audit Trail Hash-Chain Status: +BROKEN \(Tampered payload at seq 2/);
  });
});

describe('Settings → Security → Audit evidence pack: the chain check', () => {
  const auth = getSupabase().auth;
  afterEach(async () => { cleanup(); mock.restoreAll(); getSupabase().realtime.disconnect(); await auth.dispose(); });

  function seed(auditLogs: unknown[], verifyBody?: unknown, verifyStatus = 200) {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('auditLogs', 'invoices', 'payRuns');
    useLedgerStore.setState({ auditLogs, invoices: [], payRuns: [], truncatedCollections: {} } as never);
    const calls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('/audit-chain/verify')) {
        return new Response(JSON.stringify(verifyBody ?? { status: 'error', message: 'nope' }), { status: verifyStatus, headers: { 'Content-Type': 'application/json' } });
      }
      const body = url.includes('/members') ? { status: 'success', ownerUid: 'test-user', members: [] } : { status: 'success', ownerUid: 'test-user', roles: {} };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    mock.method(auth, 'getUser', async () => ({ data: { user: { id: 'test-user' } }, error: null }));
    mock.method(auth, 'getSession', async () => ({ data: { session: { access_token: 'test-token', user: { id: 'test-user' } } }, error: null }));
    mock.method(auth.mfa, 'listFactors', async () => ({ data: { all: [], totp: [], phone: [], webauthn: [], recovery_code: [] }, error: null }));
    return calls;
  }

  test('records from before chaining are not called verified', async () => {
    seed([{ id: 'old1', action: 'USER_LOGIN', timestamp: '2026-10-02T12:00:00.000Z' }]);
    render(<AuditEvidencePackPanel />);
    const status = await screen.findByText(/No hash-chained audit records loaded in this browser/);
    assert.match(status.textContent || '', /1 older record from before chaining/);
    assert.equal(screen.queryByText(/hash-chain verified|No tampering found/i), null);
    assert.ok(screen.getByText(/Tamper evidence only/));
  });

  test('the browser check names its scope when the list is capped, and shows the head hash', async () => {
    const records = chain(3);
    seed(records);
    useLedgerStore.setState({ truncatedCollections: { auditLogs: true } } as never);
    render(<AuditEvidencePackPanel />);
    await screen.findByText('No tampering found in the 3 hash-chained audit records loaded in this browser.');
    assert.ok(screen.getByText(/holds only the newest 500 audit records/));
    assert.ok(screen.getByText(records[2].entryHash));
  });

  test('the full check runs on the server over every record and replaces the browser result', async () => {
    const records = chain(2);
    const server = verifyAuditHashChain(chain(40));
    const calls = seed(records, { status: 'success', workspaceId: 'component-workspace', auditChain: server });
    render(<AuditEvidencePackPanel />);
    await screen.findByText(/in the 2 hash-chained audit records loaded in this browser/);
    fireEvent.click(screen.getByRole('button', { name: 'Check every record on the server' }));
    await screen.findByText('No tampering found in the 40 hash-chained audit records in this workspace.');
    assert.ok(calls.some(url => url.endsWith('/api/v1/workspaces/component-workspace/audit-chain/verify')));
    assert.ok(screen.getByText(server.headHash));
    assert.ok(screen.getByRole('button', { name: 'Check every record again' }));
  });

  test('a broken chain on the server is reported with its reason', async () => {
    const records = chain(3);
    const broken = verifyAuditHashChain([records[0], records[2]]);
    seed(records, { status: 'success', auditChain: broken });
    render(<AuditEvidencePackPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check every record on the server' }));
    const headline = await screen.findByText(/^The audit chain does not verify: Sequence gap detected/);
    assert.ok(headline);
  });

  test('when the full check cannot run, that is said and the browser result stays labelled as the browser\'s', async () => {
    seed(chain(2), { status: 'error', message: 'Only owners and accountants can do that' }, 403);
    render(<AuditEvidencePackPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check every record on the server' }));
    await waitFor(() => assert.match(screen.getByRole('alert').textContent || '', /The full check could not run/));
    assert.ok(screen.getByText(/loaded in this browser/));
  });
});

describe('the audit trail screen states what the chain covers for each record', () => {
  const auth = getSupabase().auth;
  afterEach(async () => { cleanup(); mock.restoreAll(); getSupabase().realtime.disconnect(); await auth.dispose(); });

  test('a chained record names its place in the chain and the limits; an older one says no check covers it', async () => {
    // the list is virtualized: give the sizer a box so rows draw in the test DOM
    mock.method(HTMLElement.prototype, 'getBoundingClientRect', () => ({ x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: 2000, width: 1200, height: 2000, toJSON: () => ({}) }));
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('auditLogs');
    const [chained] = chain(1);
    const logs = [
      { ...chained, action: 'TX_POSTED', email: 'a@example.test' },
      { id: 'old-1', uid: 'test-user', action: 'USER_LOGIN', entityType: 'auth', entityId: 'test-user', details: {}, timestamp: '2026-09-01T12:00:00.000Z', email: 'a@example.test' },
    ];
    render(<AuditTrail auditLogs={logs as never} />);
    assert.equal(screen.queryByText(/Verified Audit Stream|shadow reconciler/), null);
    const rowFor = async (action: string) => (await screen.findByText(action)).closest('button')!;
    fireEvent.click(await rowFor('TX_POSTED'));
    await screen.findByText(/^Hash-chained audit record 1\. If it is edited.*cannot show records removed from the start or the end\.$/);
    assert.equal((await rowFor('TX_POSTED')).getAttribute('aria-expanded'), 'true');
    fireEvent.click(await rowFor('USER_LOGIN'));
    await screen.findByText('This record is from before hash-chaining, so no chain check covers it.');
  });
});

/**
 * The words a reader sees must not promise more than the chain gives. Every source file a screen can reach is
 * read (not a hand-kept list), and a claim that the audit log or the document store cannot be changed fails
 * unless the same sentence says it is *not* so. Hebrew is covered by the same sentence-level negation rule.
 */
describe('no screen text claims the audit log or the Vault cannot be changed', () => {
  const CLAIM = /\b(immutable|tamper[- ]?proof|unalterable|cannot be (?:altered|changed|edited|tampered))\b/i;
  const NEGATED = /\b(not|never|no|isn['’]t)\b/i;
  function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === 'tests' || entry.name === 'server' ? [] : sourceFiles(full);
      return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
    });
  }

  test('every sentence that says so also says it is not so', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(path.join(process.cwd(), 'src'))) {
      for (const sentence of fs.readFileSync(file, 'utf8').split(/(?<=[.!?;])\s+|\n/)) {
        if (/^\s*(\/\/|\*|\/\*)/.test(sentence)) continue; // comments are for developers
        if (!/(audit|vault|log|repository|storage|record)/i.test(sentence) || !CLAIM.test(sentence)) continue;
        if (!NEGATED.test(sentence)) offenders.push(`${path.relative(process.cwd(), file)}: ${sentence.trim().slice(0, 160)}`);
      }
    }
    assert.deepEqual(offenders, []);
  });
});
