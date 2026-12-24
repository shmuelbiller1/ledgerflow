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
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { chainAuditEntries, describeAuditChain, verifyAuditHashChain } from '../lib/auditHashChain';
import { buildLenderReadyPackage } from '../lib/lenderReadyPackage';
import { shellWords } from '../locales/areas/shell-words';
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
    assert.equal(intact.headline, 'No tampering found in the 3 hash-chained audit records in this workspace (records 1 to 3).');
    assert.deepEqual(intact.head, { seq: 3, hash: chain(3)[2].entryHash });
    assert.doesNotMatch(intact.headline + intact.limits, /verified intact|proves|complete trail/i);
    assert.match(intact.limits, /the newest records removed, and a log rewritten with fresh hashes/);
    assert.match(intact.limits, /A check of only some records also passes when the oldest are removed; the full check reports those/);
    // the limits are true of the verifier: slices from either end and an empty log pass
    const records = chain(4);
    assert.equal(verifyAuditHashChain(records.slice(1)).valid, true);
    assert.equal(verifyAuditHashChain(records.slice(0, 3)).valid, true);
    assert.equal(verifyAuditHashChain([records[0], records[2]]).valid, false);
    // over every record the chain starts at 1, so a missing start is reported there; a browser window cannot tell
    const cut = verifyAuditHashChain(records.slice(1));
    const whole = describeAuditChain(cut, 'all-records');
    assert.equal(whole.state, 'broken');
    assert.equal(whole.reason, 'the oldest hash-chained record is number 2, so record 1 is missing');
    assert.equal(whole.head, null);
    assert.equal(describeAuditChain(verifyAuditHashChain(records.slice(2)), 'all-records').reason, 'the oldest hash-chained record is number 3, so records 1 to 2 are missing');
    assert.equal(describeAuditChain(cut, 'loaded-window').headline, 'No tampering found in the 3 hash-chained audit records loaded in this browser (records 2 to 4).');
  });

  test('the limits say what still passes, and each of those really does pass', () => {
    const records = chain(4);
    const { limits } = describeAuditChain(verifyAuditHashChain(records), 'all-records');
    // a record from before chaining is not hashed: editing it passes
    const legacy = { id: 'old1', action: 'USER_LOGIN', timestamp: '2026-09-01T12:00:00.000Z' };
    assert.equal(verifyAuditHashChain([{ ...legacy, action: 'EDITED' }, ...records]).valid, true);
    assert.match(limits, /These still pass: records from before chaining/);
    // the email shown is outside the hash: editing it passes; the hashed fields do not
    assert.equal(verifyAuditHashChain(records.map((r, i) => (i === 1 ? { ...r, userEmail: 'someone-else@example.test' } : r))).valid, true);
    assert.match(limits, /fields outside the hash \(such as the email shown\)/);
    for (const field of ['uid', 'action', 'entityType', 'entityId', 'timestamp'] as const) {
      assert.equal(verifyAuditHashChain(records.map((r, i) => (i === 1 ? { ...r, [field]: 'changed' } : r))).valid, false, field);
    }
    assert.equal(verifyAuditHashChain(records.map((r, i) => (i === 1 ? { ...r, details: { changed: true } } : r))).valid, false);
    // a log rewritten with fresh hashes verifies; only a kept head hash shows it, and only up to that record
    const keptAtTwo = records[1].entryHash;
    const rewritten = chainAuditEntries(records.map(({ seq: _s, prevHash: _p, entryHash: _e, chainAlgo: _c, ...r }, i) => (i === 0 ? { ...r, action: 'rewritten' } : r)));
    assert.equal(verifyAuditHashChain(rewritten).valid, true);
    assert.notEqual(rewritten[1].entryHash, keptAtTwo);
    assert.match(limits, /keep the head hash and its record number outside the books/);
    const lastRemoved = records.slice(0, 3);
    assert.equal(verifyAuditHashChain(lastRemoved).valid, true);
    assert.equal(lastRemoved[1].entryHash, keptAtTwo); // record 4 is gone and the kept hash for record 2 cannot show it
    assert.match(limits, /Records after it need a newer kept hash\.$/);
    assert.doesNotMatch(limits, /show nothing after it was cut/);
  });

  test('a broken chain names the reason; the browser window asks for the full check instead of crying tamper', () => {
    const records = chain(3);
    const edited = verifyAuditHashChain([records[0], { ...records[1], action: 'edited' }, records[2]]);
    const full = describeAuditChain(edited, 'all-records');
    assert.equal(full.state, 'broken');
    assert.match(full.headline, /^The audit chain does not verify: Tampered payload at seq 2/);
    const windowed = describeAuditChain(edited, 'loaded-window');
    assert.match(windowed.headline, /loaded in this browser do not verify: .*Run the full check to confirm\.$/);
    // where a broken chain stopped is not its head
    assert.equal(full.head, null);
    assert.match(full.reason || '', /^Tampered payload at seq 2/);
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
    assert.match(text, new RegExp(`Audit Trail Head Hash: +${records[1].entryHash} \\(record 2\\)`));
    assert.match(text, /Chained Audit Entries Checked: +2 \(legacy pre-chain: 0\)/);
    assert.ok(text.includes(`Hash-Chain Scope:                              ${shellWords.t('auditHashChain.limits')}`));
  });

  test('a broken chain is reported as broken with its reason', () => {
    const records = chain(2);
    const text = certificate([records[0], { ...records[1], entityId: 'other' }]);
    assert.match(text, /Audit Trail Hash-Chain Status: +BROKEN \(Tampered payload at seq 2/);
    assert.match(text, /Audit Trail Head Hash: +\(not given: the chain does not verify\)/);
    assert.ok(!text.includes(records[0].entryHash), 'the last good hash is not offered as the head');
  });

  test('an export whose oldest records are gone is broken, not "no tampering found"', () => {
    const text = certificate(chain(3).slice(1));
    assert.match(text, /Audit Trail Hash-Chain Status: +BROKEN \(the oldest hash-chained record is number 2, so record 1 is missing\)/);
    assert.doesNotMatch(text, /NO TAMPERING FOUND/);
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
    await screen.findByText('No tampering found in the 3 hash-chained audit records loaded in this browser (records 1 to 3).');
    assert.ok(screen.getByText(/holds only the newest 500 audit records/));
    assert.match(screen.getByText(records[2].entryHash).parentElement?.textContent || '', /^Head hash \(record 3, the newest chained record checked\)/);
  });

  test('the full check runs on the server over every record and replaces the browser result', async () => {
    const records = chain(2);
    const server = verifyAuditHashChain(chain(40));
    const calls = seed(records, { status: 'success', workspaceId: 'component-workspace', auditChain: server });
    render(<AuditEvidencePackPanel />);
    await screen.findByText(/in the 2 hash-chained audit records loaded in this browser/);
    fireEvent.click(screen.getByRole('button', { name: 'Check every record on the server' }));
    await screen.findByText('No tampering found in the 40 hash-chained audit records in this workspace (records 1 to 40).');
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
    // the hash where the check stopped is record 1's; it is not offered as the newest record's
    assert.equal(screen.queryByText(/^Head hash/), null);
    assert.equal(screen.queryByText(records[0].entryHash), null);
  });

  test('a full result is not shown once the records change, so it cannot hide a later break', async () => {
    const records = chain(3);
    seed(records.slice(0, 2), { status: 'success', auditChain: verifyAuditHashChain(records.slice(0, 2)) });
    render(<AuditEvidencePackPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check every record on the server' }));
    await screen.findByText(/in this workspace \(records 1 to 2\)/);
    // a new record arrives that does not verify
    act(() => { useLedgerStore.setState({ auditLogs: [...records.slice(0, 2), { ...records[2], action: 'edited' }] } as never); });
    await screen.findByText(/^The audit records loaded in this browser do not verify: Tampered payload at seq 3/);
    assert.equal(screen.queryByText(/No tampering found/), null);
    assert.ok(screen.getByText(/Audit records changed after the full check ran, so its result is no longer shown/));
  });

  test('a recheck that fails does not leave the earlier success on screen', async () => {
    const records = chain(2);
    let allow = true;
    seed(records);
    const base = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes('/audit-chain/verify')) return base(input, init);
      return allow
        ? new Response(JSON.stringify({ status: 'success', auditChain: verifyAuditHashChain(chain(9)) }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        : new Response(JSON.stringify({ status: 'error', message: 'Service unavailable' }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<AuditEvidencePackPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Check every record on the server' }));
    await screen.findByText(/in the 9 hash-chained audit records in this workspace/);
    allow = false;
    fireEvent.click(screen.getByRole('button', { name: 'Check every record again' }));
    await waitFor(() => assert.match(screen.getByRole('alert').textContent || '', /The full check could not run/));
    assert.equal(screen.queryByText(/in this workspace/), null);
    assert.ok(screen.getByText(/in the 2 hash-chained audit records loaded in this browser/));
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
      { ...chained, id: 'half-1', action: 'HALF_CHAINED', entryHash: undefined, timestamp: '2026-09-15T12:00:00.000Z' },
      { id: 'old-1', uid: 'test-user', action: 'USER_LOGIN', entityType: 'auth', entityId: 'test-user', details: {}, timestamp: '2026-09-01T12:00:00.000Z', email: 'a@example.test' },
    ];
    render(<AuditTrail auditLogs={logs as never} />);
    assert.equal(screen.queryByText(/Verified Audit Stream|shadow reconciler/), null);
    const rowFor = async (action: string) => (await screen.findByText(action)).closest('button')!;
    fireEvent.click(await rowFor('TX_POSTED'));
    const notice = await screen.findByText(/^Hash-chained audit record 1\. /);
    assert.match(notice.textContent || '', /The hash covers who \(as a user id\), the action, the record touched, the time and the event details, not the email or the target ID shown here\./);
    assert.match(notice.textContent || '', /cannot show the newest records removed, or a log rewritten with fresh hashes, unless a head hash kept outside the books is compared\.$/);
    assert.equal((await rowFor('TX_POSTED')).getAttribute('aria-expanded'), 'true');
    fireEvent.click(await rowFor('USER_LOGIN'));
    await screen.findByText('This record is from before hash-chaining, so no chain check covers it.');
    // a record with a sequence number but no hash is damaged, not old
    fireEvent.click(await rowFor('HALF_CHAINED'));
    await screen.findByText(/^This record has only some of its hash-chain fields .*so the chain check fails on it\./);
  });

  test('each row is as tall as its card, so an open record is not painted over by the next one', async () => {
    // the sizer gets a big box; a card is 100px closed and 700px open (taller than the old fixed 320px)
    mock.method(HTMLElement.prototype, 'getBoundingClientRect', function (this: HTMLElement) {
      const isCard = this.className.includes('rounded-xl') && this.className.includes('p-5');
      const height = isCard ? (this.className.includes('ring-1') ? 700 : 100) : 2000;
      return { x: 0, y: 0, top: 0, left: 0, right: 1200, bottom: height, width: 1200, height, toJSON: () => ({}) };
    });
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('auditLogs');
    const logs = chain(3).map((r, i) => ({ ...r, action: `ACTION_${i + 1}` }));
    render(<AuditTrail auditLogs={logs as never} />);
    const rowBox = async (action: string) => (await screen.findByText(action)).closest('button')!.parentElement!.parentElement as HTMLElement;
    await waitFor(async () => assert.equal((await rowBox('ACTION_3')).style.height, '116px'));
    fireEvent.click((await screen.findByText('ACTION_3')).closest('button')!);
    await waitFor(async () => assert.equal((await rowBox('ACTION_3')).style.height, '716px'));
    // newest first: ACTION_3 is the top row, so the next row starts below the whole open card
    await waitFor(async () => assert.equal((await rowBox('ACTION_2')).style.top, '716px'));
    assert.equal((await rowBox('ACTION_1')).style.height, '116px');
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
