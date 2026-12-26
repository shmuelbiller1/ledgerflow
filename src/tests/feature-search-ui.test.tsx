import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import AllToolsMenu from '../components/layout/AllToolsMenu';
import FeedbackWidget from '../components/support/FeedbackWidget';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { resetButtonOrderCacheForTests } from '../hooks/useButtonOrder';
import { registerAreaText } from '../locales/table';
import heFeature from '../locales/he/feature-search.json';

registerAreaText('he', 'feature-search', heFeature);

describe('feature search in the menu and support (P2.8, P3)', () => {
  beforeEach(() => {
    setComponentWorkspace('owner');
    useAuthStore.setState({ isAdmin: true });
    useUIStore.setState({ isProMode: false, developerMode: true, language: 'en', pinnedPages: [], activeTab: 'dashboard' as never, newRecord: null, isQuickEntryOpen: false, isImporterOpen: false });
    localStorage.clear();
    resetButtonOrderCacheForTests();
  });
  afterEach(cleanup);

  test('All tools finds a job by what the person wants to do and opens it', () => {
    render(<AllToolsMenu onSelect={() => {}} />);
    fireEvent.change(screen.getByLabelText('Find a tool'), { target: { value: 'send an invoice' } });
    const actions = screen.getAllByRole('button', { name: /New invoice/ });
    fireEvent.click(actions[0]);
    assert.equal(useUIStore.getState().newRecord, 'invoice');
    assert.equal(useUIStore.getState().activeTab, 'sales');
  });

  test('All tools finds a misspelt tool name and can pin the page from the result', () => {
    render(<AllToolsMenu onSelect={() => {}} />);
    fireEvent.change(screen.getByLabelText('Find a tool'), { target: { value: 'brandng' } });
    const pins = screen.getAllByRole('button', { name: /Add Settings: Branding/ });
    fireEvent.click(pins[0]);
    assert.equal(useUIStore.getState().pinnedPages.length, 1);
    assert.equal(useUIStore.getState().pinnedPages[0].tab, 'settings');
    assert.match(String(useUIStore.getState().pinnedPages[0].sub), /brand/);
  });

  test('the menu search is focusable, closes the phone sheet and returns focus to the page at 390px width', () => {
    const original = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
    const main = document.createElement('main');
    main.id = 'main-content';
    main.tabIndex = -1;
    document.body.appendChild(main);
    useUIStore.setState({ isSidebarOpen: true });
    try {
      render(<AllToolsMenu onSelect={() => {}} />);
      const input = screen.getByLabelText('Find a tool');
      input.focus();
      assert.equal(document.activeElement, input);
      fireEvent.change(input, { target: { value: 'match bank lines' } });
      const action = screen.getAllByRole('button', { name: /Match bank lines/ })[0];
      assert.equal(action.tagName, 'BUTTON');
      assert.equal(action.tabIndex, 0);
      fireEvent.click(action);
      assert.equal(useUIStore.getState().isSidebarOpen, false, 'phone navigation sheet closes');
      assert.equal(document.activeElement, main, 'focus returns to the opened page');
    } finally {
      main.remove();
      Object.defineProperty(window, 'innerWidth', { value: original, configurable: true });
    }
  });

  test('support feedback suggests features locally and keeps the draft when opened', async () => {
    render(<FeedbackWidget />);
    await act(async () => { window.dispatchEvent(new window.Event('ledgerflow:feedback')); });
    fireEvent.click(screen.getByLabelText('A tool or feature is missing'));
    const label = await screen.findByLabelText('What tool or feature do you need, and what would you use it for?');
    fireEvent.change(label, { target: { value: 'I need to send estimtes to a customer' } });
    await waitFor(() => assert.ok(screen.getByText(/You may be looking for/)), { timeout: 1500 });
    assert.ok(screen.getByText(/Estimates & Quotes/));
    const openButtons = screen.getAllByRole('button', { name: 'Open feature' });
    assert.ok(openButtons.length >= 1);
    assert.ok(screen.getAllByRole('button', { name: 'Add to my shortcuts' }).length >= 1);
    fireEvent.click(openButtons[0]);
    assert.equal(useUIStore.getState().activeTab, 'estimates');
    // draft stays in the device store for this workspace
    assert.match(String(localStorage.getItem('ledgerflow:unfinished:v1:["test-user","component-workspace"]')), /send estimtes/);
    await act(async () => { window.dispatchEvent(new window.Event('ledgerflow:feedback')); });
    await screen.findByLabelText('What tool or feature do you need, and what would you use it for?');
    assert.equal((screen.getByLabelText('What tool or feature do you need, and what would you use it for?') as HTMLTextAreaElement).value, 'I need to send estimtes to a customer');
  });

  const sentTickets = (t: { after: (done: () => void) => void }) => {
    const sent: Array<Record<string, unknown>> = [], before = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      if (String(input).includes('/commands/support.ticket')) sent.push((JSON.parse(String(init?.body)) as { input: Record<string, unknown> }).input);
      return new Response('null', { headers: { 'Content-Type': 'application/json' } });
    };
    t.after(() => { globalThis.fetch = before; });
    return sent;
  };
  const askFor = async (words: string) => {
    render(<FeedbackWidget />);
    await act(async () => { window.dispatchEvent(new window.Event('ledgerflow:feedback')); });
    fireEvent.click(screen.getByLabelText('A tool or feature is missing'));
    fireEvent.change(await screen.findByLabelText(/What tool or feature do you need/), { target: { value: words } });
    await screen.findByText(/You may be looking for/, undefined, { timeout: 1500 });
  };

  test('P3.6: "That was it" keeps which feature it was as solved, never the words typed, and the form starts empty', async t => {
    const sent = sentTickets(t);
    await askFor('I need to send estimtes to a secret customer');
    const row = screen.getByText(/Estimates & Quotes/).closest('li')!;
    await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'That was it' })); });
    assert.equal(sent.length, 1);
    assert.match(String(sent[0].subject), /^Found with a suggestion: .*Estimates & Quotes/);
    assert.equal(sent[0].solved, true);
    assert.match(String(sent[0].body), /\nFeature: page:estimates\n/);
    assert.doesNotMatch(JSON.stringify(sent[0]), /secret|estimtes/);
    assert.equal(screen.queryByRole('dialog'), null);
    await act(async () => { window.dispatchEvent(new window.Event('ledgerflow:feedback')); });
    assert.equal((screen.getByLabelText('What happened?') as HTMLTextAreaElement).value, '');
  });

  test('P3.6: sent all the same, the message says which features were suggested', async t => {
    const sent = sentTickets(t);
    await askFor('I need to send estimtes to a customer');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Send' })); });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].solved, undefined);
    assert.match(String(sent[0].body), /\nSuggested, but not it: .*Estimates & Quotes/);
    assert.match(String(sent[0].body), /\nSuggested feature ids: .*page:estimates/);
    assert.match(String(sent[0].body), /I need to send estimtes to a customer$/);
  });

  test('P3.6: a failed outcome record says so, keeps the form open and lets the person try again', async t => {
    const before = globalThis.fetch;
    let attempts = 0;
    globalThis.fetch = async input => {
      if (String(input).includes('/commands/support.ticket')) {
        attempts++;
        if (attempts === 1) return new Response(JSON.stringify({ message: 'Server unavailable' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('null', { headers: { 'Content-Type': 'application/json' } });
    };
    t.after(() => { globalThis.fetch = before; });
    await askFor('I need to send estimtes to a secret customer');
    const row = screen.getByText(/Estimates & Quotes/).closest('li')!;
    await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'That was it' })); });
    assert.match(screen.getByRole('alert').textContent || '', /Could not note which feature it was/);
    assert.ok(screen.getByRole('dialog'), 'the form stays open when the outcome was not recorded');
    assert.equal((screen.getByLabelText(/What tool or feature do you need/) as HTMLTextAreaElement).value, 'I need to send estimtes to a secret customer');
    await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'That was it' })); });
    assert.equal(attempts, 2);
    assert.equal(screen.queryByRole('dialog'), null, 'a later success closes the form');
  });

  test('P3.6: a guest sees suggestions but is not offered "That was it" because nothing can be kept', async () => {
    useAuthStore.setState({ user: null, currentWorkspaceId: null, isGuest: true });
    render(<FeedbackWidget />);
    await act(async () => { window.dispatchEvent(new window.Event('ledgerflow:feedback')); });
    fireEvent.click(screen.getByLabelText('A tool or feature is missing'));
    fireEvent.change(await screen.findByLabelText(/What tool or feature do you need/), { target: { value: 'I need to send estimtes to a customer' } });
    await screen.findByText(/You may be looking for/, undefined, { timeout: 1500 });
    assert.ok(screen.getByText(/Estimates & Quotes/));
    assert.equal(screen.queryByRole('button', { name: 'That was it' }), null);
  });

  test('unrelated bug text shows no suggestions and can still be sent', async () => {
    render(<FeedbackWidget />);
    await act(async () => { window.dispatchEvent(new window.Event('ledgerflow:feedback')); });
    const label = await screen.findByLabelText('What happened?');
    fireEvent.change(label, { target: { value: 'The page crashed with an error code' } });
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(screen.queryByText(/You may be looking for/), null);
    assert.equal((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled, false);
  });
});
