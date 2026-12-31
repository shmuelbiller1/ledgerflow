/**
 * AI #3 P1: a fresh sign-in marker must exist before Supabase can fire its auth listener.
 * Supabase notifies `onAuthStateChange` while `setSession()` / `signInWithPassword()` is still
 * resolving, so App's listener calls `sessionStartEvent()` during that call. If the marker is set
 * only after the promise resolves, a real sign-in is recorded as `session_resumed`.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { getSupabase } from '../lib/db/client';
import {
  Auth,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  signInWithEmailAndPassword,
} from '../lib/db/auth';
import { sessionStartEvent } from '../areas/platform/domain/authSessionAudit';

function useStorage(): void {
  const values = new Map<string, string>();
  (globalThis as { sessionStorage?: Storage }).sessionStorage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => { values.clear(); },
    key: (index: number) => Array.from(values.keys())[index] ?? null,
    get length() { return values.size; },
  } as Storage;
}

const user = (id: string) => ({
  id,
  email: `${id}@example.test`,
  email_confirmed_at: '2026-01-01T00:00:00.000Z',
  user_metadata: {},
  app_metadata: { provider: 'email' },
  factors: [],
});

function mockSupabase(notifyDuring: 'setSession' | 'signInWithPassword', failSetSession = false): {
  getAuthEvent: () => ReturnType<typeof sessionStartEvent>;
  restore: () => void;
} {
  const sbAuth = getSupabase().auth as unknown as Record<string, unknown>;
  const original = {
    getSession: sbAuth.getSession,
    onAuthStateChange: sbAuth.onAuthStateChange,
    setSession: sbAuth.setSession,
    signInWithPassword: sbAuth.signInWithPassword,
  };
  const listener: { cb: ((event: string, session: unknown) => void) | null } = { cb: null };
  let event: ReturnType<typeof sessionStartEvent> = null;
  const sessionFor = (id: string, access: string) => ({
    access_token: access,
    refresh_token: 'rt-1',
    user: user(id),
  });
  sbAuth.getSession = async () => ({ data: { session: null }, error: null });
  sbAuth.onAuthStateChange = (cb: (event: string, session: unknown) => void) => {
    listener.cb = cb;
    return { data: { subscription: { unsubscribe: () => undefined } } };
  };
  sbAuth.setSession = async ({ access_token }: { access_token: string; refresh_token: string }) => {
    if (notifyDuring === 'setSession') {
      const session = sessionFor('u-signin', access_token);
      listener.cb?.('SIGNED_IN', session);
      if (failSetSession) return { data: { session: null }, error: { message: 'session failed' } };
      return { data: { session, user: session.user }, error: null };
    }
    return { data: { session: null, user: null }, error: null };
  };
  sbAuth.signInWithPassword = async () => {
    const session = sessionFor('u-password', 'access-password');
    listener.cb?.('SIGNED_IN', session);
    return { data: { session, user: session.user }, error: null };
  };

  const auth = new Auth();
  onAuthStateChanged(auth, (u) => {
    if (u) event = sessionStartEvent(u.uid);
  });

  return {
    getAuthEvent: () => event,
    restore: () => {
      sbAuth.getSession = original.getSession;
      sbAuth.onAuthStateChange = original.onAuthStateChange;
      sbAuth.setSession = original.setSession;
      sbAuth.signInWithPassword = original.signInWithPassword;
    },
  };
}

const SIGN_IN_USER = {
  id: 'u-signin',
  email: 'signin@example.test',
  email_confirmed_at: '2026-01-01T00:00:00.000Z',
  user_metadata: {},
  app_metadata: { provider: 'email' },
  factors: [],
};

test('password sign-in through the server marks the tab fresh before setSession notifies listeners', async () => {
  useStorage();
  const originalFetch = globalThis.fetch;
  const mock = mockSupabase('setSession');
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      access_token: 'access-server', refresh_token: 'refresh-server', user: SIGN_IN_USER,
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
    // Let Auth.start()'s initial getSession (signed out) settle first.
    await new Promise(resolve => setTimeout(resolve, 0));
    await signInWithEmailAndPassword(new Auth(), SIGN_IN_USER.email, 'password');
    assert.equal(mock.getAuthEvent(), 'login');
  } finally {
    globalThis.fetch = originalFetch;
    mock.restore();
  }
});

test('password sign-in fallback marks the tab fresh before signInWithPassword notifies listeners', async () => {
  useStorage();
  const originalFetch = globalThis.fetch;
  const mock = mockSupabase('signInWithPassword');
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: 'provider down' }), {
      status: 500, headers: { 'content-type': 'application/json' },
    })) as typeof fetch;
    await new Promise(resolve => setTimeout(resolve, 0));
    await signInWithEmailAndPassword(new Auth(), SIGN_IN_USER.email, 'password');
    assert.equal(mock.getAuthEvent(), 'login');
  } finally {
    globalThis.fetch = originalFetch;
    mock.restore();
  }
});

test('sign-up with an automatic session marks the tab fresh before setSession notifies listeners', async () => {
  useStorage();
  const originalFetch = globalThis.fetch;
  const mock = mockSupabase('setSession');
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      user: SIGN_IN_USER,
      session: { accessToken: 'access-signup', refreshToken: 'refresh-signup' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
    await new Promise(resolve => setTimeout(resolve, 0));
    await createUserWithEmailAndPassword(new Auth(), SIGN_IN_USER.email, 'password');
    assert.equal(mock.getAuthEvent(), 'login');
  } finally {
    globalThis.fetch = originalFetch;
    mock.restore();
  }
});

test('a failed sign-up session clears the fresh marker so the next session is not called a sign-in', async () => {
  useStorage();
  const originalFetch = globalThis.fetch;
  const mock = mockSupabase('setSession', true);
  try {
    globalThis.fetch = (async () => new Response(JSON.stringify({
      user: SIGN_IN_USER,
      session: { accessToken: 'access-signup', refreshToken: 'refresh-signup' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch;
    await new Promise(resolve => setTimeout(resolve, 0));
    await assert.rejects(() => createUserWithEmailAndPassword(new Auth(), SIGN_IN_USER.email, 'password'));
    assert.equal(sessionStartEvent('u-failed-signup'), 'session_resumed');
  } finally {
    globalThis.fetch = originalFetch;
    mock.restore();
  }
});
