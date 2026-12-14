/**
 * Prompt 2, part 3 — "one way to act": `runCommand` is where a screen's request to its own server goes.
 *
 * The point of the ratchet on hand-typed `fetch('/api/…')` is not style. Every screen that types its
 * own address also types its own token header, its own `res.ok` check and its own reading of
 * `data.message`, and they disagree: some show the server's words, some show "That did not work", some
 * crash on a body that is not JSON. These tests pin the one behaviour they all get when they move.
 */
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runBlobCommand, runCommand, runWrite, writeWasAccepted, commandErrorMessage, ServerCommandError } from '../lib/runCommand';

const realFetch = globalThis.fetch;
const calls: Array<{ url: string; init: RequestInit }> = [];

function answer(status: number, body: unknown) {
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return {
      ok: status >= 200 && status < 300,
      status,
      // runCommand reads the text first so an empty answer is distinguishable from a cut connection;
      // `json` stays for the refusal path, which reads a best-effort body from the response
      text: async () => (body === undefined ? '' : JSON.stringify(body)),
      json: async () => body,
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

/**
 * Capture the headers of one call. Four tests check what a single request carried, and each had its
 * own copy of this stub — the kind of duplication that, when Sonar flags it, is worth removing rather
 * than waiving.
 */
function captureHeaders() {
  const sent: { value: Record<string, string> } = { value: {} };
  globalThis.fetch = (async (_path: string, init: RequestInit) => {
    sent.value = init.headers as Record<string, string>;
    return { ok: true, status: 200, text: async () => '', json: async () => ({}) };
  }) as unknown as typeof fetch;
  return sent;
}

beforeEach(() => { calls.length = 0; });
afterEach(() => { globalThis.fetch = realFetch; });

describe('runCommand is the one place a screen calls its server', () => {

  test('binary downloads use the same request envelope and preserve bytes', async () => {
    const controller = new AbortController();
    const bytes = new Uint8Array([0, 255, 42]);
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(bytes, { headers: { 'Content-Type': 'application/octet-stream' } });
    }) as unknown as typeof fetch;
    const result = await runBlobCommand({
      path: '/api/v1/report', method: 'POST', token: 't', body: { report: 'ledger' },
      headers: { 'Idempotency-Key': 'export-key' }, signal: controller.signal,
    });
    assert.deepEqual(new Uint8Array(await result.arrayBuffer()), bytes);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/v1/report');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.body, '{"report":"ledger"}');
    assert.equal(calls[0].init.signal, controller.signal);
    assert.deepEqual(calls[0].init.headers, {
      'Content-Type': 'application/json', Authorization: 'Bearer t', 'Idempotency-Key': 'export-key',
    });
  });

  test('JSON and binary refusals retain the same request id, status, retry delay and message', async () => {
    for (const send of [runCommand, runBlobCommand]) {
      globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'Try later' }), {
        status: 429, headers: { 'Retry-After': '3', 'x-request-id': 'req-export' },
      })) as typeof fetch;
      await assert.rejects(send({ path: '/api/v1/report', token: null }), error => {
        assert.ok(error instanceof ServerCommandError);
        assert.equal(error.status, 429);
        assert.equal(error.message, 'Try later');
        assert.equal(error.requestId, 'req-export');
        assert.equal(error.retryAfter, '3');
        assert.equal(error.accepted, false);
        return true;
      });
    }
  });

  test('binary public and multipart requests neither attach a session nor override the multipart boundary', async () => {
    const form = new FormData();
    form.append('file', new Blob(['contents']), 'report.txt');
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('report');
    }) as unknown as typeof fetch;
    await runBlobCommand({ path: '/api/v1/report', method: 'POST', token: null, form });
    assert.equal(calls[0].init.body, form);
    assert.deepEqual(calls[0].init.headers, {});
  });

  test('it sends the token, the method and the JSON body the screen asked for', async () => {
    answer(200, { ok: true });
    const result = await runCommand({
      path: '/api/v1/workspaces/w1/assets/a1/in-service',
      method: 'POST',
      body: { date: '2026-01-01' },
      token: 'test-token',
    });
    assert.deepEqual(result, { ok: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/api/v1/workspaces/w1/assets/a1/in-service');
    assert.equal(calls[0].init.method, 'POST');
    assert.equal(calls[0].init.body, JSON.stringify({ date: '2026-01-01' }));
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer test-token');
    assert.equal(headers['Content-Type'], 'application/json');
  });

  test('a 200 with an empty body is an answer of null, not a cut connection', async () => {
    // Routes answer a write with 200 and no content. The hand-typed calls this replaced read those
    // with `res.json().catch(() => ({}))`; treating "no body" as a failure broke every caller of such
    // a route while looking like a network fault. A body that stops mid-JSON is still a failure.
    answer(200, undefined);
    assert.equal(await runCommand({ path: '/api/v1/x', method: 'POST', body: {}, token: 't' }), null);
  });

  test('a body cut off mid-JSON still fails, so an export cannot silently become empty', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      text: async () => '{"rows": [1, 2',
    }) as unknown as Response) as unknown as typeof fetch;
    await assert.rejects(
      runCommand({ path: '/api/v1/x', token: 't' }),
      (err: unknown) => err instanceof ServerCommandError && /cut off/.test(err.message),
    );
  });

  test('a cut-off answer is marked accepted, so a caller does not submit the write again', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 201,
      text: async () => '{"transaction": {"id": "t1"',
    }) as unknown as Response) as unknown as typeof fetch;
    await assert.rejects(runCommand({ path: '/api/v1/transactions', method: 'POST', token: 't' }), (err: unknown) => {
      // the entry was committed: a loan schedule must still mark the installment paid, and a journal
      // dialog must not keep the form open for a second submission with a fresh id
      assert.ok(err instanceof ServerCommandError);
      assert.equal(err.accepted, true);
      // but a refused request is not accepted — retrying that one is right
      return true;
    });
    answer(409, { code: 'CONFLICT' });
    await assert.rejects(runCommand({ path: '/api/v1/x', method: 'POST', token: 't' }), (err: unknown) => {
      assert.ok(err instanceof ServerCommandError);
      assert.equal(err.accepted, false);
      return true;
    });
  });

  test('a refusal carries the server request id when the answer had one (F-22)', async () => {
    globalThis.fetch = (async () => ({
      ok: false,
      status: 500,
      headers: { get: (name: string) => (name === 'x-request-id' ? 'req-7f3a' : null) },
      json: async () => ({ message: 'Internal Server Error' }),
    }) as unknown as Response) as unknown as typeof fetch;
    await assert.rejects(
      () => runCommand({ path: '/api/v1/x', method: 'POST', token: 't' }),
      (error: unknown) => {
        assert.ok(error instanceof ServerCommandError);
        assert.equal(error.requestId, 'req-7f3a');
        return true;
      },
    );
  });

  test('a response with no readable headers falls back to body.requestId when present, or undefined otherwise', async () => {
    answer(409, { status: 'error', message: 'Period locked', requestId: 'req-body-fallback-99' });
    await assert.rejects(
      () => runCommand({ path: '/api/v1/x', token: 't' }),
      (error: unknown) => {
        assert.ok(error instanceof ServerCommandError);
        assert.equal(error.requestId, 'req-body-fallback-99');
        return true;
      },
    );

    answer(500, { message: 'boom' }); // neither headers nor body.requestId
    await assert.rejects(
      () => runCommand({ path: '/api/v1/x', token: 't' }),
      (error: unknown) => {
        assert.ok(error instanceof ServerCommandError);
        assert.equal(error.requestId, undefined);
        return true;
      },
    );
  });

  test('a GET sends no body and no content type', async () => {
    answer(200, { rows: [] });
    await runCommand({ path: '/api/v1/thing', token: 't' });
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.body, undefined);
    assert.equal((calls[0].init.headers as Record<string, string>)['Content-Type'], undefined);
  });

  test('a refusal carries the status and the server’s own words', async () => {
    answer(422, { message: 'The date is in a closed month' });
    await assert.rejects(
      () => runCommand({ path: '/api/v1/thing', method: 'POST', body: {}, token: 't' }),
      (error: unknown) => {
        assert.ok(error instanceof ServerCommandError);
        assert.equal(error.status, 422);
        assert.equal(error.message, 'The date is in a closed month');
        return true;
      },
    );
  });

  test('a route that answers { error } keeps its explanation, not a status code', async () => {
    // every inventory route answers this way — a delivery refused for stock says exactly why, and that
    // sentence is the only thing that tells the person what to change
    answer(409, { error: 'Only 3 left on that order' });
    await assert.rejects(
      () => runCommand({ path: '/api/v1/inventory/deliveries/x', method: 'POST', body: {}, token: 't' }),
      (error: unknown) => error instanceof ServerCommandError && error.message === 'Only 3 left on that order',
    );
  });

  test('`message` wins when a body carries both, and an empty one falls through to `error`', async () => {
    answer(400, { message: 'Check the fields', error: 'zod: path' });
    await assert.rejects(() => runCommand({ path: '/api/v1/x', token: 't' }), /Check the fields/);
    answer(400, { message: '   ', error: 'The date is in a closed month' });
    await assert.rejects(() => runCommand({ path: '/api/v1/x', token: 't' }), /closed month/);
  });

  test('a refusal with no message still says something usable', async () => {
    answer(500, {});
    await assert.rejects(
      () => runCommand({ path: '/api/v1/thing', token: 't' }),
      (error: unknown) => error instanceof ServerCommandError && error.message === 'The server answered 500',
    );
  });

  test('a body that is not JSON does not crash the screen', async () => {
    globalThis.fetch = (async () => ({
      ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <'); },
    })) as unknown as typeof fetch;
    await assert.rejects(
      () => runCommand({ path: '/api/v1/thing', token: 't' }),
      (error: unknown) => error instanceof ServerCommandError && error.status === 502,
    );
  });

  test('`parse` shapes the answer, so a screen gets what it expects or an error', async () => {
    answer(200, { ids: ['a', 'b'] });
    const ids = await runCommand({ path: '/api/v1/thing', token: 't', parse: raw => (raw as { ids: string[] }).ids });
    assert.deepEqual(ids, ['a', 'b']);
  });

  test('the message a person reads separates a dead session from a refused action', () => {
    assert.match(commandErrorMessage(new ServerCommandError(401, 'nope')), /session has ended/i);
    assert.match(commandErrorMessage(new ServerCommandError(403, 'nope')), /role cannot do that/i);
    // but a 403 that carries an instruction the person can act on keeps the server's words
    assert.match(
      commandErrorMessage(new ServerCommandError(403, 'Access Denied: Please verify your email protocol.')),
      /verify your email/i,
    );
    assert.match(
      commandErrorMessage(new ServerCommandError(403, 'Set up two-step login to continue')),
      /two-step login/i,
    );
    assert.equal(commandErrorMessage(new ServerCommandError(422, 'Closed month')), 'Closed month');
    assert.equal(commandErrorMessage('boom'), 'boom');
    assert.equal(commandErrorMessage(undefined), 'That did not work');
  });

  test('known authentication refusals explain the next step in the selected language', async () => {
    for (const [message, english, hebrew] of [
      ['Access Denied: Please verify your email protocol.', /verify your email address/i, /אימות.*הדוא״ל/],
      ['Verify your email address first, then open the invitation again.', /open the invitation again/i, /לפתוח שוב את ההזמנה/],
      ['A workspace you belong to requires two-step login: set up an authenticator app to continue', /authenticator app/i, /אפליקציית אימות/],
    ] as const) {
      answer(403, { status: 'error', message });
      await assert.rejects(runCommand({ path: '/api/v1/test', token: 'test-token' }), error => {
        assert.ok(error instanceof ServerCommandError);
        assert.equal(error.message, message, 'retain original refusal for callers');
        assert.match(commandErrorMessage(error), english);
        assert.match(commandErrorMessage(error, 'he'), hebrew);
        return true;
      });
    }
  });

  test('extra headers are sent, so an idempotency key survives the move off hand-typed calls', async () => {
    const sent = captureHeaders();
    await runCommand({
      path: '/api/v1/transactions',
      method: 'POST',
      body: { transaction: {} },
      token: 't',
      headers: { 'Idempotency-Key': 'abc' },
    });
    assert.equal(sent.value['Idempotency-Key'], 'abc');
    // and adding one does not drop the token or the content type
    assert.equal(sent.value.Authorization, 'Bearer t');
    assert.equal(sent.value['Content-Type'], 'application/json');
  });

  test('rawBody sends already-serialized text as-is, which a backup restore needs', async () => {
    let sent: string | undefined;
    globalThis.fetch = (async (_path: string, init: RequestInit) => {
      sent = init.body as string;
      return { ok: true, status: 200, text: async () => '{"message":"restored"}', json: async () => ({ message: 'restored' }) };
    }) as unknown as typeof fetch;
    const text = '{"schemaVersion":1,"transactions":[]}';
    await runCommand({ path: '/api/v1/workspaces/w/restore', method: 'POST', rawBody: text, token: 't' });
    // exactly the file's bytes: not JSON.stringify'd into a quoted string
    assert.equal(sent, text);
  });

  test('a file upload sets no Content-Type of its own, so the multipart boundary survives', async () => {
    let init: RequestInit = {};
    globalThis.fetch = (async (_path: string, i: RequestInit) => {
      init = i;
      return { ok: true, status: 200, text: async () => '{"rows":[]}', json: async () => ({ rows: [] }) };
    }) as unknown as typeof fetch;
    const form = new FormData();
    form.append('workspaceId', 'w');
    await runCommand({ path: '/api/upload-bank-csv', method: 'POST', form, token: 't' });
    const headers = init.headers as Record<string, string>;
    // the browser must add `multipart/form-data; boundary=...` itself
    assert.equal(headers['Content-Type'], undefined);
    assert.ok(init.body instanceof FormData);
    assert.equal(headers.Authorization, 'Bearer t');
  });

  test('a null token means no session, so no credentials are attached', async () => {
    const sent = captureHeaders();
    await runCommand({ path: '/api/v1/invoices/public/abc', token: null });
    // the whole point: a public page asking as a visitor must not send the visitor's own session
    assert.equal(sent.value.Authorization, undefined);
  });

  test('a 200 whose body was cut off fails instead of reporting an empty success', async () => {
    globalThis.fetch = (async () => ({
      ok: true, status: 200, text: async () => '{"rows": [1, 2', json: async () => { throw new SyntaxError('Unexpected end of JSON input'); },
    })) as unknown as typeof fetch;
    // `{}` here would let a backup export write an empty archive and call it verified
    await assert.rejects(
      () => runCommand({ path: '/api/v1/workspaces/w/export', token: 't' }),
      (error: unknown) => error instanceof ServerCommandError && /cut off/i.test(error.message),
    );
  });

  test('a raw body still says it is JSON, which is what the restore route reads', async () => {
    const sent = captureHeaders();
    await runCommand({ path: '/api/v1/workspaces/w/restore', method: 'POST', rawBody: '{}', token: 't' });
    // without this the request goes out as text/plain and the route cannot read it as the backup
    assert.equal(sent.value['Content-Type'], 'application/json');
  });

  /**
   * A write is not the same promise as a read. When a 2xx arrives with a body cut in half, the server has
   * already committed the entry — and the hand-typed calls these replaced all shrugged at that
   * (`res.json().catch(() => ({}))`). A wrapper that instead *fails* here is worse than the code it replaced:
   * it tells the person "try again", and trying again posts the same invoice a second time.
   */
  test('a write whose answer was cut off is committed, and says so', async () => {
    globalThis.fetch = (async () => ({
      ok: true, status: 200, text: async () => '{"saved": tr', json: async () => { throw new SyntaxError('cut'); },
    })) as unknown as typeof fetch;
    const failure = await runCommand({ path: '/api/v1/transactions', method: 'POST', body: {}, token: 't' })
      .then(() => null, (error: unknown) => error);
    assert.ok(failure instanceof ServerCommandError);
    // the distinction a write path needs: it happened, only the answer did not arrive
    assert.equal(writeWasAccepted(failure), true);
  });

  test('runWrite reads a cut-off answer as done, and still throws a refusal', async () => {
    globalThis.fetch = (async () => ({
      ok: true, status: 200, text: async () => '{"budgetWarnings": [', json: async () => { throw new SyntaxError('cut'); },
    })) as unknown as typeof fetch;
    assert.deepEqual(await runWrite({ path: '/api/v1/transactions', method: 'POST', body: {}, token: 't' }), {});

    answer(409, { message: 'The period is locked' });
    // a refusal means the write did *not* happen — swallowing it would lose the only sentence explaining why
    await assert.rejects(
      () => runWrite({ path: '/api/v1/transactions', method: 'POST', body: {}, token: 't' }),
      (error: unknown) => error instanceof ServerCommandError && error.status === 409,
    );
  });

  test('an ordinary answer is not affected by either', async () => {
    answer(200, { changed: 2 });
    assert.deepEqual(await runWrite({ path: '/api/v1/transactions/batch', method: 'POST', body: {}, token: 't' }), { changed: 2 });
    assert.equal(writeWasAccepted(new Error('network')), false);
  });

  test('F-22: 5xx server failures surface requestId in commandErrorMessage (EN and HE) without polluting 4xx refusals or duplicating existing ids', async () => {
    globalThis.fetch = (async () => new Response(JSON.stringify({ status: 'error', message: 'Could not read the balances', requestId: 'req-body-500' }), {
      status: 500,
    })) as typeof fetch;
    let caught: unknown;
    try {
      await runCommand({ path: '/api/v1/balances', token: 't' });
    } catch (err) {
      caught = err;
    }
    assert.ok(caught instanceof ServerCommandError);
    assert.equal(caught.status, 500);
    assert.equal(caught.requestId, 'req-body-500');
    assert.equal(commandErrorMessage(caught, 'en'), 'Could not read the balances (Reference req-body-500)');
    assert.equal(commandErrorMessage(caught, 'he'), 'Could not read the balances (מזהה פנייה req-body-500)');
    assert.equal(
      commandErrorMessage(new ServerCommandError(502, 'Gateway error (Reference req-dup-01)', undefined, false, null, 'req-dup-01'), 'en'),
      'Gateway error (Reference req-dup-01)',
    );
    assert.equal(
      commandErrorMessage(new ServerCommandError(422, 'Closed month', undefined, false, null, 'req-422-id'), 'en'),
      'Closed month',
    );
  });

  test('stalled GET, idempotent POST, non-idempotent POST, and blob downloads abort at timeoutMs while caller AbortController cancellations pass through', async () => {
    const hangs: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    });
    globalThis.fetch = hangs;
    const keepAlive = setInterval(() => {}, 200);
    try {
      // 1. Safe GET read timeout -> REQUEST_TIMEOUT (EN + HE)
      let getErr: unknown;
      try {
        await runCommand({ path: '/api/v1/reports', token: 't', timeoutMs: 25 });
      } catch (err) {
        getErr = err;
      }
      assert.ok(getErr instanceof ServerCommandError);
      assert.equal(getErr.status, 408);
      assert.equal(getErr.accepted, false);
      assert.deepEqual(getErr.body, { code: 'REQUEST_TIMEOUT' });
      assert.match(commandErrorMessage(getErr, 'en'), /took too long.*try again/i);
      assert.match(commandErrorMessage(getErr, 'he'), /השרת לא ענה בזמן.*נסו שוב/);

      // 2. Idempotent POST (x-operation-id AND mixed Idempotency-Key) -> REQUEST_TIMEOUT
      for (const headers of [
        { 'x-operation-id': 'op-123' },
        { 'X-Trace': 'trace-1', 'Idempotency-Key': 'ik-456' },
      ] as Array<Record<string, string>>) {
        let idemErr: unknown;
        try {
          await runCommand({
            path: '/api/v1/transactions',
            method: 'POST',
            body: {},
            token: 't',
            headers,
            timeoutMs: 25,
          });
        } catch (err) {
          idemErr = err;
        }
        assert.ok(idemErr instanceof ServerCommandError);
        assert.deepEqual(idemErr.body, { code: 'REQUEST_TIMEOUT' });
      }

      // 3. Non-idempotent POST (no headers, unrelated header, or blank Idempotency-Key) -> REQUEST_TIMEOUT_CHECK_FIRST
      for (const headers of [undefined, { 'X-Trace': 'trace-only' }, { 'Idempotency-Key': '   ' }] as Array<Record<string, string> | undefined>) {
        let unsafeWriteErr: unknown;
        try {
          await runWrite({ path: '/api/v1/legacy-write', method: 'POST', body: {}, token: 't', headers, timeoutMs: 25 });
        } catch (err) {
          unsafeWriteErr = err;
        }
        assert.ok(unsafeWriteErr instanceof ServerCommandError);
        assert.equal(unsafeWriteErr.status, 408);
        assert.equal(unsafeWriteErr.accepted, false);
        assert.deepEqual(unsafeWriteErr.body, { code: 'REQUEST_TIMEOUT_CHECK_FIRST' });
        assert.match(commandErrorMessage(unsafeWriteErr, 'en'), /Reload and check whether your change was saved/i);
        assert.match(commandErrorMessage(unsafeWriteErr, 'he'), /רעננו ובדקו אם השינוי נשמר/);
      }

      // 4. Binary blob download timeout -> REQUEST_TIMEOUT
      let blobErr: unknown;
      try {
        await runBlobCommand({ path: '/api/v1/export.xlsx', token: 't', timeoutMs: 25 });
      } catch (err) {
        blobErr = err;
      }
      assert.ok(blobErr instanceof ServerCommandError);
      assert.deepEqual(blobErr.body, { code: 'REQUEST_TIMEOUT' });

      // 5. Caller's own AbortController + explicit timeoutMs: deadline firing converts to 408; caller abort preserves caller error
      const idleCaller = new AbortController();
      await assert.rejects(
        () => runCommand({ path: '/api/v1/reports', token: 't', signal: idleCaller.signal, timeoutMs: 25 }),
        (err: unknown) => err instanceof ServerCommandError && err.status === 408,
      );

      const callerAbort = new AbortController();
      setTimeout(() => callerAbort.abort(new Error('unmounted')), 10);
      await assert.rejects(
        () => runCommand({ path: '/api/v1/reports', token: 't', signal: callerAbort.signal, timeoutMs: 500 }),
        (err: unknown) => !(err instanceof ServerCommandError) && err instanceof Error && /unmounted/.test(err.message),
      );
    } finally {
      clearInterval(keepAlive);
    }

    // 6. timeoutMs <= 0 leaves init.signal undefined when no caller signal was supplied, and raw 408 without timeout code keeps server message
    answer(200, { ok: true });
    await runCommand({ path: '/api/v1/no-deadline', token: 't', timeoutMs: 0 });
    assert.equal(calls.at(-1)?.init.signal, undefined);
    answer(200, { ok: true });
    await runCommand({ path: '/api/v1/no-deadline-neg', token: 't', timeoutMs: -1 });
    assert.equal(calls.at(-1)?.init.signal, undefined);
    assert.equal(commandErrorMessage(new ServerCommandError(408, 'Upstream proxy timed out', undefined, false), 'en'), 'Upstream proxy timed out');
  });
});
