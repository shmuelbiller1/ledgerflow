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
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { FloDataSettings } from '../components/intelligence/FloDataSettings';
import { RETENTION_NOTICE } from '../lib/floQuality/retention';
import { FloQualityPanel } from '../components/platform/FloQualityPanel';
import { accountingQuality, floOverview, promptModelComparison } from '../lib/floQuality/metrics';

afterEach(() => { cleanup(); });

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

test('a refused load shows one alert instead of a half-drawn page', async () => {
  globalThis.fetch = (async () => Response.json({ message: 'Something went wrong. Try again.' }, { status: 500 })) as typeof fetch;
  render(<FloQualityPanel />);
  const alert = await screen.findByRole('alert');
  assert.match(alert.textContent ?? '', /Something went wrong/);
  await waitFor(() => assert.equal(screen.queryByRole('table', { name: /Routing by bucket/i }), null));
});
