/**
 * SEC-18: startup refusal for missing, too-short and placeholder secrets; escape hatch only outside
 * production; invite secret read once and old-secret tokens refused; preview old-placeholder warning;
 * rotation script never prints an existing secret.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import {
  assertStartupSecrets,
  findStartupSecretIssues,
  INSECURE_STARTUP_FLAG,
  KNOWN_PLACEHOLDER_SECRETS,
  previewPlaceholderWarnings,
  StartupSecretError,
  warnPreviewPlaceholders,
} from '../server/config/assertStartupConfig';
import { generateInviteToken, initInviteSecret, verifyInviteTokenSignature } from '../lib/inviteManager';

const GOOD_SESSION = '9f8e7d6c5b4a39281706f5e4d3c2b1a09f8e7d6c5b4a3928';
const GOOD_SALT = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f7081';
const GOOD_INVITE = '7c6d5e4f3a2b1908f7e6d5c4b3a291807c6d5e4f3a2b1908';
const goodEnv = (): NodeJS.ProcessEnv => ({
  NODE_ENV: 'production',
  SESSION_SECRET: GOOD_SESSION,
  SYSTEM_SALT: GOOD_SALT,
  INVITE_SECRET: GOOD_INVITE,
});

test('SEC-18 startup: missing required secret is refused by name with why and what to do, without the value', () => {
  const env = { ...goodEnv() };
  delete env.SESSION_SECRET;
  assert.throws(
    () => assertStartupSecrets(env),
    (err: unknown) => {
      assert.ok(err instanceof StartupSecretError);
      const message = err.message;
      assert.match(message, /SESSION_SECRET/);
      assert.match(message, /missing/i);
      assert.match(message, /rotate-secret\.mjs SESSION_SECRET/);
      assert.match(message, /Vercel/);
      assert.equal(message.includes(GOOD_SALT), false);
      return true;
    },
  );
});

function caught(fn: () => void): Error {
  try { fn(); } catch (err) { return err as Error; }
  throw new Error('expected the call to throw');
}

test('SEC-18 startup: too-short signing secret is refused by name', () => {
  const short = 'short-secret-value';
  const err = caught(() => assertStartupSecrets({ ...goodEnv(), SESSION_SECRET: short }));
  assert.ok(err instanceof StartupSecretError);
  assert.match(err.message, /SESSION_SECRET/);
  assert.match(err.message, /too short/i);
  assert.match(err.message, /32 bytes/);
  assert.equal(err.message.includes(short), false, 'the refused value must never be printed');
});

test('SEC-18 startup: known old placeholder secret is refused by name', () => {
  const placeholder = KNOWN_PLACEHOLDER_SECRETS[0];
  const err = caught(() => assertStartupSecrets({ ...goodEnv(), INVITE_SECRET: placeholder }));
  assert.ok(err instanceof StartupSecretError);
  assert.match(err.message, /INVITE_SECRET/);
  assert.match(err.message, /placeholder/i);
  assert.equal(err.message.includes(placeholder), false, 'the placeholder value must never be printed');
});

test('SEC-18 startup: a good configuration passes', () => {
  assert.deepEqual(findStartupSecretIssues(goodEnv()), []);
  assert.doesNotThrow(() => assertStartupSecrets(goodEnv()));
});

test('SEC-18 startup: the escape hatch works only in local development and tests', () => {
  const insecure = { NODE_ENV: 'development', [INSECURE_STARTUP_FLAG]: '1' };
  assert.deepEqual(findStartupSecretIssues(insecure), []);
  assert.doesNotThrow(() => assertStartupSecrets(insecure));

  const production = { ...insecure, NODE_ENV: 'production' };
  assert.throws(() => assertStartupSecrets(production), StartupSecretError);
  assert.ok(findStartupSecretIssues(production).length > 0);
});

test('SEC-18 invite secret: read once, tokens still work, and a token signed with the old secret is refused', () => {
  const newSecret = 'new-invite-secret-0123456789abcdef0123456789abcdef';
  const oldSecret = 'old-invite-secret-0123456789abcdef0123456789abcdef';
  initInviteSecret({ NODE_ENV: 'production', INVITE_SECRET: newSecret });

  const invite = generateInviteToken('ws_sec18', 'person@example.test', 'accountant');
  assert.equal(verifyInviteTokenSignature(invite), true, 'tokens signed with the loaded secret still verify');

  const oldInvite = generateInviteToken('ws_sec18', 'person@example.test', 'accountant', oldSecret);
  assert.equal(verifyInviteTokenSignature(oldInvite), false, 'a token signed with the old secret is refused');

  // The module keeps the startup value once (reading the environment once, not per call).
  process.env.INVITE_SECRET = 'later-env-change-0123456789abcdef0123456789abcdef';
  try {
    assert.equal(verifyInviteTokenSignature(invite), true);
  } finally {
    delete process.env.INVITE_SECRET;
  }
});

test('SEC-18 preview warning: old placeholder logs one loud warning naming the variable and old preview links', (t) => {
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    VERCEL_ENV: 'preview',
    SESSION_SECRET: GOOD_SESSION,
    SYSTEM_SALT: GOOD_SALT,
    INVITE_SECRET: 'dev_invite_secret_12345',
  };
  const logger = t.mock.method(console, 'warn', () => undefined);
  warnPreviewPlaceholders(env);
  assert.equal(logger.mock.callCount(), 1);
  const message = String(logger.mock.calls[0].arguments[0]);
  assert.match(message, /WARNING/);
  assert.match(message, /INVITE_SECRET/);
  assert.match(message, /Old preview links still carry the old value/);
  assert.equal(message.includes('dev_invite_secret_12345'), false, 'the warning must never print the secret');
});

test('SEC-18 preview warning: a good secret logs nothing', (t) => {
  const env: NodeJS.ProcessEnv = { ...goodEnv(), VERCEL_ENV: 'preview' };
  assert.deepEqual(previewPlaceholderWarnings(env), []);
  const logger = t.mock.method(console, 'warn', () => undefined);
  warnPreviewPlaceholders(env);
  assert.equal(logger.mock.callCount(), 0);
});

test('SEC-18 rotate script prints a new value and paste location, and never prints the existing secret', () => {
  const existing = 'existing-secret-value-must-not-be-printed';
  const output = execFileSync(process.execPath, [path.resolve(process.cwd(), 'scripts/rotate-secret.mjs'), 'SESSION_SECRET'], {
    env: { ...process.env, SESSION_SECRET: existing },
    encoding: 'utf8',
  });
  assert.match(output, /New value for SESSION_SECRET/);
  assert.match(output, /Vercel .* Environment Variables .* SESSION_SECRET/);
  assert.equal(output.includes(existing), false, 'the script must never print an existing secret');
  const generated = output.split('\n')[1]?.trim() ?? '';
  assert.ok(generated.length >= 32, `generated value must be strong enough, got length ${generated.length}`);
});
