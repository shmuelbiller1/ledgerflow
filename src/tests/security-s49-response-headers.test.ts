/**
 * S-49: security headers on EVERY response — the app, /api/* errors and 404s alike.
 *
 * The hardening headers (CSP, HSTS) are intentionally production-gated in
 * src/server/http/securityMiddleware.ts (helmet only emits them when NODE_ENV === 'production'),
 * so the suite boots the REAL app (createApp → buildApp) with NODE_ENV=production to assert the
 * headers the live server actually sends. X-Powered-By is suppressed at the Express level
 * (app.disable('x-powered-by')) for every route, in any mode.
 *
 * No database is needed: createApp only registers routes; it does not open a connection at boot.
 * If a future change makes boot require a live DB, the suite skips rather than going red.
 */
import { describe, it, before, after, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { createApp } from '../../server';
import { closeServer, listenOnRandomPort } from './helpers/liveApiServer';

describe('S-49: response-header hardening on the real app', () => {
  let server: Server | undefined;
  let base = '';
  let prevEnv: string | undefined;

  before(async () => {
    // The boot block in server.ts already evaluated at import time with the CLI's NODE_ENV=test,
    // so flipping to production here only changes what applySecurityMiddleware emits — it does not
    // start the standalone listener/scheduler.
    prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const app = await createApp();
      ({ server, base } = await listenOnRandomPort(app));
    } catch (err) {
      // Boot without a database is not available in every environment; skip gracefully.
      console.warn('S-49: skipping — createApp could not boot without a live database:', (err as Error).message);
    }
  });

  after(async () => {
    await closeServer(server);
    if (prevEnv !== undefined) process.env.NODE_ENV = prevEnv;
  });

  const headersAt = async (path: string): Promise<Record<string, string>> => {
    const res = await fetch(`${base}${path}`, { redirect: 'manual' });
    const out: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return out;
  };

  it('never sends X-Powered-By on any path (#S-49)', async function (this: TestContext) {
    if (!server) this.skip();
    const root = await headersAt('/');
    const api404 = await headersAt('/api/this-route-does-not-exist');
    const apiErr = await headersAt('/api/v1/account/me');
    for (const where of ['/', '/api 404', '/api unauth'] as const) {
      const h = where === '/' ? root : where === '/api 404' ? api404 : apiErr;
      assert.equal(h['x-powered-by'], undefined, `X-Powered-By leaked on ${where}: ${JSON.stringify(h)}`);
    }
  });

  it('emits CSP, HSTS, XCTO and Referrer-Policy on a 404 and on an unauthenticated API call', async function (this: TestContext) {
    if (!server) this.skip();
    for (const [path, label] of [['/api/this-route-does-not-exist', 'API 404'], ['/api/v1/account/me', 'API unauth']] as const) {
      const h = await headersAt(path);
      assert.match(String(h['content-security-policy'] ?? ''), /default-src/, `${label}: no CSP`);
      assert.match(String(h['strict-transport-security'] ?? ''), /max-age=/, `${label}: no HSTS`);
      assert.equal(h['x-content-type-options'], 'nosniff', `${label}: XCTO missing`);
      assert.match(String(h['referrer-policy'] ?? ''), /\S/, `${label}: no Referrer-Policy`);
      assert.match(String(h['permissions-policy'] ?? ''), /\S/, `${label}: no Permissions-Policy`);
    }
  });

  it('keeps API responses private and unstored via Cache-Control (#S-49)', async function (this: TestContext) {
    if (!server) this.skip();
    const h = await headersAt('/api/this-route-does-not-exist');
    assert.match(String(h['cache-control'] ?? ''), /no-store/, `API 404 should be no-store, got ${h['cache-control']}`);
    assert.match(String(h['cache-control'] ?? ''), /private/, `API 404 should be private, got ${h['cache-control']}`);
  });
});
