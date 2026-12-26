/**
 * The quick-entry window ("paid $80 lunch card yesterday") used to hand only { amount } to onAdd. The save
 * ignores `amount`, so every entry reached the server with no lines and was refused: "Failed to add
 * transaction. Protocol interrupted. Invalid transaction structure: at least 2 lines required."
 * These tests render the window, save through the real handleQuickAdd and stub only the server.
 */
import { describeSaveFailures, standardChart, stubServer, serverScenarios, captureToasts, settle, saveWasSent, assertNoSuccess, switchWorkspace, type ServerCall } from './helpers/failureHarness';
import { setComponentWorkspace } from './helpers/componentFixtures';
import test, { afterEach, beforeEach, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { getSupabase } from '../lib/db/client';
import MagicEntry from '../components/ledger/MagicEntry';
import { aiService } from '../services/aiService';
import { useLedgerStore } from '../stores/useLedgerStore';

const SENTENCE = 'paid $80 lunch card yesterday';
const isTxSave = (call: ServerCall) => call.method === 'POST' && /\/api\/v1\/transactions$/.test(call.url);

// Quick entry posts only in two-decimal books and reads a bare $ as the books' dollars, so these
// sentences are about dollar books on purpose: pinned to USD even in the yen/KWD runs (the JPY and CAD
// tests below change the books after opening). CUR-2: unpinned, the yen run refused every sentence.
async function openAndParse(sentence = SENTENCE) {
  const { useAuthStore } = await import('../stores/useAuthStore');
  useAuthStore.setState({ workspaces: useAuthStore.getState().workspaces.map(w => ({ ...w, currency: 'USD' })) });
  mock.method(aiService, 'parseMagicEntry', async () => null); // the local parser reads the sentence
  useLedgerStore.setState({ accounts: standardChart(), transactions: [], baseCurrency: 'USD' });
  render(<MagicEntry />);
  fireEvent.change(screen.getByLabelText('Describe the transaction'), { target: { value: sentence } });
  await act(async () => { await new Promise(r => setTimeout(r, 900)); }); // the window parses after 800 ms
}
// EU-B6: with no rule or history the window asks for the account (and here the money account: the text says
// "card" and these books have none), so the person picks Office supplies and Checking before saving
const chooseAccounts = (account = 'office', money = 'cash') => act(async () => {
  const pick = screen.queryByLabelText('Account for the entry');
  if (pick) fireEvent.change(pick, { target: { value: account } });
  const from = screen.queryByLabelText('Bank, cash or card account for the entry');
  if (from) fireEvent.change(from, { target: { value: money } });
});
const save = async () => {
  await chooseAccounts();
  await act(async () => { fireEvent.click(screen.getByText(/Looks Right - Save It/)); });
};

describeSaveFailures({
  name: 'quick entry (MagicEntry)',
  collections: ['transactions', 'accounts'],
  stub: { isSave: isTxSave },
  refusedWords: /locked|Failed to add/i,
  open: () => openAndParse(),
  save,
  draftKept() {
    assert.equal((screen.getByLabelText('Describe the transaction') as HTMLInputElement).value, SENTENCE);
    assert.ok(screen.getByText(/Looks Right - Save It/), 'the parsed entry is still there to save again');
  },
});

describe('quick entry: what it sends', () => {
  beforeEach(() => { setComponentWorkspace('owner'); useLedgerStore.getState().resetStore(); });
  afterEach(async () => {
    cleanup();
    mock.restoreAll();
    getSupabase().realtime.disconnect();
    await getSupabase().auth.dispose();
  });

  test('a parsed sentence posts two balanced lines (expense debit, cash credit) and says added only after the server', async () => {
    const toasts = captureToasts();
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse();
    await save();
    await settle();
    const sent = server.saves();
    assert.equal(sent.length, 1);
    const lines = (sent[0].body as { transaction: { lines: { accountId: string; amountCents: number }[] } }).transaction.lines;
    assert.deepEqual(lines.map(l => [l.accountId, l.amountCents]), [['office', 8000], ['cash', -8000]]);
    assert.ok(toasts.of('success').some(t => /Transaction added/.test(t)));
  });

  test('EU-B6: nothing known — the window asks for the account, shows where it posts, and sends nothing until chosen', async () => {
    const toasts = captureToasts();
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse('paid $80 lunch yesterday');
    assert.match(screen.getByTestId('magic-entry-preview').textContent || '', /choose the account/);
    assert.ok(screen.getByText(/Which account is/), 'it asks instead of guessing');
    await act(async () => { fireEvent.click(screen.getByText(/Looks Right - Save It/)); });
    await settle();
    assert.equal(server.saves().length, 0, 'nothing posted before the person chose');
    assert.ok(toasts.of('error').some(t => /Which account is/.test(t)));
    await act(async () => { fireEvent.change(screen.getByLabelText('Account for the entry'), { target: { value: 'office' } }); });
    // the only bank account is used, and the preview says so before saving
    assert.match(screen.getByTestId('magic-entry-preview').textContent || '', /^Office supplies · .*80\.00 from Checking$/);
    await act(async () => { fireEvent.click(screen.getByText(/Looks Right - Save It/)); });
    await settle();
    const lines = (server.saves()[0].body as { transaction: { lines: { accountId: string; amountCents: number }[] } }).transaction.lines;
    assert.deepEqual(lines.map(l => [l.accountId, l.amountCents]), [['office', 8000], ['cash', -8000]]);
  });

  test("EU-B6: the payee's history chooses the account, never the first expense account in the chart", async () => {
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    const { makeTransaction, makeChartAccount } = await import('./fixtures');
    const hosting = makeChartAccount({ workspaceId: 'component-workspace', id: 'hosting', code: '6100', name: 'Hosting', type: 'expense', category: 'Expense' });
    const earlier = (n: number) => makeTransaction({ id: `h${n}`, workspaceId: 'component-workspace', description: 'Acme Hosting', payee: 'Acme Hosting', status: 'completed', totalAmountCents: 4000,
      lines: [{ accountId: 'hosting', accountName: 'Hosting', amountCents: 4000 }, { accountId: 'cash', amountCents: -4000 }] });
    await openAndParse('paid $40 @Acme Hosting');
    act(() => { useLedgerStore.setState({ accounts: [...standardChart(), hosting], transactions: [earlier(1), earlier(2), earlier(3)] }); });
    assert.match(screen.getByTestId('magic-entry-preview').textContent || '', /^Hosting · /);
    assert.equal(screen.queryByLabelText('Account for the entry'), null, 'nothing to ask');
    await act(async () => { fireEvent.click(screen.getByText(/Looks Right - Save It/)); });
    await settle();
    const tx = (server.saves()[0].body as { transaction: { payee?: string; lines: { accountId: string }[] } }).transaction;
    assert.deepEqual(tx.lines.map(l => l.accountId), ['hosting', 'cash']);
    assert.equal(tx.payee, 'Acme Hosting');
  });

  test('a sentence with no amount is not sent; the user is told to enter one', async () => {
    const toasts = captureToasts();
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse('lunch with a client');
    if (screen.queryByText(/Looks Right - Save It/)) await save();
    await settle();
    assert.equal(server.saves().length, 0, 'nothing reached the server');
    assertNoSuccess(toasts);
  });

  test('saving again after a failed reply sends the identical request (same id and time), so the server replays it instead of posting twice', async () => {
    const server = stubServer(serverScenarios.network(), { isSave: isTxSave });
    await openAndParse();
    await save();
    await settle();
    await save();
    await settle();
    // the server compares the whole request with the one it holds for the id, so the retry must be identical
    const bodies = server.saves().map(c => JSON.stringify(c.body));
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0], bodies[1]);
  });

  test('the entry is posted in the books\' currency', async () => {
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse();
    await save();
    await settle();
    assert.equal((server.saves()[0].body as { transaction: { currency: string } }).transaction.currency, 'USD');
  });

  test('without a cash account nothing is posted (never both sides on one account)', async () => {
    const toasts = captureToasts();
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse();
    act(() => { useLedgerStore.setState({ accounts: standardChart().filter(a => a.id !== 'cash') }); });
    await save();
    await settle();
    assert.equal(server.saves().length, 0);
    assert.ok(toasts.of('error').some(t => /cash or bank account/.test(t)));
  });

  test('an amount in another currency than the books is not posted under the books\' currency', async () => {
    const toasts = captureToasts();
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse('paid €80 lunch card yesterday'); // the component workspace keeps USD books
    await save();
    await settle();
    assert.equal(server.saves().length, 0);
    assert.ok(toasts.of('error').some(t => /in EUR but your books are in USD/.test(t)));
  });

  test('lowercase ISO currency next to an amount is still refused rather than posted in book currency', async () => {
    const toasts = captureToasts();
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse('paid 80 eur for hosting');
    await save();
    await settle();
    assert.equal(server.saves().length, 0);
    assert.ok(toasts.of('error').some(t => /in EUR but your books are in USD/.test(t)));
  });

  // Codex on #1137: the local parser reads "Amazon" as the payee. Before, it was dropped, so the plan took the
  // merchant's name for the Amazon card and paid from it without asking; now it asks, and the payee is saved.
  test('EU-B6: the payee the local parser reads is the merchant, never the money account', async () => {
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse('paid Amazon 40 hosting');
    await act(async () => {
      useLedgerStore.setState({ accounts: [...standardChart(), { ...standardChart().find(a => a.id === 'cash')!, id: 'amazoncard', code: '2110', name: 'Amazon Credit Card', type: 'liability', category: 'Credit Card' }] });
    });
    assert.ok(screen.queryByLabelText('Bank, cash or card account for the entry'), 'it asks which account paid, never the Amazon card by name');
    await save();
    await settle();
    const tx = (server.saves()[0].body as { transaction: { payee?: string; lines: { accountId: string }[] } }).transaction;
    assert.deepEqual([tx.payee, tx.lines.map(l => l.accountId)], ['Amazon', ['office', 'cash']]);
  });

  test('an inactive account is never chosen for the entry', async () => {
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse();
    act(() => {
      useLedgerStore.setState({ accounts: [{ ...standardChart().find(a => a.id === 'office')!, id: 'old-office', isActive: false }, ...standardChart()] });
    });
    await save();
    await settle();
    const lines = (server.saves()[0].body as { transaction: { lines: { accountId: string }[] } }).transaction.lines;
    assert.deepEqual(lines.map(l => l.accountId), ['office', 'cash']);
  });

  test('books in a currency without two decimals (JPY) are sent to the full form, never scaled by 100', async () => {
    const toasts = captureToasts();
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse('paid 80 lunch cash today');
    const { useAuthStore } = await import('../stores/useAuthStore');
    act(() => {
      useAuthStore.setState({ workspaces: useAuthStore.getState().workspaces.map(w => ({ ...w, currency: 'JPY' })) });
    });
    await save();
    await settle();
    assert.equal(server.saves().length, 0);
    assert.ok(toasts.of('error').some(t => /two-decimal currencies/.test(t)));
  });

  test('two currencies in one sentence are refused; a bare $ fits any dollar books', async () => {
    const toasts = captureToasts();
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse('paid €80 from USD account');
    await save();
    await settle();
    assert.equal(server.saves().length, 0);
    assert.ok(toasts.of('error').some(t => /more than one currency/.test(t)));
    cleanup();
    const { useAuthStore } = await import('../stores/useAuthStore');
    await openAndParse();
    act(() => { useAuthStore.setState({ workspaces: useAuthStore.getState().workspaces.map(w => ({ ...w, currency: 'CAD' })) }); });
    await save();
    await settle();
    assert.equal((server.saves()[0]?.body as { transaction: { currency: string } } | undefined)?.transaction.currency, 'CAD');
  });

  test('any ISO currency code next to the amount is checked, not only a short list (80 SEK in USD books)', async () => {
    const toasts = captureToasts();
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse('paid 80 SEK lunch cash today');
    await save();
    await settle();
    assert.equal(server.saves().length, 0);
    assert.ok(toasts.of('error').some(t => /in SEK but your books are in USD/.test(t)));
  });

  test('ME1 (OPEN-160): ordinary words that happen to be currency codes are prose, not currencies', async () => {
    // TOP (paʻanga), ALL (lek) and CUP (Cuban peso) are ISO codes, but "20 top up", "30 all day" and "2 cup" are English
    for (const sentence of ['Paid 20 top up cash today', 'Spent 30 all day parking cash today', 'Bought 2 cup of coffee for $8 cash today']) {
      const toasts = captureToasts();
      stubServer(serverScenarios.ok(), { isSave: isTxSave });
      await openAndParse(sentence);
      await save();
      await settle();
      assert.equal(toasts.of('error').filter(t => /currenc|your books are in/i.test(t)).length, 0, `${sentence}: ${toasts.of('error').join(' | ')}`);
      cleanup();
    }
  });

  test('ME1: a well-known code in lower case still counts, and any code in capitals still counts', async () => {
    for (const [sentence, code] of [['paid 80 sek lunch cash today', 'SEK'], ['paid 20 TOP lunch cash today', 'TOP']] as const) {
      const toasts = captureToasts();
      const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
      await openAndParse(sentence);
      await save();
      await settle();
      assert.equal(server.saves().length, 0, sentence);
      assert.ok(toasts.of('error').some(t => new RegExp(`in ${code} but your books are in USD`).test(t)), `${sentence}: ${toasts.of('error').join(' | ')}`);
      cleanup();
    }
  });

  test('ME1 review: a lower-case code that is not an English word still counts ("80 thb" in dollar books is refused)', async () => {
    const toasts = captureToasts();
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse('paid 80 thb lunch cash today');
    await save();
    await settle();
    assert.equal(server.saves().length, 0);
    assert.ok(toasts.of('error').some(t => /in THB but your books are in USD/.test(t)), toasts.of('error').join(' | '));
  });

  test('ME1 review: the amount the currency marks is saved, not an earlier count ("2 cup of coffee for $8" is $8)', async () => {
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse('Bought 2 cup of coffee for $8 cash today');
    await save();
    await settle();
    assert.equal(server.saves().length, 1);
    const lines = (server.saves()[0].body as { transaction: { lines: { amountCents: number }[] } }).transaction.lines;
    assert.deepEqual(lines.map(l => Math.abs(l.amountCents)), [800, 800]);
  });

  test('a dollar sign with a prefix names its own currency (R$ is reais, not dollars)', async () => {
    const toasts = captureToasts();
    const server = stubServer(serverScenarios.ok(), { isSave: isTxSave });
    await openAndParse('paid R$80 lunch cash today');
    await save();
    await settle();
    assert.equal(server.saves().length, 0);
    assert.ok(toasts.of('error').some(t => /in BRL but your books are in USD/.test(t)));
  });

  test('a save that finishes after the user opened other books does not close or clear the window', async () => {
    const server = stubServer(serverScenarios.slow(), { isSave: isTxSave });
    let closed = 0;
    const { useAuthStore } = await import('../stores/useAuthStore');
    useAuthStore.setState({ workspaces: useAuthStore.getState().workspaces.map(w => ({ ...w, currency: 'USD' })) }); // dollar books, as openAndParse
    mock.method(aiService, 'parseMagicEntry', async () => null);
    useLedgerStore.setState({ accounts: standardChart(), transactions: [], baseCurrency: 'USD' });
    render(<MagicEntry isOpen onClose={() => { closed += 1; }} />);
    fireEvent.change(screen.getByLabelText('Describe the transaction'), { target: { value: SENTENCE } });
    await act(async () => { await new Promise(r => setTimeout(r, 900)); });
    await save();
    await saveWasSent(server);
    await switchWorkspace();
    server.answer({ status: 200, body: { status: 'success' } });
    await settle();
    assert.equal(closed, 0, 'the old save did not close the window');
  });
});

test('EASE P-23: a spoken entry lands in the sentence box, to be read and saved like a typed one', async () => {
  setComponentWorkspace('owner');
  const live: Array<{ onresult?: (event: unknown) => void }> = [];
  class Speech { onresult?: (event: unknown) => void; start() { live.push(this); } stop() {} abort() {} }
  const view = window as unknown as Record<string, unknown>;
  view.SpeechRecognition = Speech;
  try {
    render(<MagicEntry />);
    fireEvent.click(await screen.findByRole('button', { name: 'Speak an entry' }));
    act(() => { live[0].onresult?.({ resultIndex: 0, results: [[{ transcript: SENTENCE }]] }); });
    assert.equal(screen.getByLabelText<HTMLInputElement>('Describe the transaction').value, SENTENCE);
  } finally { view.SpeechRecognition = undefined; }
});
