import './helpers/dom';
import test, { afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { TwoStepLoginSettings } from '../components/platform/settings/SecuritySettings';
import { multiFactor, TotpMultiFactorGenerator } from '../lib/db/auth';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { verifySecondFactor } from '../lib/db/auth';

type Factor = Awaited<ReturnType<ReturnType<typeof multiFactor>['getFactors']>>[number];
const factor = (id = 'phone-1', status: 'verified' | 'unverified' = 'verified'): Factor => ({ id, status, factor_type: 'totp', friendly_name: 'My phone', created_at: '2026-10-06', updated_at: '2026-10-06' });
let factors: Factor[];
let failure: 'list' | 'verify' | 'remove' | null;
let calls: Array<{ action: string; factorId?: string; code?: string }>;
const auth = getSupabase().auth;

beforeEach(() => {
  setComponentWorkspace('viewer'); // Personal MFA belongs to the signed-in user, including viewers.
  stubFetch(); factors = []; failure = null; calls = [];
  mock.method(auth, 'getUser', async () => ({ data: { user: { id: useAuthStore.getState().user?.uid } }, error: null }));
  mock.method(auth.mfa, 'listFactors', async () => ({ data: failure === 'list' ? null : { all: factors, totp: factors.filter(f => f.status === 'verified'), phone: [], webauthn: [], recovery_code: [] }, error: failure === 'list' ? new Error('Status request failed') : null }));
  mock.method(auth.mfa, 'enroll', async () => { calls.push({ action: 'enroll' }); factors.push(factor('new-phone', 'unverified')); return { data: { id: 'new-phone', totp: { secret: 'TEST-SETUP-KEY', uri: 'otpauth://totp/test', qr_code: 'data:image/svg+xml,%3Csvg/%3E' } }, error: null }; });
  mock.method(auth.mfa, 'challenge', async ({ factorId }: { factorId: string }) => { calls.push({ action: 'challenge', factorId }); return { data: { id: 'challenge-id' }, error: null }; });
  mock.method(auth.mfa, 'verify', async ({ factorId, code }: { factorId: string; code: string }) => { calls.push({ action: 'verify', factorId, code }); if (failure !== 'verify') factors = factors.map(f => f.id === factorId ? { ...f, status: 'verified' } : f); return { data: {}, error: failure === 'verify' ? new Error('Wrong code') : null }; });
  mock.method(auth.mfa, 'challengeAndVerify', async ({ factorId, code }: { factorId: string; code: string }) => { calls.push({ action: 'verify-removal', factorId, code }); return { data: {}, error: failure === 'verify' ? new Error('Wrong code') : null }; });
  mock.method(auth.mfa, 'unenroll', async ({ factorId }: { factorId: string }) => { calls.push({ action: 'unenroll', factorId }); if (failure !== 'remove') factors = factors.filter(f => f.id !== factorId); return { data: { id: factorId }, error: failure === 'remove' ? new Error('Removal refused') : null }; });
});
afterEach(async () => { cleanup(); try { localStorage.clear(); } catch { /* none */ } mock.restoreAll(); await auth.dispose(); });
const click = async (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const enter = (value: string) => fireEvent.change(screen.getByLabelText('Current 6-digit authenticator code'), { target: { value } });
const loaded = async () => waitFor(() => assert.ok(screen.queryByText(/Two-step login is (on|off)/)));

test('status lists verified and unfinished authenticators, and list errors do not claim two-step is off', async () => {
  factors = [factor(), factor('pending', 'unverified')];
  render(<TwoStepLoginSettings />); await loaded();
  assert.ok(screen.getByText('Two-step login is on (1 authenticator).'));
  assert.ok(screen.getByText('My phone — unfinished setup'));
  failure = 'list'; await click('Reload status');
  assert.match(screen.getByRole('alert').textContent || '', /Status request failed/);
  cleanup(); render(<TwoStepLoginSettings />);
  await screen.findByRole('alert');
  assert.ok(screen.queryByText('Two-step login is off.') === null);
});

test('enrollment needs a six-digit code, retains setup on refusal, and reloads saved factors after verification', async () => {
  render(<TwoStepLoginSettings />); await loaded(); await click('Add authenticator');
  assert.ok(screen.getByText('TEST-SETUP-KEY'));
  assert.equal(document.activeElement, screen.getByLabelText('Current 6-digit authenticator code'));
  enter('abc123'); assert.equal((screen.getByRole('button', { name: 'Verify and add' }) as HTMLButtonElement).disabled, true);
  failure = 'verify'; enter('012345'); await click('Verify and add');
  assert.match(screen.getByRole('alert').textContent || '', /Wrong code/);
  assert.ok(screen.getByText('TEST-SETUP-KEY'));
  stubFetch(200, { status: 'success', codes: Array.from({ length: 10 }, (_, i) => `abcde-fgh${i}k`) });
  failure = null; await click('Verify and add');
  assert.ok(screen.queryByText('TEST-SETUP-KEY') === null);
  assert.ok(screen.getByText('Two-step login is on (1 authenticator).'));
  assert.ok(screen.getByText('Authenticator added. Two-step login is on. Now save your recovery codes.'));
  // Setup is not finished until the recovery codes are saved: they are made at once and Done waits for the tick.
  await waitFor(() => assert.equal(screen.getAllByRole('listitem').length, 10));
  assert.equal(screen.queryByRole('button', { name: 'Add authenticator' }), null);
  const done = screen.getByRole('button', { name: 'Done' }) as HTMLButtonElement;
  assert.equal(done.disabled, true);
  fireEvent.click(screen.getByLabelText('I saved these codes somewhere safe, away from this device.'));
  await click('Done');
  assert.ok(screen.getByText('Two-step login is on and your recovery codes are saved.'));
  assert.ok(screen.getByRole('button', { name: 'Add authenticator' }));
  assert.deepEqual(calls.map(c => c.action), ['enroll', 'challenge', 'verify', 'challenge', 'verify']);
  assert.equal(calls.at(-1)?.code, '012345');
});

test('removal verifies the selected current code before unenrolling, preserves errors, and shows off after the last factor', async () => {
  factors = [factor()]; render(<TwoStepLoginSettings />); await loaded(); await click('Remove My phone');
  assert.match(screen.getByText(/Removing your last/).textContent || '', /turns off/);
  enter('123456'); failure = 'verify'; await click('Verify and remove');
  assert.equal(calls.some(c => c.action === 'unenroll'), false);
  assert.match(screen.getByRole('alert').textContent || '', /Wrong code/);
  failure = 'remove'; await click('Verify and remove');
  assert.match(screen.getByRole('alert').textContent || '', /Removal refused/);
  assert.ok(screen.getByRole('button', { name: 'Verify and remove' }));
  failure = null; await click('Verify and remove');
  assert.ok(screen.getByText('Two-step login is off.'));
  assert.deepEqual(calls.slice(-2).map(c => c.action), ['verify-removal', 'unenroll']);
});

test('cancel removes only unverified setup, and verified factors cannot use the cancellation path', async () => {
  render(<TwoStepLoginSettings />); await loaded(); await click('Add authenticator'); await click('Cancel setup');
  assert.deepEqual(calls.map(c => c.action), ['enroll', 'unenroll']);
  assert.ok(screen.queryByText('TEST-SETUP-KEY') === null);
  factors = [factor()];
  await assert.rejects(multiFactor(useAuthStore.getState().user!).cancelEnrollment('phone-1'), /Only an unfinished/);
  assert.equal(calls.filter(c => c.action === 'unenroll').length, 1);
});

test('rapid enrollment clicks cannot create multiple factors', async () => {
  render(<TwoStepLoginSettings />); await loaded();
  await act(async () => { const button = screen.getByRole('button', { name: 'Add authenticator' }); fireEvent.click(button); fireEvent.click(button); });
  assert.equal(calls.filter(c => c.action === 'enroll').length, 1);
});

test('changing workspace or user clears setup secrets and ignores an old factor response', async () => {
  render(<TwoStepLoginSettings />); await loaded(); await click('Add authenticator');
  await act(async () => useAuthStore.setState({ currentWorkspaceId: 'other-workspace' }));
  assert.ok(screen.queryByText('TEST-SETUP-KEY') === null);
  const resolvers: Array<(value: unknown) => void> = [];
  mock.method(auth.mfa, 'listFactors', () => new Promise(r => { resolvers.push(r); }));
  await click('Reload status');
  await act(async () => useAuthStore.setState({ user: { ...useAuthStore.getState().user!, uid: 'new-user' } }));
  await waitFor(() => assert.equal(resolvers.length, 2));
  await act(async () => { resolvers[0]({ data: { all: [factor('old-factor')], totp: [], phone: [] }, error: null }); });
  assert.equal(screen.queryByText(/My phone/), null, 'old account response does not populate new account');
  await act(async () => { resolvers[1]({ data: { all: [], totp: [], phone: [] }, error: null }); });
  assert.ok(screen.getByText('Two-step login is off.'));
  assert.ok(screen.queryByText('TEST-SETUP-KEY') === null);
});

test('auth helpers reject stale users, malformed codes and unknown factors without deleting anything', async () => {
  const oldUser = useAuthStore.getState().user!;
  factors = [factor()];
  await assert.rejects(multiFactor(oldUser).remove('phone-1', 'bad'), /6-digit/);
  await assert.rejects(multiFactor(oldUser).remove('other-factor', '123456'), /no longer enrolled/);
  useAuthStore.setState({ user: { ...oldUser, uid: 'new-user' } });
  await assert.rejects(multiFactor(oldUser).remove('phone-1', '123456'), /sign-in changed/);
  await assert.rejects(TotpMultiFactorGenerator.generateSecret({ userId: oldUser.uid }), /sign-in changed/);
  assert.equal(calls.length, 0);
});

test('guest or signed-out sessions do not expose MFA controls', () => {
  useAuthStore.setState({ isGuest: true }); render(<TwoStepLoginSettings />);
  assert.ok(screen.getByText('Sign in to manage your authenticators.'));
  assert.equal(screen.queryByRole('button', { name: 'Add authenticator' }), null);
});

test('a sign-in change during code verification prevents the subsequent deletion', async () => {
  const user = useAuthStore.getState().user!;
  factors = [factor()];
  mock.method(auth.mfa, 'challengeAndVerify', async () => {
    useAuthStore.setState({ user: { ...user, uid: 'new-user' } });
    return { data: {}, error: null };
  });
  await assert.rejects(multiFactor(user).remove('phone-1', '123456'), /sign-in changed/);
  assert.equal(calls.filter(c => c.action === 'unenroll').length, 0);
});

const recoveryApi = (handler: (method: string) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>) => {
  const methods: string[] = [];
  globalThis.fetch = (async (_i: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method || 'GET'; methods.push(method);
    const r = await handler(method);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return methods;
};

test('if recovery codes cannot be made after setup, it says so and offers a retry instead of finishing silently', async () => {
  const pending: boolean[] = [];
  render(<TwoStepLoginSettings onRecoveryCodesPending={p => pending.push(p)} />); await loaded(); await click('Add authenticator');
  let fail = true;
  recoveryApi(method => method === 'GET' ? { status: 200, body: { status: 'success', left: 0 } }
    : fail ? { status: 503, body: { status: 'error', message: 'Recovery codes are not set up on the server yet' } }
      : { status: 200, body: { status: 'success', codes: ['abcde-fghjk'] } });
  enter('123456'); await click('Verify and add');
  await waitFor(() => assert.match(screen.getByRole('alert').textContent || '', /Recovery codes could not be made/));
  fail = false;
  await click('Make recovery codes');
  await waitFor(() => assert.equal(screen.getAllByRole('listitem').length, 1));
  fireEvent.click(screen.getByLabelText('I saved these codes somewhere safe, away from this device.'));
  await click('Done');
  assert.equal(pending.at(-1), false);
});

test('the setup gate is held while the recovery-code status is still being read', async () => {
  const pending: boolean[] = [];
  render(<TwoStepLoginSettings onRecoveryCodesPending={p => pending.push(p)} />); await loaded(); await click('Add authenticator');
  let release!: () => void;
  recoveryApi(method => method === 'GET' ? new Promise(r => { release = () => r({ status: 200, body: { status: 'success', left: 4 } }); }) : { status: 500, body: {} });
  enter('123456'); await click('Verify and add');
  await screen.findByRole('button', { name: 'Checking…' });
  assert.equal(pending.at(-1), true);
  await act(async () => { release(); });
  await waitFor(() => assert.equal(pending.at(-1), false));
});

test('codes shown but not confirmed before a reload are replaced on the next visit', async () => {
  const first = render(<TwoStepLoginSettings />); await loaded(); await click('Add authenticator');
  let stored = 0;
  const methods = recoveryApi(method => { if (method === 'GET') return { status: 200, body: { status: 'success', left: stored } }; stored = 10; return { status: 200, body: { status: 'success', codes: ['abcde-fghjk'] } }; });
  enter('123456'); await click('Verify and add');
  await waitFor(() => assert.equal(screen.getAllByRole('listitem').length, 1));
  first.unmount();
  render(<TwoStepLoginSettings />); await loaded();
  await waitFor(() => assert.match(screen.getByRole('alert').textContent || '', /not confirmed as saved/));
  await click('Make recovery codes');
  await waitFor(() => assert.equal(methods.filter(m => m === 'POST').length, 2));
  fireEvent.click(await screen.findByLabelText('I saved these codes somewhere safe, away from this device.'));
  await click('Done');
  assert.equal(localStorage.getItem(`ledgerflow:recovery-codes-unsaved:${useAuthStore.getState().user?.uid}`), null);
});

test('a stale unsaved-codes flag with no authenticator left does not block adding one', async () => {
  localStorage.setItem(`ledgerflow:recovery-codes-unsaved:${useAuthStore.getState().user?.uid}`, '1');
  factors = [];
  render(<TwoStepLoginSettings />); await loaded();
  assert.ok(await screen.findByRole('button', { name: 'Add authenticator' }));
  assert.equal(screen.queryByText(/not confirmed as saved/), null);
  assert.equal(localStorage.getItem(`ledgerflow:recovery-codes-unsaved:${useAuthStore.getState().user?.uid}`), null);
});

test('codes stored by a failed request were never shown, so the retry replaces them instead of finishing', async () => {
  const pending: boolean[] = [];
  render(<TwoStepLoginSettings onRecoveryCodesPending={p => pending.push(p)} />); await loaded(); await click('Add authenticator');
  let stored = 0; let lose = true;
  const methods = recoveryApi(method => {
    if (method === 'GET') return { status: 200, body: { status: 'success', left: stored } };
    stored = 10;
    return lose ? { status: 502, body: { status: 'error', message: 'Response lost' } } : { status: 200, body: { status: 'success', codes: ['abcde-fghjk'] } };
  });
  enter('123456'); await click('Verify and add');
  await waitFor(() => assert.match(screen.getByRole('alert').textContent || '', /Recovery codes could not be made/));
  lose = false;
  await click('Make recovery codes');
  await waitFor(() => assert.equal(screen.getAllByRole('listitem').length, 1));
  assert.equal(methods.filter(m => m === 'POST').length, 2);
  assert.equal(pending.at(-1), true);
});

test('an unreadable recovery-code status never makes new codes (saved ones would end); it offers a re-check', async () => {
  factors = [factor()];
  render(<TwoStepLoginSettings />); await loaded(); await click('Add authenticator');
  let readable = false;
  const methods = recoveryApi(() => readable ? { status: 200, body: { status: 'success', left: 6 } } : { status: 500, body: { status: 'error', message: 'Temporary failure' } });
  enter('123456'); await click('Verify and add');
  await waitFor(() => assert.match(screen.getByRole('alert').textContent || '', /Could not check your recovery codes/));
  assert.equal(methods.includes('POST'), false);
  readable = true;
  await click('Check recovery codes again');
  await waitFor(() => assert.ok(screen.getByText('Authenticator added. Your saved recovery codes still work.')));
  assert.equal(methods.includes('POST'), false);
});

test('while recovery codes are being made the button is locked, so a second request cannot end the first batch', async () => {
  render(<TwoStepLoginSettings />); await loaded(); await click('Add authenticator');
  let release!: () => void;
  const methods = recoveryApi(method => method === 'GET' ? { status: 200, body: { status: 'success', left: 0 } }
    : new Promise(r => { release = () => r({ status: 200, body: { status: 'success', codes: ['abcde-fghjk'] } }); }));
  enter('123456'); await click('Verify and add');
  const busy = await screen.findByRole('button', { name: 'Making codes…' }) as HTMLButtonElement;
  assert.equal(busy.disabled, true);
  fireEvent.click(busy);
  await act(async () => { release(); });
  await waitFor(() => assert.equal(screen.getAllByRole('listitem').length, 1));
  assert.equal(methods.filter(m => m === 'POST').length, 1);
});

test('a new setup first clears an abandoned unfinished one, so they never pile up', async () => {
  factors = [factor('abandoned', 'unverified')];
  render(<TwoStepLoginSettings />); await loaded(); await click('Add authenticator');
  assert.deepEqual(calls.map(c => c.action), ['unenroll', 'enroll']);
  assert.equal(calls[0].factorId, 'abandoned');
  assert.ok(screen.getByText('TEST-SETUP-KEY'));
});

test('a pasted code with a space or dash is accepted', async () => {
  render(<TwoStepLoginSettings />); await loaded(); await click('Add authenticator');
  enter('123 456');
  assert.equal((screen.getByLabelText('Current 6-digit authenticator code') as HTMLInputElement).value, '123456');
  assert.equal((screen.getByRole('button', { name: 'Verify and add' }) as HTMLButtonElement).disabled, false);
});

test('each setup gets a unique name, so a retry in the same minute is not refused', async () => {
  const names: string[] = [];
  mock.method(auth.mfa, 'enroll', async ({ friendlyName }: { friendlyName: string }) => { names.push(friendlyName); return { data: { id: `f${names.length}`, totp: { secret: 'K', uri: 'u', qr_code: 'q' } }, error: null }; });
  const user = useAuthStore.getState().user!;
  await TotpMultiFactorGenerator.generateSecret({ userId: user.uid });
  await TotpMultiFactorGenerator.generateSecret({ userId: user.uid });
  assert.notEqual(names[0], names[1]);
});

test('sign-in accepts a code from a second (backup) authenticator, and refuses a code no authenticator made', async () => {
  factors = [factor('phone-1'), factor('backup-app')];
  const tried: string[] = [];
  mock.method(auth.mfa, 'challengeAndVerify', async ({ factorId }: { factorId: string; code: string }) => {
    tried.push(factorId);
    return { data: {}, error: factorId === 'backup-app' ? null : new Error('Invalid TOTP code entered') };
  });
  const fakeAuth = { pendingSecondFactor: 'phone-1' } as unknown as Parameters<typeof verifySecondFactor>[0];
  await verifySecondFactor(fakeAuth, '123 456');
  assert.deepEqual(tried, ['phone-1', 'backup-app']);
  tried.length = 0;
  mock.method(auth.mfa, 'challengeAndVerify', async ({ factorId }: { factorId: string }) => { tried.push(factorId); return { data: {}, error: new Error('Invalid TOTP code entered') }; });
  await assert.rejects(verifySecondFactor(fakeAuth, '000000'), /Invalid TOTP code/);
  assert.deepEqual(tried, ['phone-1', 'backup-app']);
});

test('adding a backup authenticator keeps the recovery codes already saved', async () => {
  factors = [factor()];
  render(<TwoStepLoginSettings />); await loaded(); await click('Add authenticator');
  const methods: string[] = [];
  globalThis.fetch = (async (_i: RequestInfo | URL, init?: RequestInit) => { methods.push(init?.method || 'GET'); return new Response(JSON.stringify({ status: 'success', left: 7, total: 10 }), { status: 200 }); }) as typeof fetch;
  enter('123456'); await click('Verify and add');
  await waitFor(() => assert.ok(screen.getByText('Authenticator added. Your saved recovery codes still work.')));
  assert.equal(methods.includes('POST'), false, 'no new codes, so the saved ones are not ended');
  assert.equal(screen.queryByRole('group', { name: 'Save your recovery codes' }), null);
});
