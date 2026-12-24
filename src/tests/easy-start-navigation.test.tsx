import './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import MostUsedGroup from '../components/layout/MostUsedGroup';
import MostUsedSetting from '../components/platform/settings/MostUsedSetting';
import UnfinishedWorkPanel from '../components/layout/UnfinishedWorkPanel';
import StartHerePanel from '../components/dashboard/StartHerePanel';
import BookmarksGroup from '../components/layout/BookmarksGroup';
import WorkspaceSwitcher from '../components/layout/WorkspaceSwitcher';
import Breadcrumbs from '../components/layout/Breadcrumbs';
import { AssistantMessage } from '../components/intelligence/AssistantMessage';
import { useMostUsedTracker } from '../hooks/useMostUsedTracker';
import { featureNavigation } from '../lib/floFeatureNavigation';
import { featureCatalog } from '../lib/featureCatalog';
import { firstWeekStorageKey } from '../lib/firstWeekChecklist';
import { loadMostUsed, mostUsedStorageKey, recordMostUsedPage, setMostUsedEnabled, topMostUsedPages } from '../lib/mostUsedPages';
import { draftData, loadDrafts, removeDraft, saveDraft, unfinishedStorageKey } from '../lib/unfinishedWork';
import { bookmarkStorageKey } from '../lib/bookmarks';
import { shouldShowChoice } from '../lib/singleChoice';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { startHereDismissedKey } from '../lib/startHereDismissal';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { registerAreaText } from '../locales/table';
import heFeature from '../locales/he/feature-search.json';

registerAreaText('he', 'feature-search', heFeature);

describe('Most used and side-panel order (EASY-1, EASY-2)', () => {
  beforeEach(() => {
    localStorage.clear();
    setComponentWorkspace('owner');
    useAuthStore.setState({ isAdmin: true });
    useUIStore.setState({ isProMode: false, developerMode: true, language: 'en', activeTab: 'dashboard' as never, pinnedPages: [], newRecord: null });
  });
  afterEach(cleanup);

  test('Most used is off by default, counts only permitted pages, per person and workspace, and never moves pages', () => {
    assert.equal(recordMostUsedPage('u1', 'w1', { tab: 'sales' }), false, 'off: does not count');
    setMostUsedEnabled('u1', 'w1', true);
    recordMostUsedPage('u1', 'w1', { tab: 'sales' });
    recordMostUsedPage('u1', 'w1', { tab: 'sales' });
    recordMostUsedPage('u1', 'w1', { tab: 'off-page' });
    assert.equal(recordMostUsedPage('u1', 'w2', { tab: 'sales' }), false, 'another workspace starts off');
    const state = loadMostUsed('u1', 'w1');
    assert.deepEqual(state, { enabled: true, counts: { sales: 2, 'off-page': 1 } });
    assert.deepEqual(loadMostUsed('u2', 'w1').counts, {});
    const allowed = new Map([['sales', { tab: 'sales' as const }], ['reports:pnl', { tab: 'reports' as const, sub: 'pnl' }]]);
    assert.deepEqual(topMostUsedPages(state, allowed).map(item => item.key), ['sales'], 'a page that cannot be opened is not shown');
    assert.equal(localStorage.getItem(mostUsedStorageKey('u1', 'w1'))?.includes('"sales":2'), true);
  });

  test('opening pages does not change the daily tool order or bookmarks', () => {
    localStorage.setItem('ledgerflow:button-order:v1:["u1","w1"]', JSON.stringify({ version: 1, lists: { daily: ['banking', 'sales'] } }));
    const orderBefore = localStorage.getItem('ledgerflow:button-order:v1:["u1","w1"]');
    setMostUsedEnabled('u1', 'w1', true);
    recordMostUsedPage('u1', 'w1', { tab: 'reports', sub: 'pnl' });
    recordMostUsedPage('u1', 'w1', { tab: 'reports', sub: 'pnl' });
    assert.equal(localStorage.getItem('ledgerflow:button-order:v1:["u1","w1"]'), orderBefore);
  });

  test('Most used is switched in Settings and appears in the sidebar only when on and visited', () => {
    const setting = render(<MostUsedSetting />);
    const sw = screen.getByRole('switch', { name: 'Most used' });
    assert.equal(sw.getAttribute('aria-checked'), 'false');
    fireEvent.click(sw);
    assert.equal(loadMostUsed('test-user', 'component-workspace').enabled, true);
    setting.unmount();
    const uid = useAuthStore.getState().user!.uid;
    const hidden = render(<MostUsedGroup expanded />);
    assert.equal(hidden.container.innerHTML, '', 'on but no visits: no sidebar section');
    hidden.unmount();
    act(() => { recordMostUsedPage(uid, 'component-workspace', { tab: 'sales' }); });
    render(<MostUsedGroup expanded />);
    assert.ok(screen.getByRole('button', { name: /Sales/ }));
    cleanup();
    setMostUsedEnabled(uid, 'component-workspace', false);
    render(<MostUsedGroup expanded />);
    assert.equal(document.body.textContent?.includes('Most used'), false, 'off: no sidebar section or switch');
  });
});

describe('Start here and unfinished work (EASY-3, EASY-4, EASY-6)', () => {
  beforeEach(() => {
    localStorage.clear();
    setComponentWorkspace('owner');
    useAuthStore.setState({ isAdmin: true });
    useUIStore.setState({ isProMode: false, developerMode: true, language: 'en', activeTab: 'dashboard' as never, newRecord: null, isQuickEntryOpen: false, isImporterOpen: false, pinnedPages: [] });
  });
  afterEach(cleanup);

  test('Start here asks a job and opens the exact action; a viewer sees it disabled', () => {
    useLedgerStore.setState({ transactions: [] });
    const { rerender } = render(<StartHerePanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Send an invoice' }));
    assert.equal(useUIStore.getState().newRecord, 'invoice');
    fireEvent.click(screen.getByRole('button', { name: 'Record an expense' }));
    assert.equal(useUIStore.getState().isQuickEntryOpen, true);
    fireEvent.click(screen.getByRole('button', { name: 'Import a bank file' }));
    assert.equal(useUIStore.getState().isImporterOpen, true);
    act(() => setComponentWorkspace('viewer'));
    rerender(<StartHerePanel />);
    assert.equal((screen.getByRole('button', { name: 'Send an invoice' }) as HTMLButtonElement).disabled, true, 'viewer cannot create');
  });

  test('Start here closes and stays closed, and hides when the books have entries', () => {
    useLedgerStore.setState({ transactions: [] });
    const uid = useAuthStore.getState().user!.uid;
    const first = render(<StartHerePanel />);
    fireEvent.click(screen.getByRole('button', { name: 'Close the start here panel' }));
    assert.equal(first.container.innerHTML, '');
    assert.equal(localStorage.getItem(startHereDismissedKey(uid, 'component-workspace')), 'true');
    first.unmount();
    const second = render(<StartHerePanel />);
    assert.equal(second.container.innerHTML, '', 'stays closed after reopening');
    second.unmount();
    localStorage.removeItem(startHereDismissedKey(uid, 'component-workspace'));
    useLedgerStore.setState({ transactions: [{ id: 'tx1' } as never] });
    const third = render(<StartHerePanel />);
    assert.equal(third.container.innerHTML, '', 'hidden when books are in use');
    useLedgerStore.setState({ transactions: [] });
  });

  test('setup checklist can be reopened from another page and its dismissal flags are cleared before mounting', () => {
    const uid = useAuthStore.getState().user!.uid;
    localStorage.setItem(startHereDismissedKey(uid, 'component-workspace'), 'true');
    localStorage.setItem(firstWeekStorageKey(uid, 'component-workspace'), 'dismissed');
    useUIStore.setState({ activeTab: 'sales' as never });
    render(<UnfinishedWorkPanel />);
    let reopened = 0;
    const listener = () => { reopened += 1; };
    window.addEventListener('ledgerflow:setup-reopen', listener);
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Open setup checklist' }));
      assert.equal(reopened, 1);
      assert.equal(useUIStore.getState().activeTab, 'dashboard');
      assert.equal(localStorage.getItem(startHereDismissedKey(uid, 'component-workspace')), null);
      assert.equal(localStorage.getItem(firstWeekStorageKey(uid, 'component-workspace')), null);
    } finally { window.removeEventListener('ledgerflow:setup-reopen', listener); }
  });

  test('clearing transaction filters removes the saved filter draft so it cannot return on reload', () => {
    function Tracker() { useMostUsedTracker(); return null; }
    render(<Tracker />);
    const uid = useAuthStore.getState().user!.uid;
    act(() => useUIStore.getState().setFilterCriteria({ dateFrom: '2024-01-01' } as never));
    assert.ok(draftData(uid, 'component-workspace', 'filters'), 'draft saved while filters exist');
    act(() => useUIStore.getState().setFilterCriteria(null));
    assert.equal(draftData(uid, 'component-workspace', 'filters'), undefined, 'clearing filters removes the draft');
  });

  test('saved transaction filters stay under Unfinished work and are not applied on open', () => {
    const uid = useAuthStore.getState().user!.uid;
    saveDraft(uid, 'component-workspace', { id: 'filters', kind: 'filters', page: { tab: 'transactions' }, data: { q: 'acme' } });
    useUIStore.setState({ filterCriteria: { dateFrom: '2024-02-01' } as never });
    function Tracker() { useMostUsedTracker(); return null; }
    render(<Tracker />);
    assert.equal((useUIStore.getState().filterCriteria as { q?: string } | null)?.q, undefined, 'mount does not replace the filter');
    cleanup();
    render(<UnfinishedWorkPanel />);
    fireEvent.click(screen.getByRole('button', { name: /Continue Transaction filters/ }));
    assert.equal((useUIStore.getState().filterCriteria as { q?: string } | null)?.q, 'acme', 'Continuing applies the saved filter');
    assert.equal(useUIStore.getState().activeTab, 'transactions');
  });

  test('unfinished drafts stay per person and workspace; the list continues or discards them', () => {
    saveDraft('u1', 'w1', { id: 'feedback', kind: 'feedback', page: { tab: 'sales' }, data: { body: 'half typed' } });
    saveDraft('u1', 'w1', { id: 'filters', kind: 'filters', page: { tab: 'transactions' }, data: { q: 'acme' } });
    saveDraft('u1', 'w2', { id: 'feedback', kind: 'feedback', page: { tab: 'sales' }, data: { body: 'other workspace' } });
    assert.equal(loadDrafts('u1', 'w1').length, 2);
    assert.equal(loadDrafts('u1', 'w2').length, 1);
    assert.equal(draftData<{ body: string }>('u1', 'w1', 'feedback')?.body, 'half typed');
    removeDraft('u1', 'w1', 'filters');
    assert.equal(loadDrafts('u1', 'w1').length, 1);
    localStorage.clear();
    setComponentWorkspace('owner');
    const uid = useAuthStore.getState().user!.uid;
    saveDraft(uid, 'component-workspace', { id: 'filters', kind: 'filters', page: { tab: 'transactions' }, data: { q: 'acme' } });
    assert.match(String(localStorage.getItem(unfinishedStorageKey(uid, 'component-workspace'))), /acme/);
    render(<UnfinishedWorkPanel />);
    assert.ok(screen.getAllByText(/Transaction filters/).length >= 1);
    fireEvent.click(screen.getByRole('button', { name: /Discard Transaction filters/ }));
    assert.equal(loadDrafts(uid, 'component-workspace').length, 0);
    assert.ok(screen.getByText('Nothing unfinished in this workspace.'));
  });
});

describe('One choice only, bookmarks and breadcrumbs (EASY-5, EASY-7)', () => {
  beforeEach(() => {
    localStorage.clear();
    setComponentWorkspace('owner');
    useAuthStore.setState({ isAdmin: true });
    useUIStore.setState({ isProMode: false, developerMode: true, language: 'en', activeTab: 'sales' as never, newRecord: null, pinnedPages: [] });
  });
  afterEach(cleanup);

  test('a choice is hidden with one option and shown with a second, while workspace creation stays reachable', () => {
    assert.equal(shouldShowChoice([1]), false);
    assert.equal(shouldShowChoice([1, 2]), true);
    const single = useAuthStore.getState().workspaces;
    let created = 0;
    const { unmount } = render(<WorkspaceSwitcher onSelect={() => {}} onNewWorkspace={() => { created += 1; }} />);
    assert.equal(screen.queryByRole('button', { name: /Test workspace/ }), null, 'one workspace: no choice');
    assert.ok(screen.getByText('Test workspace'));
    fireEvent.click(screen.getByRole('button', { name: 'New Workspace' }));
    assert.equal(created, 1, 'creating a second workspace remains available');
    unmount();
    act(() => useAuthStore.setState({ workspaces: [...single, { ...single[0], id: 'w2', name: 'Second books', uid: 'other', roles: { 'test-user': 'viewer' } }] }));
    render(<WorkspaceSwitcher onSelect={() => {}} />);
    assert.ok(screen.getByRole('button', { name: /Test workspace/ }), 'two workspaces: the choice returns');
  });

  test('an action bookmark is saved, opened and removed from the shared list', () => {
    const uid = useAuthStore.getState().user!.uid;
    const key = bookmarkStorageKey(uid, 'component-workspace');
    localStorage.setItem(key, JSON.stringify({ version: 1, pages: [{ tab: 'sales', action: 'newInvoice' }] }));
    render(<BookmarksGroup expanded />);
    const open = screen.getByRole('button', { name: 'Open bookmark New invoice' });
    fireEvent.click(open);
    assert.equal(useUIStore.getState().newRecord, 'invoice');
    fireEvent.click(screen.getByRole('button', { name: 'Remove bookmark New invoice' }));
    assert.equal(screen.queryByRole('button', { name: 'Open bookmark New invoice' }), null);
  });

  test('Flo navigation keeps the report subpage in the new-tab link and hash navigation opens it', () => {
    const catalog = featureCatalog({ language: 'en', role: 'owner', isOwner: true });
    const navigation = featureNavigation('open who owes me', catalog, { language: 'en', role: 'owner', isOwner: true });
    assert.ok(navigation && 'page' in navigation && navigation.page);
    assert.deepEqual(navigation.page, { tab: 'reports', sub: 'ar-aging' });
    assert.equal(featureNavigation('Find customer Acme', catalog, { language: 'en', role: 'owner', isOwner: true }), null, 'a data question goes to Flo, not page navigation');
    for (const question of [
      'show me the biggest invoices', 'open invoices for Acme', 'show profit this month', 'show expenses for March',
      'show profit for March', 'show me the invoices from October', 'show expenses over 500 last month',
      'where is my money going', 'show me how much Blue Heron owes us', 'show the balance of the bank account',
      'open invoice INV-1042',
    ]) {
      assert.equal(featureNavigation(question, catalog, { language: 'en', role: 'owner', isOwner: true }), null, `"${question}" is a question for Flo, not a page name`);
    }
    assert.deepEqual((featureNavigation('open settings', catalog, { language: 'en', role: 'owner', isOwner: true }) as { page: unknown }).page, { tab: 'settings' });
    assert.deepEqual((featureNavigation('open currencies', catalog, { language: 'en', role: 'owner', isOwner: true }) as { page: unknown }).page, { tab: 'settings', sub: 'currencies' });
    assert.equal((featureNavigation('open new invoice', catalog, { language: 'en', role: 'owner', isOwner: true }) as { actionId: string }).actionId, 'newInvoice');
    render(<AssistantMessage message={{ id: 1, role: 'assistant', text: 'Open who owes me', source: { kind: 'shortcut' }, page: 'reports', pageSub: 'ar-aging' }} />);
    const link = screen.getByRole('link', { name: /Open reports in a new tab/i });
    assert.match(link.getAttribute('href') || '', /#reports\/ar-aging$/);
    act(() => { window.location.hash = '#reports/ar-aging'; window.dispatchEvent(new window.Event('hashchange')); });
    assert.equal(useUIStore.getState().activeTab, 'reports');
    assert.equal(useUIStore.getState().activeReportTab, 'ar-aging');
  });

  test('breadcrumbs name the workspace, area and page and offer a back button', () => {
    useUIStore.setState({ activeTab: 'reports' as never, activeReportTab: 'pnl' });
    let wentBack = 0;
    const original = window.history.back;
    window.history.back = () => { wentBack += 1; };
    try {
      render(<Breadcrumbs />);
      const nav = screen.getByRole('navigation', { name: 'Breadcrumb' });
      assert.match(nav.textContent || '', /Test workspace/);
      assert.match(nav.textContent || '', /Reports and planning/);
      assert.match(nav.textContent || '', /Profit & Loss/);
      assert.equal(nav.querySelector('[aria-current="page"]')?.textContent, 'Reports · Profit & Loss');
      fireEvent.click(screen.getByRole('button', { name: 'Go back' }));
      assert.equal(wentBack, 1);
    } finally { window.history.back = original; }
  });

  test('the breadcrumb is left out on main pages', () => {
    useUIStore.setState({ activeTab: 'dashboard' as never });
    const { container } = render(<Breadcrumbs />);
    assert.equal(container.innerHTML, '');
  });

  test('bookmarks can be dragged into a new order', () => {
    const uid = useAuthStore.getState().user!.uid;
    const key = bookmarkStorageKey(uid, 'component-workspace');
    localStorage.setItem(key, JSON.stringify({ version: 1, pages: [{ tab: 'sales' }, { tab: 'purchases' }, { tab: 'banking' }] }));
    render(<BookmarksGroup expanded />);
    const buttons = screen.getAllByRole('button', { name: /^Open bookmark/ });
    buttons.forEach((button, index) => {
      button.getBoundingClientRect = () => ({ left: 0, right: 200, top: index * 48, bottom: index * 48 + 44, width: 200, height: 44, x: 0, y: index * 48, toJSON: () => ({}) });
    });
    const pointer = (target: Element | Window, type: 'pointerdown' | 'pointermove' | 'pointerup', clientX: number, clientY: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY });
      Object.defineProperties(event, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } });
      act(() => { target.dispatchEvent(event); });
    };
    const third = buttons[2];
    pointer(third, 'pointerdown', 100, 2 * 48 + 20);
    pointer(window, 'pointermove', 100, 48 + 6);
    pointer(window, 'pointerup', 100, 48 + 6);
    const saved = JSON.parse(localStorage.getItem(key) || '{}').pages as Array<{ tab: string }>;
    assert.deepEqual(saved.map(p => p.tab), ['sales', 'banking', 'purchases']);
    assert.equal(screen.getAllByRole('button', { name: /^Open bookmark/ })[1].getAttribute('aria-label'), 'Open bookmark Bank Connections');
  });
});
