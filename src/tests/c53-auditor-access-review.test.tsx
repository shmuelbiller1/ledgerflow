/**
 * C-53: Auditor access review CSV — C-35's member access review plus the workspace two-person rule
 * and approval delegations (active outgoing, active incoming, and expired or inactive records).
 */
import './helpers/dom';
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import AccessReviewPanel from '../components/platform/settings/AccessReviewPanel';
import {
  AUDITOR_ACCESS_REVIEW_HEADERS,
  accessReviewRows,
  auditorAccessReviewCsvRows,
  auditorApprovalSummary,
} from '../lib/accessReview';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

const auth = getSupabase().auth;
afterEach(async () => {
  cleanup();
  mock.restoreAll();
  getSupabase().realtime.disconnect();
  await auth.dispose();
});

test('C-53: auditor CSV adds two-person rule, active delegations, and expired or inactive records', () => {
  const rows = accessReviewRows({
    ownerUid: 'u-owner',
    members: ['u-acct', 'u-book', 'u-view'],
    roles: { 'u-acct': 'accountant', 'u-book': 'bookkeeper', 'u-view': 'viewer' },
    requireTwoStep: true,
    auditLogs: [
      { action: 'TWO_STEP_REQUIREMENT_SET', uid: 'u-owner', timestamp: '2026-11-01T10:00:00Z' },
      { action: 'USER_LOGIN', uid: 'u-owner', userEmail: 'owner@acme.test', timestamp: '2026-11-10T10:00:00Z' },
      { action: 'USER_LOGIN', uid: 'u-acct', userEmail: 'acct@acme.test', timestamp: '2026-11-11T10:00:00Z' },
      { action: 'USER_LOGIN', uid: 'u-book', userEmail: 'book@acme.test', timestamp: '2026-11-12T10:00:00Z' },
    ],
  });

  const options = {
    twoPersonRule: true,
    asOfDate: '2026-12-02',
    approvalDelegates: [
      // Active valid delegation: owner -> bookkeeper
      { from: 'u-owner', to: 'u-book', until: '2026-12-31' },
      // Expired delegation: accountant -> owner
      { from: 'u-acct', to: 'u-owner', until: '2026-11-30' },
      // Inactive delegation: owner -> viewer (viewer cannot approve)
      { from: 'u-owner', to: 'u-view', until: '2026-12-20' },
    ],
  };

  const summary = auditorApprovalSummary(rows, options);
  assert.equal(summary.activeCount, 1);
  assert.equal(summary.inactiveCount, 2);
  assert.match(summary.summary, /Two-person rule: On/);
  assert.match(summary.summary, /1 active approval delegation as of 2026-12-02 \(2 expired or inactive on record\)/);

  const csv = auditorAccessReviewCsvRows(rows, options);
  assert.equal(csv.length, 4);
  for (const row of csv) assert.equal(row.length, AUDITOR_ACCESS_REVIEW_HEADERS.length);

  const [ownerRow, acctRow, bookRow, viewRow] = csv;
  assert.equal(ownerRow[9], 'On — may approve others, never own');
  assert.equal(ownerRow[10], 'book@acme.test (u-book) until 2026-12-31');
  assert.equal(ownerRow[11], '');
  assert.match(ownerRow[12], /to u-view until 2026-12-20 \(delegate not an eligible writer\)/);
  assert.match(ownerRow[12], /from acct@acme\.test \(u-acct\) until 2026-11-30 \(expired\)/);

  assert.equal(acctRow[9], 'On — may approve others, never own');
  assert.equal(acctRow[10], '');
  assert.match(acctRow[12], /to owner@acme\.test \(u-owner\) until 2026-11-30 \(expired\)/);

  assert.equal(bookRow[9], 'On — cannot approve');
  assert.equal(bookRow[11], 'owner@acme.test (u-owner) until 2026-12-31');

  assert.equal(viewRow[9], 'On — cannot approve');
  assert.match(viewRow[12], /from owner@acme\.test \(u-owner\) until 2026-12-20 \(delegate not an eligible writer\)/);
});

test('C-53: AccessReviewPanel renders approval summary and downloads the Auditor CSV', async () => {
  setComponentWorkspace('owner');
  markComponentCollectionsLoaded('auditLogs');
  const ws = useAuthStore.getState().getCurrentWorkspace()!;
  useAuthStore.setState({
    workspaces: [{
      ...ws,
      twoPersonRule: true,
      approvalDelegates: [{ from: 'test-user', to: 'member-1', until: '2027-01-15' }],
    }],
  });
  useLedgerStore.setState({
    auditLogs: [
      { id: 'a1', action: 'USER_LOGIN', uid: 'test-user', userEmail: 'owner@example.test', entityType: 'auth', entityId: 'test-user', details: {}, timestamp: '2026-11-20T12:00:00Z' },
    ],
  });
  mock.method(auth, 'getUser', async () => ({ data: { user: { id: 'test-user' } }, error: null }));
  mock.method(auth.mfa, 'listFactors', async () => ({ data: { all: [], totp: [], phone: [], webauthn: [], recovery_code: [] }, error: null }));

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/members')) return new Response(JSON.stringify({ status: 'success', ownerUid: 'test-user', members: ['member-1'] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (url.includes('/roles')) return new Response(JSON.stringify({ status: 'success', ownerUid: 'test-user', roles: { 'member-1': 'accountant' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return new Response(JSON.stringify({ status: 'error' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;

  const blobs: string[] = [];
  const downloads: string[] = [];
  mock.method(URL, 'createObjectURL', (blob: Blob) => {
    void blob.text().then(t => blobs.push(t));
    return 'blob:auditor-csv';
  });
  mock.method(URL, 'revokeObjectURL', () => {});
  mock.method(HTMLAnchorElement.prototype, 'click', function (this: HTMLAnchorElement) {
    downloads.push(this.download);
  });

  render(<AccessReviewPanel />);
  await waitFor(() => assert.ok(screen.getByText(/Two-person rule: On/)));
  const btn = screen.getByRole('button', { name: 'Auditor CSV' });
  fireEvent.click(btn);
  await waitFor(() => assert.equal(blobs.length, 1));
  assert.match(downloads[0], /^auditor-access-review-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.match(blobs[0], /"Two-person rule","Delegates to","Approves in place of","Expired or inactive delegations"/);
  assert.match(blobs[0], /"On — may approve others, never own","member-1 until 2027-01-15"/);
});
