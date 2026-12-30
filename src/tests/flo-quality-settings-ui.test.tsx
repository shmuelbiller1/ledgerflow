/**
 * FLO-Q (#1456) screens: what a person sees in Flo settings, and what the quality panel draws.
 *
 * The panel's payload is built by the real metric functions over an empty window, so the test asserts on
 * the shape the server actually answers with, not on a hand-written fixture that could drift from it.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FloDataSettings } from '../components/intelligence/FloDataSettings';
import { RETENTION_NOTICE } from '../lib/floQuality/retention';
import { FloQualityPanel } from '../components/platform/FloQualityPanel';
import { accountingQuality, floOverview, promptModelComparison } from '../lib/floQuality/metrics';
import { useUIStore } from '../stores/useUIStore';
import { loadAreaText } from '../locales/load';

afterEach(() => { cleanup(); useUIStore.setState({ language: 'en' }); });

const options = {
  categories: [{ id: 'wrong_calculation', label: 'Wrong calculation', he: 'חישוב שגוי' }],
  decision: { allowed: true, reason: 'allowed', policy: 'members' },
  // The notice the route really sends: a field rename must fail here, not silently render nothing.
  retention: RETENTION_NOTICE,
  plan: 'free',
  diagnosticsPreference: 'default',
  role: 'viewer',
  policy: 'members',
  explanation: { en: 'Anyone in this workspace with a writing role may share content.', he: 'כל מי שיש לו תפקיד כתיבה יכול לשתף תוכן.' },
};

test('Flo settings saves the diagnostics choice and explains who may set the policy', async () => {
  const posts: Array<{ path: string; body: unknown }> = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posts.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      return Response.json({ status: 'success', value: 'off' });
    }
    if (path.endsWith('/flo/feedback/options')) return Response.json(options);
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;

  render(<FloDataSettings workspaceId="w" />);
  // The settings only appear once the workspace's own answer has arrived.
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.ok(await screen.findByText(new RegExp(escape(RETENTION_NOTICE.en.metadata.slice(0, 40)))));
  assert.ok(screen.getByText(new RegExp(escape(RETENTION_NOTICE.en.never.slice(0, 30)))));

  // A viewer may not change who shares book content, and the screen says so.
  assert.equal((screen.getByLabelText('Who may share book content with support') as HTMLSelectElement).disabled, true);
  assert.ok(screen.getByText('Only an owner or accountant can change this.'));

  fireEvent.change(screen.getByLabelText('Answers kept for quality'), { target: { value: 'off' } });
  assert.ok(await screen.findByText('Saved.'));
  const post = posts.find(call => call.path.endsWith('/flo/preferences/diagnostics'));
  assert.deepEqual(post?.body, { value: 'off' });
});

test('the quality panel draws the empty window, its tables and every tab', async () => {
  const from = '2026-12-13T00:00:00.000Z';
  const to = '2026-12-20T00:00:00.000Z';
  const overview = floOverview([], [], { from, to, days: 7 });
  const accounting = accountingQuality([]);
  const promptModel = promptModelComparison([], []);
  globalThis.fetch = (async (input) => {
    const path = String(input);
    if (path.includes('/admin/flo/overview')) return Response.json({ overview, accounting, promptModel, opportunities: [] });
    if (path.includes('/admin/flo/feedback')) return Response.json({ feedback: [] });
    if (path.includes('/admin/flo/access-log')) return Response.json({ entries: [], chain: { valid: true } });
    if (path.includes('/admin/flo/emergency')) return Response.json({ grants: [] });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;

  render(<FloQualityPanel />);
  assert.ok(await screen.findByText('Flo quality'));
  assert.ok(await screen.findByRole('table', { name: /Routing by bucket/i }));
  assert.ok(screen.getByRole('table', { name: /Verification by check/i }));
  assert.ok(screen.getByRole('table', { name: /Prompt and model comparison/i }));

  // The four sections are pressed-state tabs, so a reader knows which one is showing.
  const qualityTab = screen.getByRole('button', { name: 'Quality & accounting' });
  assert.equal(qualityTab.getAttribute('aria-pressed'), 'true');
  assert.ok(qualityTab.className.includes('option-state'));

  fireEvent.click(screen.getByRole('button', { name: 'Opportunities' }));
  assert.ok(await screen.findByText('No signals in this window.'));

  fireEvent.click(screen.getByRole('button', { name: 'Feedback queue' }));
  assert.ok(await screen.findByText('No feedback in this window.'));

  fireEvent.click(screen.getByRole('button', { name: 'Access & emergency' }));
  assert.ok(await screen.findByText('The hash chain is intact.'));
  assert.ok(screen.getByRole('button', { name: /Open emergency access/ }));
});

test('an opportunity has a Create test button that posts a fictional draft case and updates its status', async () => {
  const from = '2026-12-13T00:00:00.000Z';
  const to = '2026-12-20T00:00:00.000Z';
  const overview = floOverview([], [], { from, to, days: 7 });
  const accounting = accountingQuality([]);
  const promptModel = promptModelComparison([], []);
  const opportunity = {
    id: 'opp-1', code: 'AMOUNT_MISMATCH', severity: 'high', count: 2,
    firstSeen: from, lastSeen: to, status: 'open', suggestion: 'Investigate', executionIds: ['flo-exec-1'],
  };
  const posts: Array<{ path: string; body: unknown }> = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posts.push({ path, body: init.body ? JSON.parse(String(init.body)) : undefined });
      if (path.endsWith('/opportunities/opp-1/regression')) return Response.json({ status: 'success', case: { id: 'amount-mismatch-test1' }, yaml: 'id: amount-mismatch-test1\nstatus: draft' }, { status: 201 });
      return Response.json({ status: 'success' });
    }
    if (path.includes('/admin/flo/overview')) return Response.json({ overview, accounting, promptModel, opportunities: [opportunity] });
    if (path.includes('/admin/flo/feedback')) return Response.json({ feedback: [] });
    if (path.includes('/admin/flo/access-log')) return Response.json({ entries: [], chain: { valid: true } });
    if (path.includes('/admin/flo/emergency')) return Response.json({ grants: [] });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;
  render(<FloQualityPanel />);
  fireEvent.click(await screen.findByRole('button', { name: 'Opportunities' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Create test' }));
  const form = screen.getByTestId('create-test-form');
  fireEvent.change(within(form).getByLabelText('Question'), { target: { value: 'How much does Acme Ltd owe?' } });
  fireEvent.change(within(form).getByLabelText('Expected values (one per line)'), { target: { value: '4,500' } });
  fireEvent.change(within(form).getByLabelText('Must not (one per line)'), { target: { value: '0.00' } });
  fireEvent.click(within(form).getByRole('button', { name: 'Create test' }));
  const created = await screen.findByTestId('created-test');
  assert.ok(within(created).getByText('Test case created: amount-mismatch-test1'));
  assert.match(created.textContent ?? '', /status: draft/);
  const post = posts.find(call => call.path.endsWith('/opportunities/opp-1/regression'));
  assert.deepEqual(post?.body, { question: 'How much does Acme Ltd owe?', values: ['4,500'], mustNot: ['0.00'] });
  assert.ok(screen.getAllByText('Test created').length > 0, 'the row status moves to test_created');
});

test('the quality panel is translated to Hebrew', async () => {
  await loadAreaText('he', 'flo-quality');
  useUIStore.setState({ language: 'he' });
  const from = '2026-12-13T00:00:00.000Z';
  const to = '2026-12-20T00:00:00.000Z';
  globalThis.fetch = (async (input) => {
    const path = String(input);
    if (path.includes('/admin/flo/overview')) return Response.json({ overview: floOverview([], [], { from, to, days: 7 }), accounting: accountingQuality([]), promptModel: promptModelComparison([], []), opportunities: [] });
    if (path.includes('/admin/flo/feedback')) return Response.json({ feedback: [] });
    if (path.includes('/admin/flo/access-log')) return Response.json({ entries: [], chain: { valid: true } });
    if (path.includes('/admin/flo/emergency')) return Response.json({ grants: [] });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;
  render(<FloQualityPanel />);
  assert.ok(await screen.findByText('איכות Flo'));
  assert.ok(screen.getByRole('button', { name: 'הזדמנויות לשיפור' }));
  assert.ok(screen.getByRole('table', { name: 'ניתוב לפי קבוצה' }));
});

test('the execution trace tab opens the existing admin route and shows masked metadata', async () => {
  const from = '2026-12-13T00:00:00.000Z';
  const to = '2026-12-20T00:00:00.000Z';
  const overview = floOverview([], [], { from, to, days: 7 });
  const accounting = accountingQuality([]);
  const promptModel = promptModelComparison([], []);
  const execution = {
    executionId: 'flo-exec-ui-1', workspaceId: 'org_masked', uid: 'user_masked', scope: 'sandbox',
    createdAt: '2026-12-19T10:00:00.000Z', route: { path: 'model', modelTier: 'simple', modelReason: 'simple' },
    models: { requested: 'gpt-6-luna', resolved: 'gpt-6-luna' }, latency: { totalMs: 840 },
    cost: { cents: 1.2 }, tokens: { input: 1200, output: 80 }, retries: { count: 0, reasons: [] },
    fallbacks: { count: 0, reasons: [] }, tools: [{ name: 'search_records', ms: 42, status: 'ok' }],
    verification: { amount: 'fail', unsupportedPostingClaim: true }, proposal: { drafted: 1, rejected: 0 },
    signals: [{ code: 'AMOUNT_MISMATCH', severity: 'high', detectedAt: '2026-12-19T10:00:01.000Z' }],
    consent: { level: 'cleaned' }, diagnostics: { level: 'cleaned', placeholders: 2, expiresAt: '2027-01-18T10:00:00.000Z' },
  };
  const paths: string[] = [];
  let postingClaim = true;
  let failTrace = false;
  globalThis.fetch = (async (input) => {
    const path = String(input);
    paths.push(path);
    if (path.includes('/admin/flo/overview')) return Response.json({ overview, accounting, promptModel, opportunities: [], executions: [execution] });
    if (path.includes('/admin/flo/executions/flo-exec-ui-1')) {
      if (failTrace) return Response.json({ message: 'The trace service is down.' }, { status: 500 });
      const verified = { ...execution, verification: { amount: 'fail', unsupportedPostingClaim: postingClaim } };
      return Response.json({ status: 'success', execution: verified, proposals: [{ stepId: 'step-1', command: 'example.command', risk: 'normal', state: 'accepted_unchanged' }], diagnosticsAvailable: true });
    }
    if (path.includes('/admin/flo/feedback')) return Response.json({ feedback: [] });
    if (path.includes('/admin/flo/access-log')) return Response.json({ entries: [], chain: { valid: true } });
    if (path.includes('/admin/flo/emergency')) return Response.json({ grants: [] });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;

  render(<FloQualityPanel />);
  fireEvent.click(await screen.findByRole('button', { name: 'Execution trace' }));
  assert.ok(await screen.findByRole('table', { name: /Recent executions/i }));
  assert.ok(screen.getByText('flo-exec-ui-1'));
  assert.equal(paths.some(p => p.includes('/admin/flo/executions/')), false, 'the trace is fetched only when opened');

  fireEvent.click(screen.getByRole('button', { name: 'Open trace' }));
  assert.ok(await screen.findByTestId('execution-trace'));
  assert.ok(paths.some(p => p.endsWith('/api/v1/admin/flo/executions/flo-exec-ui-1')));
  assert.ok(screen.getByText('org_masked'));
  assert.ok(screen.getByText('user_masked'));
  assert.ok(screen.getAllByText(/gpt-6-luna/).length > 0, 'the admin trace still shows the model');
  assert.ok(screen.getAllByText('1.2').length > 0, 'the admin trace still shows the cost in US cents');
  assert.ok(screen.getByRole('table', { name: /Tools called in this execution/i }));
  assert.ok(screen.getAllByText('search_records').length > 0);
  assert.ok(screen.getAllByText('AMOUNT_MISMATCH').length > 0);
  assert.ok(screen.getByRole('table', { name: /Proposal outcomes/i }));
  assert.ok(screen.getAllByText('accepted_unchanged').length > 0);
  assert.ok(screen.getByText(/unsupportedPostingClaim: yes/), 'a true boolean renders as yes');

  postingClaim = false;
  fireEvent.click(screen.getByRole('button', { name: 'Open trace' }));
  assert.ok(await screen.findByText(/unsupportedPostingClaim: no/), 'a false boolean renders as no');

  failTrace = true;
  fireEvent.click(screen.getByRole('button', { name: 'Open trace' }));
  assert.ok(await screen.findByRole('alert'));
  await waitFor(() => { assert.equal(screen.queryByTestId('execution-trace'), null, 'a failed load clears the previous trace'); });
});

test('a refused load shows one alert instead of a half-drawn page', async () => {
  globalThis.fetch = (async () => Response.json({ message: 'Something went wrong. Try again.' }, { status: 500 })) as typeof fetch;
  render(<FloQualityPanel />);
  const alert = await screen.findByRole('alert');
  assert.match(alert.textContent ?? '', /Something went wrong/);
  await waitFor(() => assert.equal(screen.queryByRole('table', { name: /Routing by bucket/i }), null));
});
