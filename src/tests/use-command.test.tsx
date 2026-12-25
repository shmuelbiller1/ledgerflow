/**
 * Prompt 2, part 3 — one way to act. `runCommand` sends the request; `useCommand(name)` is the half a
 * screen uses: it knows the address from the generated manifest, refuses to send twice, and turns a
 * refusal into the sentence the command itself offers instead of "that did not work".
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { act } from 'react';
import { useCommand } from '../hooks/useCommand';
import { COMMAND_MANIFEST } from '../lib/commands.generated';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { loadAreaText } from '../locales/load';
import { setChosenLanguage } from '../locales/table';

/**
 * A workspace this person owns, which is what every real screen has behind it: `useCurrentRole` reads
 * the session, and with no workspace it answers "viewer" — correctly, because there is nothing to act
 * on. A test that skipped this would only ever be exercising the refusal path.
 */
const WORKSPACE = 'ws-test';
const OWNER = { uid: 'owner-uid', email: 'owner@example.test', displayName: 'Owner' };
function signedInAsOwner() {
  useAuthStore.setState({
    user: OWNER as never,
    currentWorkspaceId: WORKSPACE,
    workspaces: [{ id: WORKSPACE, uid: OWNER.uid, name: 'Test Books', members: [OWNER.uid] }] as never,
  });
}

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

function answers(status: number, body: unknown, onCall?: (url: string, init: RequestInit) => void) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    onCall?.(url, init);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => (body === undefined ? '' : JSON.stringify(body)),
      json: async () => body,
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

describe('useCommand(name) is how a screen acts', () => {
  test.beforeEach(() => signedInAsOwner());
  test('the address comes from the manifest, so a screen never types it', async () => {
    const calls = answers(200, { status: 'success', data: { id: 'c1' } });
    const { result } = renderHook(() => useCommand('customer.create'));
    await act(async () => { await result.current.run({ customer: { name: 'Acme' } }); });
    assert.equal(calls[0].url, '/api/v1/commands/customer.create');
    assert.equal(calls[0].init.method, 'POST');
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), { workspaceId: WORKSPACE, input: { customer: { name: 'Acme' } } });
  });

  test('PREV-1: each press carries its own idempotency key, so a request re-sent on the way is recorded once', async () => {
    const calls = answers(200, { status: 'success', data: { id: 'c1' } });
    const { result } = renderHook(() => useCommand('customer.create'));
    await act(async () => { await result.current.run({ customer: { name: 'Acme' } }); });
    await act(async () => { await result.current.run({ customer: { name: 'Acme' } }); });
    const keys = calls.map(call => (call.init.headers as Record<string, string>)['Idempotency-Key']);
    assert.equal(keys.length, 2);
    assert.ok(keys.every(key => /^[0-9a-f]{32}$/.test(key)), 'a key on every request');
    assert.notEqual(keys[0], keys[1], 'a second press is a new intent, with a new key');
  });

  test('a refusal reads as the command’s own sentence and the next step it offers', async () => {
    // the manifest carries, per refusal code, what it means and what to do next; a dead end that only
    // says "that did not work" is the thing this replaces
    answers(409, { status: 'error', code: 'CONFLICT', message: 'The customer changed.' });
    const { result } = renderHook(() => useCommand('customer.update'));
    await act(async () => { await result.current.run({ customer: { id: 'c1' } }); });
    await waitFor(() => assert.ok(result.current.refusal));
    assert.equal(result.current.refusal?.code, 'CONFLICT');
    // the server's sentence and the plain words for its code, on the first refusal of a visit too
    assert.equal(result.current.refusal?.message, 'The customer changed. Refresh to see the latest version, then make your change again.');
    assert.ok(result.current.refusal?.next, 'a refusal that has an offered next step shows it');
  });

  test('the next step offered comes from the command, and is a command that exists', () => {
  // A screen must not invent a workflow. `invoice.create` declares "Record a payment"; the hook hands
  // it back as a command name, so the screen can look it up and check the role before offering it.
  const { result } = renderHook(() => useCommand('invoice.create'));
  assert.deepEqual(result.current.next, [{ command: 'payment.receive', label: 'Record a payment' }]);
  // and the offered command is real: it is in the same manifest the address comes from
  assert.ok(COMMAND_MANIFEST.some(command => command.name === result.current.next[0].command));
  // a command that declares nothing offers nothing, rather than a guessed step
  const none = renderHook(() => useCommand('invoice.delete'));
  assert.deepEqual(none.result.current.next, []);
});

test('a role that cannot run the command is told so before a request is made', async () => {
  // The manifest carries the roles, so the answer is known without filling in a form and waiting for
  // the server to refuse. Nothing is sent at all.
  const calls = answers(200, {});
  useAuthStore.setState({ currentWorkspaceId: WORKSPACE, user: { uid: 'viewer-uid', email: 'v@example.test' } as never });
  useAuthStore.setState({
    workspaces: [{ id: WORKSPACE, uid: OWNER.uid, name: 'Test Books', members: [OWNER.uid], roles: { 'viewer-uid': 'viewer' } }] as never,
  });
  const { result } = renderHook(() => useCommand('invoice.delete'));
  await act(async () => { await result.current.run({ id: 'inv-1' }); });
  assert.equal(calls.length, 0, 'a refused role never reaches the network');
  assert.equal(result.current.refusal?.code, 'ROLE_REQUIRED');
  assert.match(result.current.refusal?.message || '', /role cannot do that/);
  assert.ok(result.current.refusal?.next, 'and says who can');
});

test('a request that never reached the server says so, rather than blaming a code', async () => {
    globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as unknown as typeof fetch;
    const { result } = renderHook(() => useCommand('invoice.create'));
    await act(async () => { await result.current.run({ invoice: {} }); });
    await waitFor(() => assert.ok(result.current.refusal));
    assert.match(result.current.refusal?.message || '', /connection|network|did not work/i);
    assert.equal(result.current.refusal?.code, undefined);
  });

  test('a second press while the first is in flight does not send the command twice', async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const calls: string[] = [];
    globalThis.fetch = (async (url: string) => {
      calls.push(url);
      await gate;
      return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) } as unknown as Response;
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useCommand('payment.receive'));
    await act(async () => {
      const first = result.current.run({ payment: {} });
      const second = result.current.run({ payment: {} });
      release?.();
      await Promise.all([first, second]);
    });
    assert.equal(calls.length, 1, 'one intent, one request');
  });

  test('an unknown command name fails loudly instead of requesting a made-up address', () => {
    assert.throws(() => renderHook(() => useCommand('invented.command')), /not a registered command/);
  });

  test('a hung command socket clears saving at timeoutMs and explains safe idempotent retry, and a 500 includes its Reference id', async () => {
    globalThis.fetch = ((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    })) as typeof fetch;
    const keepAlive = setInterval(() => {}, 200);
    try {
      const { result } = renderHook(() => useCommand('customer.create', { timeoutMs: 25 }));
      let out: Record<string, unknown> | null = { unexpected: true };
      await act(async () => {
        out = await result.current.run({ customer: { name: 'Stalled Co' } });
      });
      assert.equal(out, null);
      assert.equal(result.current.saving, false, 'saving indicator is released so the button is never stuck');
      assert.equal(result.current.refusal?.code, 'REQUEST_TIMEOUT');
      assert.match(result.current.refusal?.message || '', /took too long/i);
      assert.match(result.current.refusal?.next || '', /same details will not save it twice/i);

      const prevLang = useUIStore.getState().language;
      useUIStore.setState({ language: 'he' });
      setChosenLanguage('he'); // what main.tsx does when the saved language changes
      await loadAreaText('he', 'actions'); // a reader has the column by the time a command answers
      try {
        await act(async () => {
          await result.current.run({ customer: { name: 'Stalled Co HE' } });
        });
        assert.match(result.current.refusal?.next || '', /לא תשמור פעמיים/);
      } finally {
        useUIStore.setState({ language: prevLang });
        setChosenLanguage(prevLang);
      }
    } finally {
      clearInterval(keepAlive);
    }

    globalThis.fetch = (async () => new Response(
      JSON.stringify({ status: 'error', code: 'UNMAPPED_CUSTOM_CODE', message: 'Custom domain error' }),
      { status: 422 },
    )) as typeof fetch;
    const { result: unmapped } = renderHook(() => useCommand('customer.create'));
    await act(async () => {
      await unmapped.current.run({ customer: { name: 'Acme' } });
    });
    assert.equal(unmapped.current.refusal?.code, 'UNMAPPED_CUSTOM_CODE');
    assert.equal(unmapped.current.refusal?.next, undefined);

    globalThis.fetch = (async () => new Response(
      JSON.stringify({ status: 'error', message: 'Database connection reset', requestId: 'req-cmd-500-99' }),
      { status: 500 },
    )) as typeof fetch;
    const { result: fiveHundred } = renderHook(() => useCommand('customer.create'));
    await act(async () => {
      await fiveHundred.current.run({ customer: { name: 'Acme' } });
    });
    assert.equal(fiveHundred.current.saving, false);
    assert.equal(fiveHundred.current.refusal?.message, 'Database connection reset (Reference req-cmd-500-99)');
  });
});

describe('#1316 H3: a retry after no answer re-sends the same idempotency key', () => {
  test.beforeEach(() => signedInAsOwner());
  const keyOf = (init: RequestInit) => (init.headers as Record<string, string>)['Idempotency-Key'];

  test('a timed-out press, then the same input again, sends the same key; other input or a new press after an answer gets a new one', async () => {
    const keys: string[] = [];
    let hang = true;
    globalThis.fetch = ((_url: string, init?: RequestInit) => {
      keys.push(keyOf(init!));
      if (!hang) return Promise.resolve({ ok: true, status: 200, text: async () => '{}', json: async () => ({ status: 'success', data: {} }) } as unknown as Response);
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
      });
    }) as typeof fetch;
    const keepAlive = setInterval(() => {}, 200);
    try {
      const { result } = renderHook(() => useCommand('payment.receive', { timeoutMs: 25 }));
      await act(async () => { await result.current.run({ payment: { amountCents: 1000 } }); });
      assert.equal(result.current.refusal?.code, 'REQUEST_TIMEOUT');
      await act(async () => { await result.current.run({ payment: { amountCents: 1000 } }); });
      assert.equal(keys[1], keys[0], 'the retry of an unanswered press is the same operation');
      await act(async () => { await result.current.run({ payment: { amountCents: 2000 } }); });
      assert.notEqual(keys[2], keys[1], 'changed input is a new intent');
      hang = false;
      await act(async () => { await result.current.run({ payment: { amountCents: 2000 } }); });
      assert.equal(keys[3], keys[2], 'still unanswered before this press, so the same key again');
      await act(async () => { await result.current.run({ payment: { amountCents: 2000 } }); });
      assert.notEqual(keys[4], keys[3], 'after an answer, the next press is a new intent');
    } finally {
      clearInterval(keepAlive);
    }
  });

  test('a dropped connection keeps the key for the same input too; a refusal from the server does not', async () => {
    const keys: string[] = [];
    let mode: 'drop' | 'refuse' = 'drop';
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      keys.push(keyOf(init));
      if (mode === 'drop') throw new TypeError('Failed to fetch');
      return { ok: false, status: 400, text: async () => '{}', json: async () => ({ code: 'INVALID_INPUT', error: 'no' }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useCommand('customer.create'));
    await act(async () => { await result.current.run({ customer: { name: 'Acme' } }); });
    assert.match(result.current.refusal?.next || '', /same details will not save it twice/);
    mode = 'refuse';
    await act(async () => { await result.current.run({ customer: { name: 'Acme' } }); });
    assert.equal(keys[1], keys[0]);
    await act(async () => { await result.current.run({ customer: { name: 'Acme' } }); });
    assert.notEqual(keys[2], keys[1], 'the server answered (a refusal), so the next press is new');
  });

  test('a 2xx whose body stops mid-read keeps the key: the command ran, so the same press again must replay, not write twice', async () => {
    const keys: string[] = [];
    let cut = true;
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      keys.push(keyOf(init));
      if (cut) return { ok: true, status: 200, headers: new Headers(), text: () => Promise.reject(new TypeError('network error')) } as unknown as Response;
      return { ok: true, status: 200, headers: new Headers(), text: async () => JSON.stringify({ status: 'success', data: {} }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const { result } = renderHook(() => useCommand('customer.create'));
    await act(async () => { await result.current.run({ customer: { name: 'Acme' } }); });
    assert.ok(result.current.refusal, 'the cut-off answer is reported');
    cut = false;
    await act(async () => { await result.current.run({ customer: { name: 'Acme' } }); });
    assert.equal(keys[1], keys[0]);
  });
});
