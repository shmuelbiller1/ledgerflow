import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fetchWithTimeout, FetchTimeoutError } from '../lib/fetchWithTimeout';

/** F-26 (client half): the client's outside calls cannot hang the UI. */

test('F-26: a request that never answers is aborted with a quotable error', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const originalFetch = globalThis.fetch;
  // A fetch that never resolves but honours the abort signal, like a stalled connection.
  globalThis.fetch = ((_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      });
    })) as typeof fetch;
  try {
    const pending = fetchWithTimeout('/api/ai/process', { method: 'POST' }, 120_000);
    // let the call reach the mocked fetch before the timer fires
    await Promise.resolve();
    mock.timers.tick(120_000);
    await assert.rejects(
      pending,
      (err: unknown) => err instanceof FetchTimeoutError && /120 seconds/.test((err as Error).message),
      'the stalled call must fail with the timeout error, not hang',
    );
  } finally {
    globalThis.fetch = originalFetch;
    mock.timers.reset();
  }
});

test('F-26: a request that answers normally returns its response', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (() => Promise.resolve(
    new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }),
  )) as typeof fetch;
  try {
    const response = await fetchWithTimeout('/api/ai/process', { method: 'POST' }, 120_000);
    assert.equal(response.ok, true);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.deepEqual(await response.json(), { ok: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('F-26: a network failure that is not a timeout is passed through unchanged', async () => {
  const originalFetch = globalThis.fetch;
  const networkError = new TypeError('Failed to fetch');
  globalThis.fetch = (() => Promise.reject(networkError)) as typeof fetch;
  try {
    await assert.rejects(
      fetchWithTimeout('/api/ai/process', { method: 'POST' }, 120_000),
      (err: unknown) => err === networkError,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('F-26: a body that stalls after the headers is bounded by the deadline', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const originalFetch = globalThis.fetch;
  // Headers arrive immediately, but the body stream never sends its end — a stalled JSON response.
  const encoder = new TextEncoder();
  const stalledBody = new ReadableStream<Uint8Array>({
    start(controller) {
      // send a partial chunk, then never close
      controller.enqueue(encoder.encode('{"partial":'));
    },
  });
  globalThis.fetch = (() => Promise.resolve(new Response(stalledBody, { status: 200 }))) as typeof fetch;
  try {
    const pending = fetchWithTimeout('/api/ai/process', { method: 'POST' }, 120_000);
    // let the response (and the partial body chunk) arrive before the deadline fires
    await Promise.resolve();
    await Promise.resolve();
    mock.timers.tick(120_000);
    await assert.rejects(
      pending.then(r => r.json()),
      (err: unknown) => err instanceof FetchTimeoutError && /120 seconds/.test((err as Error).message),
      'a stalled body must be bounded by the deadline, not hang on response.json()',
    );
  } finally {
    globalThis.fetch = originalFetch;
    mock.timers.reset();
  }
});
