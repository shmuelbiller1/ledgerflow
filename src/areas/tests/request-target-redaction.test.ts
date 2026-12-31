import test from 'node:test';
import assert from 'node:assert/strict';
import { safeRequestTarget } from '../server/http/safeRequestTarget';

test('request logs never retain query credentials, even on invalid URLs', () => {
  assert.equal(safeRequestTarget('/api/v1/email-events?token=example-secret&workspaceId=abc'), '/api/v1/email-events');
  assert.equal(safeRequestTarget('/api/v1/reports?workspaceId=abc&token=secret#fragment'), '/api/v1/reports');
  assert.equal(safeRequestTarget('/api/health'), '/api/health');
  assert.equal(safeRequestTarget('?token=only'), '/');
});

test('private invite and invoice link tokens are redacted from path segments', () => {
  assert.equal(safeRequestTarget('/api/v1/invites/private-invite?other=1'), '/api/v1/invites/[redacted]');
  assert.equal(safeRequestTarget('/api/v1/invoices/public/access-token'), '/api/v1/invoices/public/[redacted]');
  assert.equal(safeRequestTarget('/i/pay_ab123abc?x=2'), '/i/[redacted]');
  assert.equal(safeRequestTarget('/api/v1/workspaces/ws-1/invoices'), '/api/v1/workspaces/ws-1/invoices');
});

test('every kind of private link is redacted, and the fixed words around it stay readable', () => {
  for (const [url, kept] of [
    ['/api/v1/invoices/public/free/code-1/pdf', '/api/v1/invoices/public/free/[redacted]/pdf'],
    ['/api/v1/invoices/public/free/code-1/email', '/api/v1/invoices/public/free/[redacted]/email'],
    ['/api/v1/invoices/public/portal/code-1', '/api/v1/invoices/public/portal/[redacted]'],
    ['/api/v1/invoices/public/estimate/code-1/sign', '/api/v1/invoices/public/estimate/[redacted]/sign'],
    ['/api/v1/invoices/public/code-1/pay', '/api/v1/invoices/public/[redacted]/pay'],
    ['/api/v1/invites/code-1/accept', '/api/v1/invites/[redacted]/accept'],
    ['/i/code-1', '/i/[redacted]'], ['/c/code-1', '/c/[redacted]'], ['/e/code-1', '/e/[redacted]'], ['/invite/code-1', '/invite/[redacted]'],
  ]) assert.equal(safeRequestTarget(url), kept);
});
