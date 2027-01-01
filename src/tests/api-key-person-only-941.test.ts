/** #941 (S-11): a workspace API key never reaches a person's own account routes or the account.* commands. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { isPersonOnlyPath } from '../server/auth/apiAuthenticate';

test('account and sign-in routes are person-only; ledger routes are not', () => {
  for (const p of ['/api/v1/auth/login-audits', '/api/v1/auth/revoke-sessions?x=1', '/API/V1/AUTH/delete-account/', '/api/v1/account/my-data',
    '/api/v1/account/recovery-codes/use', '/api/v1/commands/account.userecoverycode', '/api/v1/commands/account%2Emerge',
    '/api/v1/billing/checkout', '/api/v1/billing/portal', '/api/v1/billing/verify-session?x=1', '/api/v1/billing/status/', '/API/V1/BILLING/CHECKOUT']) {
    assert.equal(isPersonOnlyPath(p), true, p);
  }
  for (const p of ['/api/v1/transactions', '/api/v1/commands/invoice.create', '/api/v1/authority-report', '/api/v1/accounts', '/api/v1/commands/accounting.x',
    '/api/v1/billing/record-compute']) {
    assert.equal(isPersonOnlyPath(p), false, p);
  }
});

test('sensitive workspace reads are person-only, while transaction CSV remains key-readable', () => {
  for (const p of [
    '/api/v1/workspaces/ws-1/export',
    '/api/v1/workspaces/ws-1/export?format=json',
    '/api/workspaces/ws-1/export',
    '/api/v1/workspaces/ws-1/invites',
    '/api/v1/workspaces/ws-1/pay-runs/run-1/payslips/employee-1',
    '/api/v1/workspaces/ws-1/email-inbox/address',
    '/api/v1/workspaces/ws-1/email-inbox/conversations',
    '/api/v1/workspaces/ws-1/email-inbox/conversations/conversation-1',
    '/api/v1/workspaces/ws-1/email-inbox/messages/message-1/html',
    // Query names are case-sensitive: the export route only recognizes lowercase `format`.
    '/API/V1/WORKSPACES/WS-1/EXPORT?FORMAT=CSV',
  ]) assert.equal(isPersonOnlyPath(p), true, p);

  for (const p of [
    '/api/v1/workspaces/ws-1/export?format=csv',
    '/api/v1/workspaces/ws-1/export?format=CSV',
    '/api/v1/workspaces/ws-1/transactions',
    '/api/v1/invites/public-invite-token',
  ]) assert.equal(isPersonOnlyPath(p), false, p);
});
