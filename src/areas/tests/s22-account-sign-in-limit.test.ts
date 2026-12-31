/**
 * S-22: password sign-in is capped per account as well as per address, so one account cannot be
 * guessed at from many addresses. Only refused attempts count, and an unknown email is capped the
 * same way as a real one (the 429 never says whether an account exists).
 * M3 (#1372): the count is shared by every server instance (rateLimitEntries in Postgres; the
 * Postgres behaviour is in shared-rate-limiter-postgres.test.ts). Here two app instances share one
 * stand-in counter with the same two calls, and every request alternates between them.
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/firestore';
import { signInWithEmailAndPassword } from '../lib/db/auth';
import { registerAuthRoutes, setPasswordSignInProviderForTests, type AccountSignInLimiter } from '../server/routes/authRoutes';

/** One counter for all instances, fixed window, like SharedRateLimiter's check, increment and refund. */
function sharedCounter(max: number, windowMs: number): AccountSignInLimiter & { counts: Map<string, number> } {
  const counts = new Map<string, number>();
  const resetTime = Math.floor(Date.now() / windowMs) * windowMs + windowMs;
  return {
    counts,
    async checkAndIncrement(identifier: string) {
      const count = counts.get(identifier) ?? 0;
      if (count >= max) return { allowed: false, remaining: 0, resetTime, limit: max };
      counts.set(identifier, count + 1);
      return { allowed: true, remaining: max - count - 1, resetTime, limit: max };
    },
    async refund(identifier: string) {
      const count = counts.get(identifier) ?? 0;
      if (count > 0) counts.set(identifier, count - 1);
    },
  };
}

describe('S-22 per-account sign-in limit', () => {
  const servers: Server[] = [];
  const bases: string[] = [];
  const counter = sharedCounter(10, 15 * 60 * 1000);
  let address = 0;
  // no account is found for any email, so a refused attempt records nothing
  const db = { pool: { query: async () => ({ rows: [] }) } } as unknown as Firestore;

  before(async () => {
    setPasswordSignInProviderForTests(async (email, password) => password === 'right'
      ? { ok: true, status: 200, accessToken: 'a', refreshToken: 'r', user: { id: '00000000-0000-4000-8000-000000000001', email } }
      : password === 'down' ? { ok: false, status: 500, errorMessage: 'provider down' }
      : { ok: false, status: 400, errorMessage: 'Invalid login credentials' });
    for (let i = 0; i < 2; i++) {
      const app = express();
      app.set('trust proxy', 1);
      app.use(express.json());
      registerAuthRoutes(app, { db, accountSignInLimiter: counter });
      const server = app.listen(0);
      servers.push(server);
      bases.push(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    }
  });
  after(() => { for (const server of servers) server.close(); setPasswordSignInProviderForTests(null); });

  // every attempt comes from a new address, so only the per-account cap can refuse it
  // ... and alternates between the two server instances, so only a shared count can add them up
  const signIn = (email: string, password: string) => fetch(`${bases[address % 2]}/api/v1/auth/password-sign-in`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': `198.51.100.${++address}` },
    body: JSON.stringify({ email, password }),
  });

  test('a successful sign-in does not count towards the cap', async () => {
    for (let i = 0; i < 12; i++) assert.equal((await signIn('busy@example.test', 'right')).status, 200);
  });

  test('ten refused attempts from ten addresses close that account for a while, and only that account', async () => {
    for (let i = 0; i < 10; i++) assert.equal((await signIn('Target@Example.test', `wrong-${i}`)).status, 401);
    const capped = await signIn('target@example.test', 'right');
    assert.equal(capped.status, 429, 'the cap holds even with the right password, from a fresh address');
    assert.equal(((await capped.json()) as { code?: string }).code, 'too-many-requests');
    assert.equal((await signIn('other@example.test', 'wrong')).status, 401, 'another account is not affected');
  });

  test('an unknown email is capped exactly like a real one', async () => {
    for (let i = 0; i < 10; i++) assert.equal((await signIn('nobody@example.test', `guess-${i}`)).status, 401);
    assert.equal((await signIn('nobody@example.test', 'guess')).status, 429);
  });

  test('only wrong passwords count: the provider being down does not lock anyone out', async () => {
    for (let i = 0; i < 12; i++) assert.equal((await signIn('outage@example.test', 'down')).status, 503);
    assert.equal((await signIn('outage@example.test', 'right')).status, 200);
  });

  test('M3: the shared count holds only wrong passwords, per account', () => {
    assert.equal(counter.counts.get('email:target@example.test'), 10);
    assert.equal(counter.counts.get('email:busy@example.test') ?? 0, 0, 'successes gave their slot back');
    assert.equal(counter.counts.get('email:outage@example.test') ?? 0, 0, 'outages gave their slot back');
  });

  test('M3: when the shared count cannot be read, sign-in refuses (503) instead of running without a cap', async () => {
    const app = express();
    app.use(express.json());
    const broken: AccountSignInLimiter = {
      checkAndIncrement: async () => { throw new Error('database down'); },
      refund: async () => undefined,
    };
    registerAuthRoutes(app, { db, accountSignInLimiter: broken });
    const server = app.listen(0);
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auth/password-sign-in`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'a@example.test', password: 'right' }),
      });
      assert.equal(res.status, 503);
      assert.equal(((await res.json()) as { code?: string }).code, 'sign-in-unavailable');
    } finally { server.close(); }
  });

  test('review on #1428: the browser does not go round an unchecked cap by signing in with the provider directly', async () => {
    const realFetch = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (url: RequestInfo | URL) => {
      asked.push(String(url));
      if (String(url).endsWith('/api/v1/auth/password-sign-in')) {
        return new Response(JSON.stringify({ error: 'Sign-in service is temporarily unavailable.', code: 'sign-in-unavailable' }), { status: 503, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ access_token: 'x', refresh_token: 'y', user: { id: 'u' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    try {
      await assert.rejects(signInWithEmailAndPassword({} as never, 'a@example.test', 'right'), (err: { code?: string }) => err.code === 'auth/sign-in-unavailable');
      assert.deepEqual(asked.filter(u => !u.endsWith('/api/v1/auth/password-sign-in')), [], 'the provider is not asked');
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('M3 audit: the slot is given back before the answer is sent (a serverless function may stop after it)', async () => {
    const app = express();
    app.use(express.json());
    let refunded = false;
    const slow: AccountSignInLimiter = {
      checkAndIncrement: async () => ({ allowed: true, remaining: 9, resetTime: Date.now() + 60_000, limit: 10 }),
      refund: async () => { await new Promise(r => setTimeout(r, 150)); refunded = true; },
    };
    registerAuthRoutes(app, { db, accountSignInLimiter: slow });
    const server = app.listen(0);
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/auth/password-sign-in`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'quick@example.test', password: 'right' }),
      });
      assert.equal(res.status, 200);
      assert.equal(refunded, true, 'the refund finished before the response arrived');
    } finally { server.close(); }
  });
});
