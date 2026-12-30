import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { Firestore } from '../server/db/firestore';
import { globalAdminConfig, invalidateGlobalAdminConfig } from '../server/http/serverKit';
import { registerAuthRoutes, setSignUpProviderForTests, signUpProviderResult, type SignUpProvider } from '../server/routes/authRoutes';
import { POLICY_VERSION, type PolicyAcceptance } from '../lib/legal/policy';
import { SerialDb } from './helpers/commandTestUtils';
import { registrationAccountCount } from '../areas/platform/server/registrationSlots';

type SignUpAnswer = { status: number; body: { user?: { email?: string }; session?: unknown; code?: string; error?: string } };

async function startSignUpApp(db: SerialDb, provider: SignUpProvider) {
  setSignUpProviderForTests(provider);
  const app = express();
  app.use(express.json());
  registerAuthRoutes(app, { db: db as unknown as Firestore });
  const server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const signUp = async (email: string): Promise<SignUpAnswer> => {
    const res = await fetch(`${base}/api/v1/auth/sign-up`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'a-long-enough-password-123' }),
    });
    return { status: res.status, body: await res.json() as SignUpAnswer['body'] };
  };
  return {
    signUp,
    async close() { await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}

test('sign-up reserves a durable slot, passes the policy record and releases it on a definite refusal', async () => {
  const db = new SerialDb();
  db.seed('users/u1', { email: 'one@example.test' });
  db.seed('users/u2', { email: 'two@example.test' });
  const calls: Array<{ email: string; policy?: PolicyAcceptance }> = [];
  let mode: 'success' | 'duplicate' = 'success';
  const app = await startSignUpApp(db, async (email, _password, _redirectTo, policy) => {
    calls.push({ email, policy });
    if (mode === 'duplicate') return { ok: false, status: 400, errorMessage: 'Already registered' };
    return { ok: true, status: 200, user: { id: 'new-user', email } };
  });
  const originalLimit = globalAdminConfig.maxRegistrationLimit;
  try {
    globalAdminConfig.maxRegistrationLimit = 2;
    invalidateGlobalAdminConfig();
    const refused = await app.signUp('new@example.test');
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, 'registration-closed');
    assert.equal(calls.length, 0, 'the provider is not asked when the limit is reached');

    globalAdminConfig.maxRegistrationLimit = 3;
    const allowed = await app.signUp('New@Example.test');
    assert.equal(allowed.status, 200);
    assert.equal(allowed.body.user?.email, 'new@example.test');
    assert.equal(allowed.body.session, undefined, 'an email-confirmation sign-up returns no session');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].email, 'new@example.test');
    assert.equal(calls[0].policy?.version, POLICY_VERSION);
    assert.equal(calls[0].policy?.via, 'signup');
    assert.equal(db.read('admins/registrationSlots')?.used, 3, 'the slot is reserved before the profile is provisioned');

    const next = await app.signUp('next@example.test');
    assert.equal(next.status, 403, 'a reservation closes the final slot before the profile exists');
    assert.equal(calls.length, 1);

    globalAdminConfig.maxRegistrationLimit = 4;
    mode = 'duplicate';
    const duplicate = await app.signUp('taken@example.test');
    assert.equal(duplicate.status, 400);
    assert.equal(db.read('admins/registrationSlots')?.used, 3, 'a definite provider refusal gives the slot back');
    mode = 'success';
    const afterRelease = await app.signUp('after@example.test');
    assert.equal(afterRelease.status, 200);
    assert.equal(db.read('admins/registrationSlots')?.used, 4);
  } finally {
    globalAdminConfig.maxRegistrationLimit = originalLimit;
    setSignUpProviderForTests(null);
    await app.close();
  }
});

test('concurrent sign-ups take only the final slot', async () => {
  const db = new SerialDb();
  db.seed('users/u1', { email: 'one@example.test' });
  db.seed('users/u2', { email: 'two@example.test' });
  let calls = 0;
  const app = await startSignUpApp(db, async email => {
    calls += 1;
    await new Promise(resolve => setTimeout(resolve, 20));
    return { ok: true, status: 200, user: { id: 'new-user', email } };
  });
  const originalLimit = globalAdminConfig.maxRegistrationLimit;
  try {
    globalAdminConfig.maxRegistrationLimit = 3;
    invalidateGlobalAdminConfig();
    const answers = await Promise.all(Array.from({ length: 5 }, (_, index) => app.signUp(`new${index}@example.test`)));
    assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 403, 403, 403, 403]);
    assert.equal(calls, 1, 'only the request that reserved the final slot reaches the provider');
    assert.equal(db.read('admins/registrationSlots')?.used, 3);
  } finally {
    globalAdminConfig.maxRegistrationLimit = originalLimit;
    setSignUpProviderForTests(null);
    await app.close();
  }
});

test('sign-up leaves slots alone for an existing account and gives them back on every definite failure', async () => {
  const db = new SerialDb();
  db.seed('users/u1', { email: 'one@example.test' });
  db.seed('users/u2', { email: 'two@example.test' });
  let calls = 0;
  let mode: 'ok' | 'throw' | 'empty' | 401 | 403 | 500 = 'ok';
  const app = await startSignUpApp(db, async (email) => {
    calls += 1;
    if (mode === 'throw') throw new Error('provider down');
    if (mode === 'empty') return { ok: true, status: 200 };
    if (mode === 'ok') return { ok: true, status: 200, user: { id: 'new-user', email } };
    return { ok: false, status: mode, errorMessage: 'refused' };
  });
  const originalLimit = globalAdminConfig.maxRegistrationLimit;
  try {
    globalAdminConfig.maxRegistrationLimit = 2;
    invalidateGlobalAdminConfig();
    const existing = await app.signUp('ONE@example.test');
    assert.equal(existing.status, 400, 'an existing email is refused before reserving when full');
    assert.equal(calls, 0, 'the provider is not asked for an existing account');
    assert.equal(db.read('admins/registrationSlots'), undefined, 'no slot is taken for an existing account');

    globalAdminConfig.maxRegistrationLimit = 3;
    mode = 'throw';
    assert.equal((await app.signUp('new@example.test')).status, 503);
    assert.equal(db.read('admins/registrationSlots')?.used, 2, 'a thrown provider error gives the slot back');
    mode = 401;
    assert.equal((await app.signUp('new@example.test')).status, 401);
    assert.equal(db.read('admins/registrationSlots')?.used, 2, '401 gives the slot back');
    mode = 403;
    assert.equal((await app.signUp('new@example.test')).status, 403);
    assert.equal(db.read('admins/registrationSlots')?.used, 2, '403 gives the slot back');
    mode = 'empty';
    assert.equal((await app.signUp('new@example.test')).status, 503);
    assert.equal(db.read('admins/registrationSlots')?.used, 2, 'an ok response with no user gives the slot back');
    mode = 500;
    assert.equal((await app.signUp('new@example.test')).status, 503);
    assert.equal(db.read('admins/registrationSlots')?.used, 3, 'an unknown provider failure keeps the slot');
    assert.equal(calls, 5);

    // The public status and admission read the same counter, not the users collection alone.
    db.seed('admins/registrationSlots', { used: 9 });
    assert.equal(await registrationAccountCount(db as unknown as Firestore), 9);
  } finally {
    globalAdminConfig.maxRegistrationLimit = originalLimit;
    setSignUpProviderForTests(null);
    await app.close();
  }
});

test('a sign-up response may carry the user directly or inside a session wrapper', () => {
  const direct = signUpProviderResult(true, 200, { id: 'u-direct', email: 'direct@example.test', aud: 'authenticated' });
  assert.equal(direct.ok, true);
  assert.equal(direct.user?.id, 'u-direct');
  assert.equal(direct.session, undefined);

  const wrapped = signUpProviderResult(true, 200, { user: { id: 'u-wrapped', email: 'wrapped@example.test' }, access_token: 'a', refresh_token: 'r' });
  assert.equal(wrapped.ok, true);
  assert.deepEqual(wrapped.session, { accessToken: 'a', refreshToken: 'r' });

  const refused = signUpProviderResult(false, 400, { msg: 'Already registered', error_code: 'user_already_exists' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'user_already_exists');
});
