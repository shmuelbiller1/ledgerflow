import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUTHENTICATOR_CACHE_TTL_MS,
  BANNED_TTL_MS,
  LIVE_SESSION_TTL_MS,
  TWO_STEP_CACHE_TTL_MS,
} from '../server/auth/supabaseAuth';

test('auth answer caches are short so a change reaches every server instance quickly', () => {
  for (const [name, ttl] of [
    ['live session', LIVE_SESSION_TTL_MS],
    ['banned account', BANNED_TTL_MS],
    ['two-step requirement', TWO_STEP_CACHE_TTL_MS],
    ['authenticator', AUTHENTICATOR_CACHE_TTL_MS],
  ] as const) {
    assert.ok(Number.isInteger(ttl) && ttl > 0, `${name} cache has a positive TTL`);
    assert.ok(ttl <= 5_000, `${name} cache TTL is at most 5 seconds, got ${ttl} ms`);
  }
});
