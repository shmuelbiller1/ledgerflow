/**
 * #1333 P1.9 batch 6: public pages, legal/public dialogs and admin screens.
 *
 * Free invoice form, cookie banner, invite/policy screens and the admin operations, audit and
 * system command center screens use the shared .btn-* variants, paired selected tabs use
 * .option-state with a shared button variant, and plain text links use .link-affordance. The
 * sign-in and reset screens keep their existing contrast tokens and visible labels/links.
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import fs from 'node:fs';
import { join } from 'node:path';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import FreeInvoiceMaker from '../components/public/FreeInvoiceMaker';
import CookieConsent from '../components/legal/CookieConsent';
import AuditLogViewer from '../components/admin/AuditLogViewer';
import { AdminOperationsPanel } from '../components/platform/AdminOperationsPanel';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { stubFetch } from './helpers/dom';
import { COOKIE_CONSENT_KEY } from '../lib/cookieConsent';
import { getSupabase } from '../lib/db/client';

const source = (relativePath: string) => fs.readFileSync(join(process.cwd(), relativePath), 'utf8');
const hasShared = (relativePath: string, ...classes: string[]) => {
  const text = source(relativePath);
  for (const cls of classes) assert.match(text, new RegExp(`\\b${cls.replace('-', '\\-')}\\b`), `${relativePath} must render ${cls}`);
  return text;
};
const noOld = (relativePath: string, ...fragments: string[]) => {
  const text = source(relativePath);
  for (const fragment of fragments) assert.equal(text.includes(fragment), false, `${relativePath} still contains ${fragment}`);
};
const selectedPair = (relativePath: string) => {
  const text = source(relativePath);
  for (const match of text.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\}|\{"([^"]*)"\})/g)) {
    const className = match[1] ?? match[2] ?? match[3] ?? '';
    if (!/\boption-state\b/.test(className)) continue;
    assert.match(className, /\bbtn-(primary|tonal|quiet|danger)\b/, `${relativePath} pairs option-state with a shared button variant: ${className}`);
  }
};

afterEach(async () => {
  cleanup();
  localStorage.removeItem(COOKIE_CONSENT_KEY);
  await getSupabase().removeAllChannels();
  getSupabase().realtime.disconnect();
});

test('P1.9 source: public pages use shared button variants and shared text links', () => {
  hasShared('src/components/public/FreeInvoiceMaker.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet', 'btn-icon');
  noOld('src/components/public/FreeInvoiceMaker.tsx', 'inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border', 'inline-flex min-h-11 items-center justify-center rounded-xl bg-[var(--text)]', 'min-h-11 min-w-11 flex items-center justify-center disabled:opacity-30');
  hasShared('src/components/legal/CookieConsent.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet', 'btn-icon', 'link-affordance');
  noOld('src/components/legal/CookieConsent.tsx', 'min-w-11 min-h-11 inline-flex items-center justify-center text-[var(--muted)]', 'bg-[var(--brass)] hover:bg-[var(--brass)] text-[var(--on-brass)]', 'min-h-11 text-[var(--brass-text)] hover:underline');
  hasShared('src/components/legal/PolicyAcceptanceScreen.tsx', 'btn-primary', 'btn-tonal', 'link-affordance');
  noOld('src/components/legal/PolicyAcceptanceScreen.tsx', 'font-semibold text-[var(--text)] underline underline-offset-2');
  hasShared('src/components/auth/AcceptInviteView.tsx', 'btn-primary', 'btn-tonal');
  noOld('src/components/auth/AcceptInviteView.tsx', 'w-full py-2.5 bg-[var(--warn)]', 'w-full py-3 btn-tonal');
  hasShared('src/components/OAuthAuthorizePage.tsx', 'btn-primary', 'btn-tonal', 'link-affordance');
  noOld('src/components/OAuthAuthorizePage.tsx', 'text-sm min-h-11 px-4');
  const invite = source('src/components/auth/AcceptInviteView.tsx');
  assert.match(invite, /type="button"[\s\S]*?acceptInviteView\.signCreateAccount/);
  const free = source('src/components/public/FreeInvoiceMaker.tsx');
  assert.match(free, /disabled=\{lines\.length === 1\}/);
  assert.match(free, /aria-label=\{t\('freeInvoiceMaker\.removeLine'/);
});

test('P1.9 source: sign-in, two-step and reset screens keep their contrast tokens and visible links', () => {
  const auth = source('src/core/auth/AuthScreen.tsx');
  assert.match(auth, /section className="[^"]*bg-\[var\(--panel\)\][^"]*"/);
  assert.match(auth, /bg-\[var\(--text\)\][^"]*text-\[var\(--ink\)\]/);
  assert.match(auth, /aria-label=\{t\('auth\.aria\.guest'\)\}[^>]*>\s*\{t\('auth\.guest'\)\}/s);
  assert.match(auth, /bg-\[var\(--surface\)\] text-\[var\(--text\)\]/);
  assert.equal(/bg-\[var\(--muted\)\](?!\/)/.test(auth), false);
  assert.ok(auth.includes("t('auth.forgot')"), 'the forgot-password prompt stays');
  assert.ok(auth.includes("t('auth.terms')") && auth.includes("t('auth.privacy')"), 'the legal links stay');
  const reset = source('src/core/auth/NewPasswordScreen.tsx');
  assert.match(reset, /bg-\[var\(--contrast-bg\)\] text-\[var\(--contrast-fg\)\]/);
  assert.ok(reset.includes("t('signIn.new.signOut')"), 'the sign-out action stays');
  assert.equal(/bg-\[var\(--muted\)\]/.test(reset), false);
  const twoStep = source('src/core/auth/TwoStepSetupScreen.tsx');
  assert.match(twoStep, /bg-\[var\(--text\)\] text-\[var\(--ink\)\]/, 'Continue keeps its contrast tokens');
  assert.match(twoStep, /className="btn-tonal">\{t\('twoStepSetupScreen\.signOut'\)\}/);
});

test('P1.9 source: admin screens use shared button variants and paired selected tabs', () => {
  hasShared('src/components/platform/AdminOperationsPanel.tsx', 'btn-primary', 'btn-tonal', 'option-state');
  noOld('src/components/platform/AdminOperationsPanel.tsx', "const btnCls = 'min-h-11", "const primaryCls = 'min-h-11", "bg-[var(--brass)] text-[var(--ink)] shadow-md font-bold");
  const admin = source('src/components/platform/AdminOperationsPanel.tsx');
  assert.match(admin, /role="tab" aria-selected=\{tab === t\.id\}/);
  assert.match(admin, /option-state btn-tonal min-h-11/);
  assert.match(admin, /disabled=\{busy !== '' \|\| draft\.confirmation !== RESET_CONFIRMATION/);
  assert.match(admin, /me\?\.platformAdmin && <button type="button" className=\{btnCls\}/);
  selectedPair('src/components/platform/AdminOperationsPanel.tsx');

  hasShared('src/components/admin/AuditLogViewer.tsx', 'btn-primary', 'btn-tonal', 'btn-quiet');
  noOld('src/components/admin/AuditLogViewer.tsx', 'bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl py-2', 'w-full text-left p-4 md:p-6 cursor-pointer flex items-center gap-4');
  const audit = source('src/components/admin/AuditLogViewer.tsx');
  assert.match(audit, /aria-expanded=\{expandedId === log\.id\}/);
  assert.match(audit, /disabled=\{exporting \|\| !hasWorkspace\}/);

  hasShared('src/components/platform/SystemCommandCenterView.tsx', 'btn-primary', 'btn-tonal', 'option-state');
  noOld('src/components/platform/SystemCommandCenterView.tsx', "bg-[var(--brass)] text-[var(--ink)] shadow-md font-bold", 'w-full mt-6 h-11 bg-[var(--surface)]');
  const center = source('src/components/platform/SystemCommandCenterView.tsx');
  assert.ok((center.match(/aria-pressed=\{activeMainTab === '/g) || []).length === 5, 'all five main tabs expose their selected state');
  selectedPair('src/components/platform/SystemCommandCenterView.tsx');

  hasShared('src/components/platform/SystemTelemetryPanel.tsx', 'btn-primary', 'btn-tonal', 'link-affordance');
  noOld('src/components/platform/SystemTelemetryPanel.tsx', 'min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold', 'mt-1 min-h-11 text-xs font-bold text-[var(--brass-text)] underline');
  hasShared('src/components/platform/GlobalDefaultsPanel.tsx', 'btn-primary', 'btn-tonal');
  noOld('src/components/platform/GlobalDefaultsPanel.tsx', 'px-4 py-2 rounded-xl bg-[var(--ink)]', 'px-4 py-2 rounded-xl bg-[var(--brass)]');
});

describe('P1.9 rendering: public and admin controls keep their behaviour', () => {
  test('free invoice form uses shared tonal actions, a primary save action and adds/removes lines', () => {
    render(<FreeInvoiceMaker />);
    for (const name of ['Print or save as PDF', 'Download PDF from server', 'Email invoice']) {
      assert.match(screen.getByRole('button', { name }).className, /\bbtn-tonal\b/);
    }
    assert.match(screen.getByRole('button', { name: 'Save this and track who paid' }).className, /\bbtn-primary\b/);
    const remove = screen.getByRole('button', { name: 'Remove line 1' }) as HTMLButtonElement;
    assert.equal(remove.disabled, true);
    assert.match(remove.className, /\bbtn-quiet\b/);
    fireEvent.click(screen.getByRole('button', { name: 'Add a line' }));
    assert.equal(screen.getAllByRole('button', { name: /Remove line/ }).length, 2);
    assert.equal((screen.getAllByRole('button', { name: /Remove line/ })[0] as HTMLButtonElement).disabled, false);
  });

  test('cookie banner uses shared primary, tonal and quiet icon buttons', () => {
    render(<CookieConsent />);
    assert.match(screen.getByRole('button', { name: /accept all/i }).className, /\bbtn-primary\b/);
    assert.match(screen.getByRole('button', { name: /essential only/i }).className, /\bbtn-tonal\b/);
    const close = screen.getByRole('button', { name: 'Dismiss cookie banner' });
    assert.match(close.className, /\bbtn-quiet\b/);
    assert.match(close.className, /\bbtn-icon\b/);
    fireEvent.click(screen.getByRole('button', { name: /essential only/i }));
    assert.equal(JSON.parse(localStorage.getItem(COOKIE_CONSENT_KEY) || '{}').choice, 'essential');
  });

  test('admin operations tabs are paired selected controls and keep their API actions', async () => {
    const me = {
      uid: 'admin-1', platformAdmin: true, roles: [], capabilities: ['operations.view'], matrix: [],
    };
    const overview = { checkedAt: '2026-12-21T00:00:00.000Z', schedules: [], jobs: [], lastDailyRun: null, metrics: {}, unavailable: [] };
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/me')) return Response.json({ status: 'success', data: me });
      if (url.endsWith('/overview')) return Response.json({ status: 'success', data: overview });
      return Response.json({ status: 'success', data: [] });
    }) as typeof fetch;
    render(<AdminOperationsPanel />);
    await waitFor(() => assert.ok(screen.getByRole('tab', { name: 'Notes' })));
    const overviewTab = screen.getByRole('tab', { name: 'Overview' });
    assert.equal(overviewTab.getAttribute('aria-selected'), 'true');
    assert.match(overviewTab.className, /\boption-state\b/);
    assert.match(overviewTab.className, /\bbtn-tonal\b/);
    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
    await waitFor(() => assert.ok(screen.getByLabelText('Note target id')));
    const add = screen.getByRole('button', { name: 'Add note' }) as HTMLButtonElement;
    assert.equal(add.disabled, true);
    assert.match(add.className, /\bbtn-primary\b/);
    assert.match(screen.getByRole('button', { name: 'Load notes' }).className, /\bbtn-tonal\b/);
  });

  test('audit viewer uses shared controls and exposes row expansion state', async () => {
    setComponentWorkspace();
    stubFetch(200, { logs: [{ id: 'audit-1', action: 'ADMIN_WORKSPACE_UPDATED', details: 'Updated workspace', timestamp: '2026-03-01T12:00:00Z', userId: 'actor-1', userEmail: 'owner@example.test', workspaceId: 'ws-1', before: { name: 'old' }, after: { name: 'new' } }] });
    render(<AuditLogViewer />);
    await waitFor(() => assert.ok(screen.getByText('Updated workspace')));
    assert.match(screen.getByRole('button', { name: 'Apply Filter' }).className, /\bbtn-primary\b/);
    assert.match(screen.getByRole('button', { name: 'Export who, what and when' }).className, /\bbtn-tonal\b/);
    const row = screen.getByRole('button', { name: /ADMIN_WORKSPACE_UPDATED/ });
    assert.equal(row.getAttribute('aria-expanded'), 'false');
    assert.match(row.className, /\bbtn-quiet\b/);
    fireEvent.click(row);
    assert.equal(row.getAttribute('aria-expanded'), 'true');
    assert.ok(screen.getByText('Field Diffs'));
  });
});
