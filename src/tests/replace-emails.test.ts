import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANY_EMAIL, LOG_EMAIL, UNICODE_EMAIL, findEmails, replaceEmails, type EmailShape } from '../lib/replaceEmails';

/** The expressions the scanner replaced. Kept here to show the matches did not change. */
const cases: Array<[string, EmailShape, RegExp]> = [
  ['unicode', UNICODE_EMAIL, /[\p{L}\p{N}._%+-]+@(?:[\p{L}\p{N}-]+\.)+[\p{L}]{2,}/gu],
  ['any', ANY_EMAIL, /[^\s@]+@[^\s@]+/g],
  ['log', LOG_EMAIL, /[\w.+-]+@[\w-]+(\.[\w-]+)+/g],
];
const PARTS = ['a', 'b7', '@', '.', '-', '_', '%', '+', ' ', '\n', ',', '<', 'com', 'é', 'ש', '𝒜', '😀'];

test('the scanner matches what the old expressions matched, over 20,000 mixed strings', () => {
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 20_000; i++) {
    const text = Array.from({ length: next(24) }, () => PARTS[next(PARTS.length)]).join('');
    for (const [name, shape, old] of cases) {
      assert.deepEqual(findEmails(text, shape), text.match(old) ?? [], `${name}: ${JSON.stringify(text)}`);
      assert.equal(replaceEmails(text, shape, () => '[email]'), text.replace(old, '[email]'), `${name}: ${JSON.stringify(text)}`);
    }
  }
});

test('an address that starts where the previous one ended is still masked', () => {
  assert.equal(replaceEmails('a@b.com.x@y.org', UNICODE_EMAIL, () => '[email]'), '[email][email]');
});

test('a long run with no address is scanned quickly', () => {
  const started = performance.now();
  for (const [, shape] of cases) findEmails(`${'a'.repeat(200_000)} @`, shape);
  assert.ok(performance.now() - started < 1000);
});
