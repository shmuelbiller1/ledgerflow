/**
 * F-26: every call to an outside service has a deadline. Plain HTTP goes through safeFetch (its own timeout); the
 * SDK clients (Stripe, Plaid, Gemini) and the OpenAI-compatible model client take theirs from externalTimeouts.ts.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { openAiCompatibleClient } from '../server/services/openAiCompatibleClient';
import { allServerFilesWithEntry } from '../../scripts/source-sets.mjs';

const server = allServerFilesWithEntry(process.cwd(), { includeTests: true, includeGenerated: true, includeDeclarations: false })
  .filter(file => file.endsWith('.ts'))
  .map(file => ({ file, text: fs.readFileSync(file, 'utf8') }));

test('a model endpoint that never answers is cut off at the deadline', async () => {
  let aborted = false;
  const hangs: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => { aborted = true; reject(init.signal!.reason); });
  });
  const client = openAiCompatibleClient({ baseUrl: 'https://models.example.test/v1', fetchImpl: hangs, timeoutMs: 50 });
  const started = Date.now();
  // AbortSignal.timeout's timer does not keep the process alive on its own; this one does, for the wait only
  const keepAlive = setInterval(() => {}, 1_000);
  try {
    await assert.rejects(client.models.generateContent({ model: 'm', contents: [] }), /abort|timeout/i);
  } finally { clearInterval(keepAlive); }
  assert.ok(aborted, 'the request was aborted, not left running');
  assert.ok(Date.now() - started < 2_000);
});

test('every Stripe, Plaid and Gemini client in the server is created with a timeout', () => {
  const missing: string[] = [];
  for (const { file, text } of server) {
    for (const match of text.matchAll(/new (Stripe|GoogleGenAI)\(([^;]*?)\)(?: as|;|\)|,)/g)) {
      if (!/timeout/.test(match[2])) missing.push(`${file}: new ${match[1]}(${match[2].slice(0, 60)})`);
    }
    if (/new PlaidApi\(/.test(text) && !/timeout: EXTERNAL_TIMEOUT_MS\.plaid/.test(text)) missing.push(`${file}: new PlaidApi without a timeout`);
  }
  assert.deepEqual(missing, []);
});

test('no server code calls an outside address with bare fetch (safeFetch has the deadline)', () => {
  const bare = server.flatMap(({ file, text }) => text.split('\n').map((line, index) => ({ file, line: index + 1, text: line })))
    .filter(row => /(^|[^\w.])fetch\(/.test(row.text) && !/safeFetch|^\s*(\/\/|\*)|doFetch|fetchImpl/.test(row.text));
  assert.deepEqual(bare.map(row => `${row.file}:${row.line}`), []);
});
