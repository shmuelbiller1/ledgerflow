import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Copilot from '../components/intelligence/Copilot';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { getSupabase } from '../lib/db/client';

afterEach(async () => { cleanup(); sessionStorage.clear(); getSupabase().realtime.disconnect(); await getSupabase().auth.dispose(); });

const draft = { id: 'draft-1', createdAt: '2026-11-23T00:00:00Z', expiresAt: '2026-11-24T00:00:00Z', pendingSteps: 0 };
const step = { id: 'st1', command: 'invoice.create', preview: { title: 'New invoice for Acme', lines: ['2 hours consulting · $300.00'], effectiveDate: '2026-11-29', accounts: [{ accountId: '1100', accountName: 'Accounts receivable', amountCents: 30000 }, { accountId: '4000', accountName: 'Sales', amountCents: -30000 }] }, state: 'pending', failureReason: null };

test('Flo agent-first (#1067): the first question opens a draft by itself and its change is listed in the chat', async () => {
  setComponentWorkspace('owner');
  let opened = false, accepted = false;
  const calls: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input), method = init?.method || 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ path, method, body });
    if (path.endsWith('/sandboxes') && method === 'GET') return Response.json({ sandboxes: opened ? [draft] : [] });
    if (path.endsWith('/sandboxes') && method === 'POST') { opened = true; return Response.json({ sandbox: draft }); }
    if (path.endsWith('/assistant/turn')) return Response.json({ status: 'success', answer: 'I drafted the invoice.' });
    if (path.endsWith('/draft-1/accept')) { accepted = true; return Response.json({ id: 'draft-1', revision: 'r2', steps: [{ ...step, state: 'accepted' }] }); }
    if (path.endsWith('/sandboxes/draft-1')) return Response.json({ id: 'draft-1', revision: 'r1', steps: [accepted ? { ...step, state: 'accepted' } : step] });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;

  render(<Copilot />);
  await waitFor(() => screen.getByRole('button', { name: 'Start assistant' }));
  // no "Start assistant" click: just ask
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Create an invoice for Acme for 2 hours of consulting' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await waitFor(() => screen.getByText('I drafted the invoice.'));
  assert.ok(calls.some(c => c.method === 'POST' && c.path.endsWith('/sandboxes')), 'a draft was opened by the question');
  assert.ok(calls.some(c => c.path.endsWith('/draft-1/assistant/turn')), 'the turn went to the new draft');

  // the drafted change shows up under the answer, waiting for the person
  await waitFor(() => screen.getByText('New invoice for Acme'));
  assert.ok(screen.getByText(/Nothing changes in your books until you accept/));
  // the posting itself is shown before accepting (Codex #1075)
  assert.ok(screen.getByRole('list', { name: 'Posting lines' }));
  assert.ok(screen.getByText('Accounts receivable'));
});

test('a high-risk change is asked about a second time before it is applied', async () => {
  setComponentWorkspace('owner');
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input), method = init?.method || 'GET';
    if (path.endsWith('/sandboxes') && method === 'GET') return Response.json({ sandboxes: [draft] });
    if (path.endsWith('/draft-1/accept')) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      if (!body.confirmHighRisk) return Response.json({ code: 'SANDBOX_HIGH_RISK_CONFIRM', message: 'Confirm', details: { stepId: 'st1', preview: step.preview } }, { status: 409 });
      return Response.json({ id: 'draft-1', revision: 'r2', steps: [{ ...step, state: 'accepted' }] });
    }
    if (path.endsWith('/sandboxes/draft-1')) return Response.json({ id: 'draft-1', revision: 'r1', steps: [step] });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;

  render(<Copilot />);
  await waitFor(() => screen.getByText('New invoice for Acme'));
  fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
  await waitFor(() => screen.getByRole('alertdialog', { name: 'Confirm a high-risk change' }));
  fireEvent.click(screen.getByRole('button', { name: 'Apply this change' }));
  await waitFor(() => assert.equal(bodies.length, 2));
  assert.equal(bodies[1].confirmHighRisk, 'st1');
});

test('a drafted change is accepted from the chat, and only that step is sent', async () => {
  setComponentWorkspace('owner');
  const bodies: Array<Record<string, unknown>> = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input), method = init?.method || 'GET';
    if (path.endsWith('/sandboxes') && method === 'GET') return Response.json({ sandboxes: [draft] });
    if (path.endsWith('/draft-1/accept')) {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ id: 'draft-1', revision: 'r2', steps: [{ ...step, state: 'accepted' }] });
    }
    if (path.endsWith('/sandboxes/draft-1')) return Response.json({ id: 'draft-1', revision: 'r1', steps: [step] });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;

  render(<Copilot />);
  await waitFor(() => screen.getByText('New invoice for Acme'));
  fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
  await waitFor(() => assert.ok(!screen.queryByText('New invoice for Acme'), 'the accepted change left the list'));
  assert.deepEqual(bodies, [{ revision: 'r1', stepIds: ['st1'] }]);
});

test('a step the server could not rebuild stays listed with its reason and can be removed (Codex #1075)', async () => {
  setComponentWorkspace('owner');
  globalThis.fetch = (async (input, init) => {
    const path = String(input), method = init?.method || 'GET';
    if (path.endsWith('/sandboxes') && method === 'GET') return Response.json({ sandboxes: [draft] });
    if (path.endsWith('/sandboxes/draft-1')) return Response.json({ id: 'draft-1', revision: 'r1', steps: [{ ...step, state: 'failed', failureReason: 'the customer was deleted' }] });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;
  render(<Copilot />);
  await waitFor(() => screen.getByText('New invoice for Acme'));
  assert.match(screen.getByText(/Nothing was applied/).textContent ?? '', /the customer was deleted/);
  assert.ok(!screen.queryByRole('button', { name: 'Accept' }), 'a failed step cannot be accepted');
  assert.ok(screen.getByRole('button', { name: 'Remove' }));
});

test('Accept all lets the server pick the ready steps, so a high-risk one never blocks the rest (Codex #1075)', async () => {
  setComponentWorkspace('owner');
  const bodies: Array<Record<string, unknown>> = [];
  const two = [step, { ...step, id: 'st2', preview: { title: 'Delete account 6100', lines: [] } }];
  globalThis.fetch = (async (input, init) => {
    const path = String(input), method = init?.method || 'GET';
    if (path.endsWith('/sandboxes') && method === 'GET') return Response.json({ sandboxes: [draft] });
    if (path.endsWith('/draft-1/accept')) { bodies.push(JSON.parse(String(init?.body))); return Response.json({ id: 'draft-1', revision: 'r2', steps: [{ ...two[0], state: 'accepted' }, two[1]] }); }
    if (path.endsWith('/sandboxes/draft-1')) return Response.json({ id: 'draft-1', revision: 'r1', steps: two });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;
  render(<Copilot />);
  await waitFor(() => screen.getByRole('button', { name: /Accept all/ }));
  fireEvent.click(screen.getByRole('button', { name: /Accept all/ }));
  await waitFor(() => assert.equal(bodies.length, 1));
  assert.deepEqual(bodies[0], { revision: 'r1' }, 'no explicit step list');
});

test('a failed reload keeps the listed changes and offers Try again (review of #1075)', async () => {
  setComponentWorkspace('owner');
  const { FloDraftSteps } = await import('../components/intelligence/FloDraftSteps');
  let reads = 0;
  globalThis.fetch = (async () => {
    reads++;
    return reads === 1 ? Response.json({ id: 'd', revision: 'r1', steps: [step] }) : Response.json({ message: 'down' }, { status: 503 });
  }) as typeof fetch;
  const view = render(<FloDraftSteps base="/b" sandboxId="d" tick={0} />);
  await waitFor(() => screen.getByText('New invoice for Acme'));
  view.rerender(<FloDraftSteps base="/b" sandboxId="d" tick={1} />);
  await waitFor(() => screen.getByRole('button', { name: 'Try again' }));
  assert.ok(screen.getByText('New invoice for Acme'), 'the change is still listed');
});

test('a failed first load still shows Try again, so a saved change is never invisible (Codex #1075)', async () => {
  setComponentWorkspace('owner');
  const { FloDraftSteps } = await import('../components/intelligence/FloDraftSteps');
  globalThis.fetch = (async () => Response.json({ message: 'down' }, { status: 503 })) as typeof fetch;
  render(<FloDraftSteps base="/b" sandboxId="d" tick={0} />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'Try again' }), 'a failed initial load offers a retry'));
});

test('a turn that fails after saving a change still shows the change (Codex #1075)', async () => {
  setComponentWorkspace('owner');
  let turnFailed = false;
  const savedDuringTurn = { ...step, id: 'st2', preview: { ...step.preview, title: 'Invoice saved during failed turn' } };
  globalThis.fetch = (async (input, init) => {
    const path = String(input), method = init?.method || 'GET';
    if (path.endsWith('/sandboxes') && method === 'GET') return Response.json({ sandboxes: [draft] });
    if (path.endsWith('/assistant/turn')) { turnFailed = true; return Response.json({ status: 'error', message: 'answer failed' }, { status: 502 }); }
    if (path.endsWith('/sandboxes/draft-1')) return Response.json({ id: 'draft-1', revision: 'r1', steps: turnFailed ? [step, savedDuringTurn] : [step] });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;
  render(<Copilot />);
  await waitFor(() => screen.getByText('New invoice for Acme'));
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Make an invoice' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await waitFor(() => assert.ok(screen.getByRole('alert'), 'the failed answer is shown'));
  await waitFor(() => assert.ok(screen.getByText('Invoice saved during failed turn'), 'the draft reloads after failure'));
  assert.ok(screen.getByText('New invoice for Acme'), 'the prior change is retained');
  assert.equal(turnFailed, true);
});

test('FLO-10: an attached receipt is read into the question box for the person to check, and nothing is sent yet', async () => {
  setComponentWorkspace('owner');
  const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input), method = init?.method || 'GET';
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined });
    if (path.endsWith('/sandboxes') && method === 'GET') return Response.json({ sandboxes: [draft] });
    if (path.endsWith('/api/ai/process')) return Response.json({ draft: { vendorName: 'Power Co', documentNumber: null, date: '2026-11-28', dueDate: null, currency: 'JPY', totalMinor: 12000, taxMinor: null, lines: [], needsReview: ['date'] } });
    if (path.endsWith('/sandboxes/draft-1')) return Response.json({ id: 'draft-1', revision: 'r1', steps: [] });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;
  render(<Copilot />);
  const input = await waitFor(() => screen.getByLabelText(/Attach a receipt or bill/) as HTMLInputElement);
  fireEvent.change(input, { target: { files: [new window.File(['receipt-bytes'], 'r.jpg', { type: 'image/jpeg' })] } });
  await waitFor(() => assert.match((screen.getByLabelText('Your question') as HTMLTextAreaElement).value, /Total: 12000 JPY/));
  const ocr = calls.find(c => c.path.endsWith('/api/ai/process'));
  assert.equal(ocr?.body?.task, 'read-document');
  assert.equal((ocr?.body?.payload as Record<string, unknown>)?.workspaceId, 'component-workspace', 'the read is tied to the books it was attached in');
  assert.ok(!calls.some(c => c.path.endsWith('/assistant/turn')), 'the person sends it, not the attach');
});

test('FLO-10: a viewer gets no attach button (viewers cannot draft)', async () => {
  setComponentWorkspace('viewer');
  globalThis.fetch = (async () => Response.json({ message: 'missing' }, { status: 404 })) as typeof fetch;
  render(<Copilot />);
  await waitFor(() => screen.getByLabelText('Your question'));
  assert.ok(!screen.queryByLabelText(/Attach a receipt or bill/));
});

test('an uncertain turn warns before retry and reloads saved draft steps without reposting', async () => {
  setComponentWorkspace('owner');
  let calls = 0;
  const saved = { ...step, id: 'uncertain', preview: { ...step.preview, title: 'Saved while answer was interrupted' } };
  globalThis.fetch = (async (input, init) => {
    const path = String(input), method = init?.method || 'GET';
    if (path.endsWith('/sandboxes') && method === 'GET') return Response.json({ sandboxes: [draft] });
    if (path.endsWith('/assistant/turn')) {
      calls++;
      return Response.json({ status: 'error', code: 'TURN_UNCERTAIN', message: 'The turn may have drafted changes. Review the draft before starting another turn.' }, { status: 503 });
    }
    if (path.endsWith('/sandboxes/draft-1')) return Response.json({ id: 'draft-1', revision: 'r1', steps: calls ? [saved] : [] });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;
  render(<Copilot />);
  await waitFor(() => screen.getByRole('button', { name: 'Send question' }));
  fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Make an invoice' } });
  fireEvent.click(screen.getByRole('button', { name: 'Send question' }));
  await waitFor(() => assert.match(screen.getByRole('alert').textContent ?? '', /draft.*before retrying/i));
  await waitFor(() => assert.ok(screen.getByText('Saved while answer was interrupted')));
  assert.equal(calls, 1, 'the UI did not re-execute the turn');
});
