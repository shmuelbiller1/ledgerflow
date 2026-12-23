import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AssistantMessage } from '../components/intelligence/AssistantMessage';
import { RETENTION_NOTICE } from '../lib/floQuality/retention';

afterEach(() => cleanup());

const options = {
  categories: [
    { id: 'wrong_calculation', label: 'Wrong calculation', he: 'חישוב שגוי' },
    { id: 'wrong_period', label: 'Wrong period', he: 'תקופה שגויה' },
  ],
  decision: { allowed: true, reason: 'allowed', policy: 'members' },
  // The real notice the route sends, not a hand-written copy: a shape change must fail here rather than
  // leave the dialog rendering `undefined` for every reader.
  retention: RETENTION_NOTICE,
  plan: 'free',
  diagnosticsPreference: 'default',
  explanation: { en: 'Anyone in this workspace with a writing role may share content.', he: 'כל מי שיש לו תפקיד כתיבה יכול לשתף תוכן.' },
};

function stubFetch(decision = options.decision) {
  const calls: Array<{ path: string; body?: Record<string, unknown> }> = [];
  globalThis.fetch = (async (input, init) => {
    const path = String(input);
    calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined });
    if (path.endsWith('/flo/feedback/options')) return Response.json({ ...options, decision });
    if (path.endsWith('/flo/feedback/preview')) return Response.json({
      status: 'success', share: { diagnostics: true, questionAndAnswer: true, previousMessages: true, selectedAccountingDetails: true }, decision,
      preview: { items: [
        { label: 'Your question and Flo’s answer', detail: '[INVOICE_1] was paid.', included: true },
        { label: 'Earlier messages', detail: 'Hi [CUSTOMER_1]', included: true },
        { label: 'Accounting details', detail: 'basis: accrual', included: true },
      ], retention: [], sending: true },
      cleaned: { questionAndAnswer: '[INVOICE_1] was paid.', previousMessages: 'Hi [CUSTOMER_1]', selectedAccountingDetails: 'basis: accrual', diagnostics: 'app=1' },
    });
    if (path.endsWith('/flo/feedback')) return Response.json({ feedbackId: 'flo-feedback-1', ticketId: 'feedback-abcd1234', reference: 'ABCD1234' }, { status: 201 });
    return Response.json({ message: 'missing' }, { status: 404 });
  }) as typeof fetch;
  return calls;
}

const answer = { id: 1, role: 'assistant' as const, text: 'Yes — INV-1003 was paid.', executionId: 'flo-exec-9' };

test('an answer with an execution id can be rated; the dialog sends only what was ticked', async () => {
  const calls = stubFetch();
  render(<AssistantMessage message={answer} question="Was INV-1003 paid?" workspaceId="w" />);
  fireEvent.click(screen.getByRole('button', { name: 'Not helpful' }));
  assert.ok(await screen.findByRole('dialog'));
  await waitFor(() => assert.ok(screen.getByText('Wrong calculation')));
  // The notice the server sends is on screen before anything is shared: the dialog reads the same field
  // names the route sends (`support`, `cleaned`, `training`), so a rename shows up as a missing sentence.
  assert.ok(screen.getByText(RETENTION_NOTICE.en.support), 'the sentence about what is shared is shown');
  assert.ok(screen.getByText(RETENTION_NOTICE.en.cleaned));
  assert.ok(screen.getByText(RETENTION_NOTICE.en.training));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Wrong calculation' }));
  fireEvent.click(screen.getByRole('checkbox', { name: /Your question and Flo’s answer/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  assert.ok(await screen.findByText(/ABCD1234/));
  const post = calls.find(call => call.path.endsWith('/flo/feedback') && call.body);
  assert.ok(post?.body);
  assert.equal(post.body.executionId, 'flo-exec-9');
  assert.equal(post.body.rating, 'down');
  assert.deepEqual(post.body.categories, ['wrong_calculation']);
  assert.deepEqual(post.body.share, { diagnostics: true, questionAndAnswer: true, previousMessages: false, selectedAccountingDetails: false });
  assert.deepEqual(post.body.sharedText, { questionAndAnswer: { question: 'Was INV-1003 paid?', answer: 'Yes — INV-1003 was paid.' } });
});

test('the report dialog has checkboxes for earlier messages and accounting details, and Preview shows the server-cleaned report before Send', async () => {
  const calls = stubFetch();
  render(<AssistantMessage message={{ ...answer, figures: [{ books: 'posted', period: { startDate: '2026-11-01', endDate: '2026-11-30' }, basis: 'accrual' }] }}
    question="Was INV-1003 paid?" previousMessages={[{ role: 'person', text: 'Hi, I am checking November.' }, { role: 'flo', text: 'Ready.' }]} workspaceId="w" />);
  fireEvent.click(screen.getByRole('button', { name: 'Not helpful' }));
  const dialog = await screen.findByRole('dialog');
  const inside = within(dialog);
  await waitFor(() => assert.ok(inside.getByText('Wrong calculation')));
  fireEvent.click(inside.getByRole('checkbox', { name: /Earlier messages/ }));
  fireEvent.click(inside.getByRole('checkbox', { name: /Selected accounting details/ }));
  fireEvent.click(inside.getByRole('checkbox', { name: /Your question and Flo’s answer/ }));
  fireEvent.click(inside.getByRole('button', { name: 'Preview' }));
  const preview = await inside.findByTestId('report-preview');
  assert.ok(within(preview).getByText('Report preview'));
  assert.ok(within(preview).getByText(/\[INVOICE_1\] was paid\./));
  assert.ok(within(preview).getAllByText(/Hi \[CUSTOMER_1\]/).length > 0);
  assert.ok(within(preview).getAllByText(/basis: accrual/).length > 0);
  assert.equal(calls.some(call => call.path.endsWith('/flo/feedback') && call.body?.rating), false, 'Preview writes nothing');
  const previewCall = calls.find(call => call.path.endsWith('/flo/feedback/preview'));
  assert.ok(previewCall?.body);
  assert.equal(previewCall.body.language, 'en');
  assert.deepEqual(previewCall.body.share, { diagnostics: true, questionAndAnswer: true, previousMessages: true, selectedAccountingDetails: true });
  assert.ok(previewCall.body.sharedText);
  fireEvent.click(inside.getByRole('button', { name: 'Send' }));
  assert.ok(await inside.findByText(/ABCD1234/));
  const post = calls.find(call => call.path.endsWith('/flo/feedback') && call.body?.rating);
  assert.deepEqual(post?.body?.sharedText, {
    questionAndAnswer: { question: 'Was INV-1003 paid?', answer: 'Yes — INV-1003 was paid.' },
    previousMessages: [{ role: 'person', text: 'Hi, I am checking November.' }, { role: 'flo', text: 'Ready.' }],
    selectedAccountingDetails: { books: 'posted', period: '2026-11-01..2026-11-30', basis: 'accrual' },
  });
});

test('an answer with no execution id has no thumbs: there is nothing to attach a rating to', () => {
  render(<AssistantMessage message={{ id: 2, role: 'assistant', text: 'Hello' }} workspaceId="w" />);
  assert.equal(screen.queryByRole('button', { name: 'Helpful' }), null);
  assert.equal(screen.queryByRole('button', { name: 'Not helpful' }), null);
});

test('a workspace policy that forbids sharing disables the content box and says why', async () => {
  stubFetch({ allowed: false, reason: 'policy-off', policy: 'off' });
  render(<AssistantMessage message={answer} question="Was INV-1003 paid?" workspaceId="w" />);
  fireEvent.click(screen.getByRole('button', { name: 'Not helpful' }));
  assert.ok(await screen.findByRole('dialog'));
  await waitFor(() => assert.ok(screen.getByText(/does not allow sharing book content/i)));
  const box = screen.getByRole('checkbox', { name: /Your question and Flo’s answer/ }) as HTMLInputElement;
  assert.equal(box.disabled, true);
  assert.equal(box.checked, false);
});

test('a note written under “Not helpful” is never posted after switching to “Helpful”', async () => {
  const calls = stubFetch();
  render(<AssistantMessage message={answer} question="Was INV-1003 paid?" workspaceId="w" />);
  fireEvent.click(screen.getByRole('button', { name: 'Not helpful' }));
  const dialog = await screen.findByRole('dialog');
  const inside = within(dialog);
  await waitFor(() => assert.ok(inside.getByText('Wrong calculation')));
  fireEvent.click(inside.getByRole('checkbox', { name: 'Wrong calculation' }));
  fireEvent.change(inside.getByLabelText(/Anything else/), { target: { value: 'The total looks wrong.' } });
  // Switching the rating hides the note and the categories: neither may leave the browser unseen.
  fireEvent.click(inside.getByRole('button', { name: 'Helpful' }));
  assert.equal(inside.queryByLabelText(/Anything else/), null);
  assert.equal(inside.queryByText('Wrong calculation'), null);
  fireEvent.click(inside.getByRole('button', { name: 'Send' }));
  await inside.findByText(/ABCD1234/);
  const post = calls.find(call => call.path.endsWith('/flo/feedback') && call.body);
  assert.ok(post?.body);
  assert.equal(post.body.rating, 'up');
  assert.equal(post.body.note, undefined, 'a hidden note is not sent');
  assert.equal(post.body.categories, undefined, 'hidden categories are not sent');
});

test('Escape asks before throwing away a half-written report, and closes when it is empty', async () => {
  stubFetch();
  render(<AssistantMessage message={answer} question="Was INV-1003 paid?" workspaceId="w" />);
  fireEvent.click(screen.getByRole('button', { name: 'Not helpful' }));
  assert.ok(await screen.findByRole('dialog'));
  await waitFor(() => assert.ok(within(screen.getByRole('dialog')).getByText('Wrong calculation')));
  // Nothing written yet: Escape closes the dialog (through the shared dialog lifecycle).
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  await waitFor(() => assert.equal(screen.queryByRole('dialog'), null));

  fireEvent.click(screen.getByRole('button', { name: 'Not helpful' }));
  const reopened = await screen.findByRole('dialog');
  const inside = within(reopened);
  await waitFor(() => assert.ok(inside.getByText('Wrong calculation')));
  fireEvent.change(inside.getByLabelText(/Anything else/), { target: { value: 'Still working on this' } });
  const confirm = window.confirm;
  let asked = false;
  window.confirm = (() => { asked = true; return false; }) as typeof window.confirm;
  try {
    fireEvent.keyDown(reopened, { key: 'Escape' });
    assert.equal(asked, true, 'a dirty report asks before closing');
    assert.ok(screen.queryByRole('dialog'), 'and stays open when the person says no');
  } finally {
    window.confirm = confirm;
  }
});
