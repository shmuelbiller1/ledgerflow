/**
 * A-286: the assistant screens in Hebrew. With the reader's language set to Hebrew, the chat panel (empty
 * chat, page sharing, memory settings, the changes Flo drafted), the floating panel, one answer of each
 * source, the drafts review screen and the server's refusals (allowance used, model unavailable, busy) show no
 * English left: every visible word, label, placeholder and tooltip is checked. Only the name "Flo", "AI",
 * "PDF", IDs, currency codes and command names, what the server or the model wrote (given here in Hebrew), and text marked
 * `lang="en"` (the English page shortcuts) may be Latin. English stays the default.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import Copilot from '../components/intelligence/Copilot';
import FloatingAssistant from '../components/intelligence/FloatingAssistant';
import SandboxReviewView from '../components/ledger/SandboxReviewView';
import { AssistantMessage } from '../components/intelligence/AssistantMessage';
import { ASSISTANT_NAME } from '../config/assistantIdentity';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useUIStore } from '../stores/useUIStore';
import { getSupabase } from '../lib/db/client';

const DRAFT = '11111111-1111-4111-8111-111111111111';
const ALLOWED = new Set(['Flo', 'AI', 'PDF', 'Acme']);
/** ISO currency codes (KWD, JPY…) are codes, as IDs are: the books' currency is shown next to amounts in every language. */
const CURRENCY_CODES = new Set(Intl.supportedValuesOf('currency'));

afterEach(async () => {
  cleanup();
  useUIStore.setState({ language: 'en' });
  sessionStorage.clear();
  getSupabase().realtime.disconnect();
  await getSupabase().auth.dispose();
});

/** Every Latin word a Hebrew reader would see or hear, outside what is allowed. */
function englishLeft(root: ParentNode = document.body): string[] {
  const said: string[] = [];
  const walk = document.createTreeWalker(root as Node, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const parent = node.parentElement;
    if (!parent || parent.closest('[lang="en"], script, style')) continue;
    said.push(node.textContent || '');
  }
  for (const el of Array.from((root as Element).querySelectorAll?.('[aria-label], [title], [placeholder]') ?? [])) {
    if (el.closest('[lang="en"]')) continue;
    for (const name of ['aria-label', 'title', 'placeholder']) said.push(el.getAttribute(name) || '');
  }
  return said.flatMap(text => text.split(/\s+/))
    .filter(word => !/[\d_.]/.test(word)) // IDs, dates, amounts and command names
    .map(word => word.replace(/[^A-Za-z]/g, ''))
    .filter(word => word.length > 1 && !ALLOWED.has(word) && !CURRENCY_CODES.has(word));
}
const noEnglish = (where: string) => assert.deepEqual([...new Set(englishLeft())], [], `English left on ${where}`);

const step = (id: string, position: number, state: string, extra: Record<string, unknown> = {}) => ({
  id, position, command: 'invoice.create', input: {}, state, failureReason: null, inverse: null,
  preview: { title: `חשבונית ללקוח ${position}`, lines: ['120 לחודש'], accounts: [{ accountId: 'ar', accountName: 'לקוחות', amountCents: 12000 }], effectiveDate: '2026-11-18' },
  ...extra,
});
const draftReview = (steps: unknown[]) => ({ id: DRAFT, revision: 'rev-1', steps, accepted: [], skipped: [], outcome: 'review' });

function stubServer(answer: (method: string, path: string) => { status?: number; body: unknown } | undefined) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method || 'GET';
    const path = String(input).replace(/^.*\/api\/v1\/workspaces\/[^/]+/, '');
    const found = answer(method, path) ?? { status: 404, body: { status: 'error', message: 'missing' } };
    return new Response(JSON.stringify(found.body), { status: found.status ?? 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
}

test('the name in the Hebrew text is the assistant\'s name', () => {
  assert.equal(ASSISTANT_NAME, 'Flo', 'the Hebrew table spells the name: change it there too');
});

test('the chat panel in Hebrew: empty chat, page sharing, memory, drafted changes; the refusals in Hebrew', async () => {
  setComponentWorkspace('owner');
  useUIStore.setState({ language: 'he' });
  let refusal: { status: number; body: unknown } = { status: 429, body: { status: 'error', code: 'ASSISTANT_LIMIT_REACHED', message: 'This workspace has used all 50 assistant answers included in its plan for 2026-12.' } };
  stubServer((method, path) => {
    if (path === '/sandboxes' && method === 'GET') return { body: { sandboxes: [{ id: DRAFT, createdAt: '2026-11-18T10:00:00Z', expiresAt: '2026-11-25T10:00:00Z', pendingSteps: 2 }] } };
    if (path === `/sandboxes/${DRAFT}` && method === 'GET') return { body: draftReview([step('s1', 1, 'pending'), step('s2', 2, 'needs-recheck'), step('s3', 3, 'failed', { failureReason: 'התקופה סגורה' })]) };
    if (path === '/sandboxes/memory') return { body: { settings: { enabled: true, compressAfterDays: 7, budgetTokens: 16000 }, savedMessages: 4, extraTokensPerQuestion: { minTokens: 0, maxTokens: 16000 }, retentionDays: 365 } };
    if (path.endsWith('/assistant/turn')) return refusal;
    return undefined;
  });
  render(<Copilot preservePage />);
  await screen.findByLabelText('סביבת הטיוטה');
  await screen.findByText('ממתינים לכם: 3 שינויים');
  assert.ok(screen.getByRole('button', { name: 'מה יתרת המזומנים שלי?' }), 'the example questions are in Hebrew');
  // every part opened: the options menu, Flo settings (the memory switch lives there), how it works, page sharing, memory
  fireEvent.click(screen.getByRole('button', { name: 'אפשרויות נוספות לעוזר' }));
  fireEvent.click(screen.getByRole('button', { name: 'הגדרות Flo' }));
  for (const details of Array.from(document.querySelectorAll('details'))) { details.open = true; fireEvent(details, new (details.ownerDocument.defaultView as Window & typeof globalThis).Event('toggle')); }
  fireEvent.click(screen.getByLabelText('שיתוף טקסט מהדף עם העוזר'));
  await screen.findByText('זיכרון: פעיל (4 הודעות שמורות)');
  assert.ok(document.querySelector('bdi[lang="en"]'), 'the English page shortcuts are marked as English');
  noEnglish('the chat panel');

  // the allowance used, the model unavailable, busy: each refusal in Hebrew, with the draft warning
  fireEvent.click(screen.getByLabelText('שיתוף טקסט מהדף עם העוזר'));
  const ask = async (expected: RegExp) => {
    fireEvent.change(screen.getByLabelText('השאלה שלכם'), { target: { value: 'מי חייב לי כסף?' } });
    fireEvent.click(screen.getByRole('button', { name: 'שליחת השאלה' }));
    await waitFor(() => assert.ok(screen.getAllByRole('alert').some(el => expected.test(el.textContent || ''))));
  };
  await ask(/ניצלה החודש את מכסת העוזר.*ייתכן שנוצרה טיוטה/);
  refusal = { status: 503, body: { status: 'error', code: 'ASSISTANT_MODEL_UNAVAILABLE', message: 'The assistant model is not configured.' } };
  await ask(/מודל העוזר אינו מוגדר/);
  refusal = { status: 503, body: { status: 'error', code: 'ASSISTANT_BUSY', message: 'The assistant is busy for this workspace.' } };
  await ask(/העוזר עסוק כרגע/);
  noEnglish('the refusals');
});

test('the floating panel and each kind of answer in Hebrew; the model\'s own words stay as written', async () => {
  setComponentWorkspace('viewer');
  useUIStore.setState({ language: 'he' });
  stubServer(() => undefined);
  render(<FloatingAssistant />);
  fireEvent.click(screen.getByRole('button', { name: /שאלו את Flo/ }));
  await screen.findByRole('button', { name: 'הגדלת העוזר' });
  noEnglish('the floating panel');
  cleanup();
  const long = Array.from({ length: 200 }, (_, i) => `- שורה ${i + 1}`).join('\n');
  render(<>
    <AssistantMessage message={{ id: 1, role: 'user', text: 'מי חייב לי כסף?' }} />
    <AssistantMessage message={{ id: 2, role: 'assistant', text: 'ל-**Acme** יש יתרה פתוחה.', source: { kind: 'books' } }} />
    <AssistantMessage message={{ id: 3, role: 'assistant', text: `| לקוח | סכום |\n|---|---:|\n| Acme | 10 |\n\n${long}`, source: { kind: 'ai' } }} />
    <AssistantMessage message={{ id: 4, role: 'assistant', text: 'אין תשובת AI.', source: { kind: 'ai-off' } }} />
    <AssistantMessage message={{ id: 5, role: 'assistant', text: 'פתחו את הדף.', source: { kind: 'shortcut' }, page: 'sales' }} />
  </>);
  assert.equal(screen.getAllByRole('region', { name: 'תשובה, ניתנת לגלילה' }).length, 1, 'the answer with a table and many lines scrolls');
  // the page's own ID is a link target, not a word to translate
  assert.ok(screen.getByRole('link', { name: 'פתיחת sales בכרטיסייה חדשה' }));
  for (const link of screen.getAllByRole('link')) link.setAttribute('lang', 'en');
  noEnglish('the answers');
});

test('the drafts review screen in Hebrew, and English is still the default', async () => {
  setComponentWorkspace('owner');
  stubServer((method, path) => {
    if (path === '/sandboxes' && method === 'GET') return { body: { sandboxes: [{ id: DRAFT, createdAt: '2026-11-18T10:00:00Z', expiresAt: '2026-11-25T10:00:00Z', pendingSteps: 2 }, { id: '22222222-2222-4222-8222-222222222222', createdAt: '2026-11-19T10:00:00Z', expiresAt: '2026-11-26T10:00:00Z', pendingSteps: 0 }] } };
    if (path === `/sandboxes/${DRAFT}`) return { body: draftReview([step('s1', 1, 'pending'), step('s2', 2, 'needs-recheck'), step('s3', 3, 'failed', { failureReason: 'התקופה סגורה' }), step('s4', 4, 'accepted', { inverse: { command: 'invoice.void', input: {} } })]) };
    if (path === `/sandboxes/${DRAFT}/tools/run_report`) return { body: { accounts: [{ id: 'ar', name: 'לקוחות', code: '1200', type: 'asset', debit: 12000, credit: 0, netSigned: 12000 }], totalDebit: 12000, totalCredit: 0, isBalanced: false } };
    return undefined;
  });
  const { unmount } = render(<SandboxReviewView />);
  await screen.findByText('Accept all ready steps');
  unmount();
  useUIStore.setState({ language: 'he' });
  render(<SandboxReviewView />);
  await screen.findByText('סך הכול (לא מאוזן)');
  assert.ok(screen.getByText('הספרים השתנו: יש לבדוק שוב'));
  assert.ok(screen.getByRole('columnheader', { name: 'חובה' }));
  noEnglish('the drafts review screen');
});
