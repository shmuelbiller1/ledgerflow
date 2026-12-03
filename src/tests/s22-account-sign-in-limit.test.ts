/**
 * S-22: password sign-in is capped per account as well as per address, so one account cannot be
 * guessed at from many addresses. Only refused attempts count, and an unknown email is capped the
 * same way as a real one (the 429 never says whether an account exists).
 */
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Firestore } from '../server/db/firestore';
import { registerAuthRoutes, setPasswordSignInProviderForTests } from '../server/routes/authRoutes';

describe('S-22 per-account sign-in limit', () => {
  let server: Server;
  let base = '';
  let address = 0;
  // no account is found for any email, so a refused attempt records nothing
  const db = { pool: { query: async () => ({ rows: [] }) } } as unknown as Firestore;

  before(async () => {
    setPasswordSignInProviderForTests(async (email, password) => password === 'right'
      ? { ok: true, status: 200, accessToken: 'a', refreshToken: 'r', user: { id: '00000000-0000-4000-8000-000000000001', email } }
      : password === 'down' ? { ok: false, status: 500, errorMessage: 'provider down' }
      : { ok: false, status: 400, errorMessage: 'Invalid login credentials' });
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    registerAuthRoutes(app, { db });
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => { server?.close(); setPasswordSignInProviderForTests(null); });

  // every attempt comes from a new address, so only the per-account cap can refuse it
  const signIn = (email: string, password: string) => fetch(`${base}/api/v1/auth/password-sign-in`, {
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
});
