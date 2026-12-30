import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { Firestore } from '../server/db/firestore';
import { globalAdminConfig, invalidateGlobalAdminConfig } from '../server/http/serverKit';
import { registerAuthRoutes, setSignUpProviderForTests } from '../server/routes/authRoutes';
import { MemoryDb } from './helpers/commandTestUtils';

test('sign-up is refused at the server once the registration limit is reached', async () => {
  const db = new MemoryDb();
  db.seed('users/u1', { email: 'one@example.test' });
  db.seed('users/u2', { email: 'two@example.test' });
  const calls: string[] = [];
  setSignUpProviderForTests(async email => {
    calls.push(email);
    return {
      ok: true,
      status: 200,
      user: { id: 'new-user', email },
      session: { accessToken: 'access', refreshToken: 'refresh' },
    };
  });
  const originalLimit = globalAdminConfig.maxRegistrationLimit;
  const app = express();
  app.use(express.json());
  registerAuthRoutes(app, { db: db as unknown as Firestore });
  const server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const signUp = (email: string) => fetch(`${base}/api/v1/auth/sign-up`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'a-long-enough-password-123' }),
  });
  try {
    globalAdminConfig.maxRegistrationLimit = 2;
    invalidateGlobalAdminConfig();
    const refused = await signUp('new@example.test');
    assert.equal(refused.status, 403);
    const refusedBody = await refused.json() as { code?: string };
    assert.equal(refusedBody.code, 'registration-closed');
    assert.deepEqual(calls, [], 'the provider is not asked when the limit is reached');

    globalAdminConfig.maxRegistrationLimit = 3;
    const allowed = await signUp('New@Example.test');
    assert.equal(allowed.status, 200);
    const allowedBody = await allowed.json() as { user?: { email?: string }; session?: { accessToken?: string } };
    assert.equal(allowedBody.user?.email, 'new@example.test');
    assert.equal(allowedBody.session?.accessToken, 'access');
    assert.deepEqual(calls, ['new@example.test']);
  } finally {
    globalAdminConfig.maxRegistrationLimit = originalLimit;
    setSignUpProviderForTests(null);
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
