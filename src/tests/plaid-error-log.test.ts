/**
 * Plaid route error logs: a failing Plaid call logs only its provider error code and a fixed safe
 * message. The error object and everything it carries (response body, tokens, account data) stay out.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { logPlaidFailure, plaidFailureLog } from '../server/routes/plaidRoutes';

test('a failing Plaid call logs only the error code and a safe message, never the error or what it carries', () => {
  const token = 'access-sandbox-secret-token';
  const error = Object.assign(new Error(`request failed with access_token=${token}`), {
    config: { headers: { 'PLAID-SECRET': 'plaid-secret-value' }, data: { access_token: token } },
    response: {
      data: {
        error_code: 'INSTITUTION_DOWN',
        error_message: `raw body with ${token}`,
        access_token: token,
        account_id: 'acct-secret',
        transaction_id: 'tx-secret',
      },
    },
  });

  const logged: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    logPlaidFailure('sync of one bank', error);
  } finally {
    console.error = original;
  }

  assert.equal(logged.length, 1);
  assert.equal(logged[0].length, 1, 'one formatted string, not the error object');
  const line = String(logged[0][0]);
  assert.match(line, /^\[Plaid\] sync of one bank: INSTITUTION_DOWN - /);
  assert.match(line, /Plaid request failed/);
  for (const secret of [token, 'plaid-secret-value', 'raw body', 'acct-secret', 'tx-secret']) {
    assert.equal(line.includes(secret), false, `must not log ${secret}`);
  }
});

test('a failing Plaid call without a provider code logs a safe fallback message', () => {
  const line = plaidFailureLog('create_link_token', new Error('leaked access-sandbox-token'));
  assert.equal(line, '[Plaid] create_link_token: UNKNOWN_ERROR - Plaid request failed');
});
