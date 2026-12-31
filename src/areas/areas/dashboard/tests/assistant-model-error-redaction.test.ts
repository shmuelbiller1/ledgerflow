import test from 'node:test';
import assert from 'node:assert/strict';
import { redactProviderError } from '../server/services/assistantTurn';

test('a provider error is logged without keys, tokens, emails or query strings', () => {
  const out = redactProviderError(new Error('Model endpoint answered 401: {"error":"bad key sk-abcDEF1234567890abcdef1234 for a.b@example.com","url":"https://x.io/v1?key=AIzaSyABCDEFGHIJKLMNOPQRSTUVWX"} Bearer tok123'));
  for (const leak of ['abcDEF1234567890', 'a.b@example.com', 'AIzaSy', 'tok123']) assert.ok(!out.includes(leak), `${leak} leaked: ${out}`);
  assert.match(out, /^Error: Model endpoint answered 401/);
});

test('a long error is cut to 300 characters', () => {
  assert.ok(redactProviderError(new Error('x '.repeat(400))).length <= 300);
});
