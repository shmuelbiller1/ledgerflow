import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import {
  buildResetDemoWorkspace,
  canUseDemoSandbox,
  seedCountryDemoWorkspace,
} from '../lib/countryDemoWorkspace';
import {
  evaluateFirstMonthChecklist,
  loadFirstMonthManualState,
  saveFirstMonthStep,
} from '../lib/firstMonthChecklist';
import { buildOnboardingEmails } from '../lib/onboardingEmails';
import {
  articlesForScreen,
  findScreenHelpDoc,
  HOW_TO_ARTICLES,
  SCREEN_HELP_DOCS,
  searchHowToArticles,
} from '../lib/helpCenterArticles';
import { CHANGELOG_RELEASES, filterChangelogReleases } from '../lib/changelogEntries';
import {
  auditScreenTranslations,
  translateScreenString,
} from '../lib/i18n/screenTranslations';
import { SCREEN_TRANSLATION_TABLE } from './helpers/allScreenTranslations';
import GuestCountrySamplePicker from '../components/support/GuestCountrySamplePicker';
import FirstMonthOnboardingHub from '../components/support/FirstMonthOnboardingHub';
import AccessibilityAndLanguagePanel from '../components/support/AccessibilityAndLanguagePanel';
import HelpGuideView from '../components/support/HelpGuideView';
import ScreenHelpHeader, { ScreenHelpDialog } from '../components/support/ScreenHelpHeader';
import { currentScreenHelp } from '../lib/screenHelpIndex';
import ReleaseNotes from '../components/support/ReleaseNotes';
import { setChosenLanguage } from '../locales/table';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { computeBalanceSheet, computeProfitAndLoss, computeTrialBalance } from '../server/reports/computeReports';

afterEach(() => {
  cleanup();
  localStorage.clear();
  useAuthStore.setState({ user: null, isGuest: true });
});

describe('G-3, G-9, G-23: 1-year Israel & US sample workspaces and guest-only reset safety', () => {
  test('canUseDemoSandbox blocks signed-in users and permits only unsigned guest sessions', () => {
    assert.equal(canUseDemoSandbox({ isGuest: true, user: null }), true);
    assert.equal(canUseDemoSandbox({ isGuest: false, user: null }), false);
    assert.equal(canUseDemoSandbox({ isGuest: false, user: { uid: 'user-123' } }), false);
    assert.equal(canUseDemoSandbox({ isGuest: true, user: { uid: 'user-123' } }), false);
  });

  test('IL and US sample companies cover all 12 months with strictly balanced double-entry books', () => {
    for (const country of ['IL', 'US'] as const) {
      const seeded = seedCountryDemoWorkspace(`ws-${country.toLowerCase()}`, country);
      assert.equal(seeded.currency, country === 'IL' ? 'ILS' : 'USD');
      assert.equal(seeded.accounts.length, 6);
      assert.equal(seeded.invoices.length, 12);
      assert.equal(seeded.bills.length, 12);

      const months = new Set(seeded.transactions.map(tx => tx.date.slice(0, 7)));
      assert.equal(months.size, 12, `${country} sample must span all 12 months`);

      const tb = computeTrialBalance(seeded.accounts, seeded.transactions, '2025-12-31', undefined, 'USD');
      assert.equal(tb.isBalanced, true, `${country} trial balance must balance to the minor unit`);
      assert.equal(tb.totalDebit, tb.totalCredit);

      const bs = computeBalanceSheet(seeded.accounts, seeded.transactions, '2025-12-31', undefined, 'USD');
      assert.equal(bs.isBalanced, true, `${country} balance sheet must balance`);

      const pl = computeProfitAndLoss(seeded.accounts, seeded.transactions, '2025-01-01', '2025-12-31', 'USD');
      assert.ok(pl.income.total > pl.expense.total, `${country} sample produces positive annual profit`);
    }
  });

  test('buildResetDemoWorkspace supports both clean starter books and empty zeroed books', () => {
    const starter = buildResetDemoWorkspace('ws-demo', 'starter');
    assert.equal(starter.transactions.length, 2);
    const starterTb = computeTrialBalance(starter.accounts, starter.transactions, '2026-12-31', undefined, 'USD');
    assert.equal(starterTb.isBalanced, true);

    const clean = buildResetDemoWorkspace('ws-demo', 'empty');
    assert.equal(clean.accounts.length, 0);
    assert.equal(clean.transactions.length, 0);
    assert.equal(clean.invoices.length, 0);
    assert.equal(clean.bills.length, 0);
  });
});

describe('G-2 & G-8: First-month checklist and Day 1 / Day 3 / Day 7 onboarding email templates', () => {
  test('evaluates automatic ledger milestones and per-user manual overrides cleanly', () => {
    const emptyEval = evaluateFirstMonthChecklist(
      {
        hasBankActivity: false,
        hasOpeningBalance: false,
        hasIssuedInvoice: false,
        hasReconciledStatement: false,
        hasTaxSetupOrReturn: false,
      },
      {},
    );
    assert.equal(emptyEval.totalCount, 5);
    assert.equal(emptyEval.completedCount, 0);

    const saved = saveFirstMonthStep('owner-1', 'ws-alpha', 'first-vat-report', true);
    assert.equal(loadFirstMonthManualState('owner-1', 'ws-alpha')['first-vat-report'], true);
    assert.equal(loadFirstMonthManualState('owner-2', 'ws-alpha')['first-vat-report'], undefined);

    const fullEval = evaluateFirstMonthChecklist(
      {
        hasBankActivity: true,
        hasOpeningBalance: true,
        hasIssuedInvoice: true,
        hasReconciledStatement: true,
        hasTaxSetupOrReturn: false,
      },
      saved,
    );
    assert.equal(fullEval.completedCount, 5);
  });

  test('the first-month checklist uses only explicit marks, isolates each user and workspace, and survives remounts', () => {
    const workspace = setComponentWorkspace('owner');
    const original = useLedgerStore.getState();
    // Neither arbitrary entries nor a tax rate prove opening balances or a tax return were reviewed.
    useLedgerStore.setState({ accounts: [{ id: 'a' }, { id: 'b' }], transactions: [{ id: 'ordinary' }], taxRates: [{ id: 'tax' }], reconciliations: [{ id: 'unfinished' }] } as never);
    try {
      const view = render(<FirstMonthOnboardingHub />);
      assert.ok(screen.getByText('0 of 5 first-month milestones marked complete'));
      assert.ok(screen.getByText(/Progress is saved on your profile/));
      fireEvent.click(screen.getByRole('button', { name: 'Mark Record opening balances complete' }));
      assert.ok(screen.getByText('1 of 5 first-month milestones marked complete'));
      act(() => useAuthStore.setState({ currentWorkspaceId: 'other', workspaces: [{ ...workspace, id: 'other' }] }));
      assert.ok(screen.getByText('0 of 5 first-month milestones marked complete'));
      act(() => useAuthStore.setState({ currentWorkspaceId: workspace.id, workspaces: [workspace] }));
      assert.ok(screen.getByText('1 of 5 first-month milestones marked complete'));
      const firstUser = useAuthStore.getState().user!;
      act(() => useAuthStore.setState({ user: { ...firstUser, uid: 'other-user' } }));
      assert.ok(screen.getByText('0 of 5 first-month milestones marked complete'));
      act(() => useAuthStore.setState({ user: firstUser }));
      assert.ok(screen.getByText('1 of 5 first-month milestones marked complete'));
      view.unmount();
      render(<FirstMonthOnboardingHub />);
      assert.ok(screen.getByText('1 of 5 first-month milestones marked complete'));
    } finally {
      useLedgerStore.setState({ accounts: original.accounts, transactions: original.transactions, taxRates: original.taxRates, reconciliations: original.reconciliations });
    }
  });

  test('#1226: a mark on one device is read back on another, and the profile wins over the browser copy', () => {
    const workspace = setComponentWorkspace('owner');
    const user = useAuthStore.getState().user!;
    const otherDevice = { firstMonthProgress: { [workspace.id]: { bank: true, 'first-reconciliation': true } } };
    try {
      // A stale browser copy on this device says something different; the profile is the record.
      saveFirstMonthStep(user.uid, workspace.id, 'first-invoice', true);
      act(() => useAuthStore.setState({ userProfile: { uid: user.uid, ...otherDevice } as never }));
      render(<FirstMonthOnboardingHub />);
      assert.ok(screen.getByText('2 of 5 first-month milestones marked complete'),
        'the marks made on the other device are the two the profile holds, not this browser\'s one');

      // With no marks on the profile for this book yet, the browser copy is the starting point.
      act(() => useAuthStore.setState({ userProfile: { uid: user.uid, firstMonthProgress: {} } as never }));
      cleanup();
      render(<FirstMonthOnboardingHub />);
      assert.ok(screen.getByText('1 of 5 first-month milestones marked complete'),
        'an existing browser mark is not lost while the profile has none for the book');
    } finally {
      act(() => useAuthStore.setState({ userProfile: null }));
      localStorage.clear();
    }
  });

  test('the first-month checklist shows a mark only where it was actually kept', async () => {
    setComponentWorkspace('owner');
    localStorage.clear();
    act(() => useAuthStore.setState({ userProfile: null }));
    // The setup only "worked" because nothing had ever been marked for this person and book.
    saveFirstMonthStep(useAuthStore.getState().user!.uid, useAuthStore.getState().currentWorkspaceId, 'bank', false);
    saveFirstMonthStep(useAuthStore.getState().user!.uid, useAuthStore.getState().currentWorkspaceId, 'opening-balances', false);
    saveFirstMonthStep(useAuthStore.getState().user!.uid, useAuthStore.getState().currentWorkspaceId, 'first-invoice', false);
    saveFirstMonthStep(useAuthStore.getState().user!.uid, useAuthStore.getState().currentWorkspaceId, 'first-reconciliation', false);
    saveFirstMonthStep(useAuthStore.getState().user!.uid, useAuthStore.getState().currentWorkspaceId, 'first-vat-report', false);
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error('storage unavailable'); };
    try {
      render(<FirstMonthOnboardingHub />);
      fireEvent.click(screen.getByRole('button', { name: 'Mark Record opening balances complete' }));
      // Nothing was written to this browser: it must say so, not silently claim a saved mark.
      assert.ok(screen.getByRole('alert').textContent?.includes('could not be saved'));
      const stored = loadFirstMonthManualState(useAuthStore.getState().user!.uid, useAuthStore.getState().currentWorkspaceId);
      assert.equal(stored['opening-balances'], false, 'the browser copy still says the step was not marked');
    } finally { Storage.prototype.setItem = original; }
  });

  test('#1226: when neither the browser nor the profile keeps the mark, the tick goes back', async () => {
    setComponentWorkspace('owner');
    localStorage.clear();
    act(() => useAuthStore.setState({ userProfile: null }));
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new Error('storage unavailable'); };
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => { throw new Error('offline'); }) as typeof fetch;
    try {
      render(<FirstMonthOnboardingHub />);
      fireEvent.click(screen.getByRole('button', { name: 'Mark Record opening balances complete' }));
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
      assert.ok(screen.getByText('0 of 5 first-month milestones marked complete'),
        'a mark neither store kept is not shown as done');
      const alerts = screen.getAllByRole('alert').map(node => node.textContent || '').join(' ');
      assert.match(alerts, /could not be saved/);
      assert.match(alerts, /not on your profile/);
    } finally {
      Storage.prototype.setItem = originalSetItem;
      globalThis.fetch = originalFetch;
    }
  });

  test('email previews state that nothing is scheduled or sent, and checklist controls have Hebrew names', () => {
    setComponentWorkspace('owner');
    render(<FirstMonthOnboardingHub />);
    assert.ok(screen.getByText('Preview only. Emails are not scheduled or sent from this screen.'));
    fireEvent.click(screen.getByRole('button', { name: 'עברית' }));
    assert.ok(screen.getByText('תצוגה מקדימה בלבד. הודעות אינן מתוזמנות או נשלחות ממסך זה.'));
    assert.ok(screen.getAllByRole('button', { name: /^סימון .* כהושלם/ }).length === 5);
  });

  test('builds Day 1, Day 3, and Day 7 templates in both English and Hebrew with deep links', () => {
    const sequence = buildOnboardingEmails({
      ownerName: 'Dana',
      workspaceName: 'Studio Dana',
      appOrigin: 'https://books.example.com',
    });
    assert.deepEqual(sequence.map(item => item.day), [1, 3, 7]);
    for (const template of sequence) {
      assert.ok(template.subjectEn.includes('Studio Dana'));
      assert.ok(template.subjectHe.includes('Studio Dana'));
      assert.ok(template.plainTextEn.includes('https://books.example.com/#'));
      assert.ok(template.plainTextHe.includes('https://books.example.com/#'));
    }
  });
});

describe('G-1, G-4, G-6, G-7, G-10, G-11, G-22: Bilingual help center, docs, changelog, and translations', () => {
  test('every SCREEN_HELP_DOCS entry points to an existing bilingual Markdown file under docs/help/', () => {
    for (const doc of SCREEN_HELP_DOCS) {
      const absPath = path.resolve(process.cwd(), doc.docPath);
      assert.equal(fs.existsSync(absPath), true, `Missing help markdown: ${doc.docPath}`);
      const markdown = fs.readFileSync(absPath, 'utf8');
      assert.match(markdown, /## English/);
      assert.match(markdown, /## עברית/);
    }
    assert.equal(fs.existsSync(path.resolve(process.cwd(), 'docs/ACCESSIBILITY.md')), true);
  });

  test('provides the full set of bilingual EN/HE how-to guides searchable in both English and Hebrew', () => {
    // N-13 added howto-22-approving-bills (after howto-21-flo-can-cannot); the count is the list itself, so the heading and search stay honest
    assert.equal(HOW_TO_ARTICLES.length, 22);
    assert.equal(searchHowToArticles('').length, 22);
    assert.ok(searchHowToArticles('PCN874').length >= 1);
    assert.ok(searchHowToArticles('מע״מ').length >= 1);
    assert.ok(searchHowToArticles('התאמת חשבון בנק').length >= 1);
    assert.ok(articlesForScreen('sales').length >= 2);
    assert.equal(findScreenHelpDoc('reconciliation').slug, 'reconciliation');
  });

  test('weekly changelog entries filter by tag cleanly', () => {
    assert.ok(CHANGELOG_RELEASES.length >= 3);
    const banking = filterChangelogReleases('Banking');
    assert.ok(banking.length >= 1);
    assert.ok(banking.every(r => r.items.every(i => i.tag === 'Banking')));
  });

  test('audits all 12 core screen translation bundles and flags missing keys accurately', () => {
    assert.equal(SCREEN_TRANSLATION_TABLE.length, 12);
    const fullAudit = auditScreenTranslations(SCREEN_TRANSLATION_TABLE);
    assert.equal(fullAudit.every(row => row.coveragePercent === 100 && row.untranslatedKeys.length === 0), true);
    assert.equal(translateScreenString('sales', 'action.newInvoice', 'he'), 'חשבונית חדשה');
    assert.equal(translateScreenString('sales', 'action.newInvoice', 'en'), 'New Invoice');

    const withGap = auditScreenTranslations([
      {
        screenId: 'sales',
        screenNameEn: 'Sales',
        screenNameHe: 'מכירות',
        strings: [
          { key: 'title', en: 'Sales', he: 'מכירות' },
          { key: 'missing.key', en: 'Untranslated label', he: '' },
        ],
      },
    ]);
    assert.deepEqual(withGap[0].untranslatedKeys, ['missing.key']);
    assert.equal(withGap[0].coveragePercent, 50);
  });
});

describe('UI component rendering: HelpGuideView, GuestCountrySamplePicker, FirstMonthOnboardingHub, AccessibilityAndLanguagePanel, ScreenHelpHeader, ReleaseNotes', () => {
  test('renders HelpGuideView tabs, switches sample books in guest mode, and renders ReleaseNotes', () => {
    useAuthStore.setState({ user: null, isGuest: true });
    render(
      <>
        <HelpGuideView />
        <GuestCountrySamplePicker />
        <FirstMonthOnboardingHub />
        <AccessibilityAndLanguagePanel />
        <ScreenHelpHeader activeTab="sales" />
        <ReleaseNotes />
      </>,
    );

    fireEvent.click(screen.getByRole('button', { name: new RegExp(`How-to \\(${HOW_TO_ARTICLES.length} EN/HE\\)`, 'i') }));
    assert.ok(screen.getByText(new RegExp(`${HOW_TO_ARTICLES.length} Step-by-Step How-To Articles`, 'i')));

    fireEvent.click(screen.getAllByRole('button', { name: /Load Israel 1-year sample \(ILS\)/i })[0]);
    assert.ok(screen.getByText(/Loaded Galil Design Studio/i));
  });

  test('N-13: the bill page help button opens the approving-bills guide, in English and Hebrew', async () => {
    // the bill page's help button is the header Help control for the Purchases screen
    render(<ScreenHelpHeader activeTab="purchases" />);
    fireEvent.click(screen.getByRole('button', { name: 'Help for Purchases' }));
    const dialog = screen.getByRole('dialog');
    const openArticle = (title: string) => {
      const summary = Array.from(dialog.querySelectorAll('summary'))
        .find(node => node.textContent === title);
      assert.ok(summary, `"${title}" is listed on the Purchases help dialog`);
      fireEvent.click(summary!);
      return summary!;
    };
    openArticle('Approve a bill held for approval');
    assert.ok(within(dialog).getAllByText(/record page says who asked and when/).length >= 1,
      'opening the link shows the guide: who approves, the second-person rule and the limit');
    assert.ok(within(dialog).getAllByText(/held bill cannot be paid/).length >= 1,
      'and why a held bill cannot be paid yet');
    // and the same guide in Hebrew
    cleanup();
    useUIStore.setState({ language: 'he' });
    setChosenLanguage('he');
    try {
      render(<ScreenHelpHeader activeTab="purchases" />);
      fireEvent.click(await screen.findByRole('button', { name: 'עזרה עבור כסף יוצא' }));
      const heDialog = screen.getByRole('dialog');
      const heSummary = Array.from(heDialog.querySelectorAll('summary'))
        .find(node => node.textContent === 'אישור חשבונית ספק שממתינה לאישור');
      assert.ok(heSummary, 'the Hebrew title is on the Hebrew help dialog');
      fireEvent.click(heSummary!);
      assert.ok(within(heDialog).getByText(/כלל שני האנשים/), 'the Hebrew guide opens with its steps');
    } finally {
      useUIStore.setState({ language: 'en' });
      setChosenLanguage('en');
    }
  });

  test('G-11: the how-to screen filters by English and Hebrew and opens the matching article', () => {
    render(<HelpGuideView />);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(`How-to \\(${HOW_TO_ARTICLES.length} EN/HE\\)`, 'i') }));
    const search = screen.getByRole('textbox', { name: 'Search guide and workflows' });
    fireEvent.change(search, { target: { value: 'read-only customer invoice portal' } });
    assert.ok(screen.getByRole('heading', { name: 'Share the read-only customer invoice portal' }));
    assert.equal(screen.queryByRole('heading', { name: 'Record supplier bills and attach documents' }), null);
    fireEvent.change(search, { target: { value: 'שיתוף פורטל חשבוניות לקריאה ללקוח' } });
    assert.ok(screen.getByRole('heading', { name: 'Share the read-only customer invoice portal' }));
    fireEvent.click(screen.getByRole('button', { name: 'עברית' }));
    assert.ok(screen.getByRole('heading', { name: 'שיתוף פורטל חשבוניות לקריאה ללקוח' }));
    fireEvent.change(search, { target: { value: 'no-such-help-article-xyz' } });
    // Q-1: in Hebrew the count is Hebrew too
    assert.ok(screen.getByText(new RegExp(`0 מתוך ${HOW_TO_ARTICLES.length} מדריכים`)));
  });

  test('G-10: the sales help dialog exposes related articles beyond the first three', () => {
    render(<ScreenHelpHeader activeTab="sales" />);
    fireEvent.click(screen.getByRole('button', { name: 'Help for Sales' }));
    const dialog = screen.getByRole('dialog');
    assert.ok(within(dialog).getByText('Share the read-only customer invoice portal'));
  });

  test('G-10: every article appears in its declared screen help in both languages', () => {
    for (const language of ['en', 'he'] as const) {
      useUIStore.setState({ language });
      for (const tab of new Set(HOW_TO_ARTICLES.map(article => article.screenId))) {
        const entry = currentScreenHelp(tab, 'pnl', 'export', '');
        assert.ok(entry, `registered help for ${tab}`);
        render(<ScreenHelpDialog entry={entry} activeTab={tab} onClose={() => {}} />);
        const dialog = screen.getByRole('dialog');
        for (const article of HOW_TO_ARTICLES.filter(item => item.screenId === tab)) {
          const title = language === 'he' ? article.titleHe : article.titleEn;
          assert.ok(within(dialog).getByText(title), `${article.id} linked from ${tab} in ${language}`);
        }
        cleanup();
      }
    }
    useUIStore.setState({ language: 'en' });
  });

  test('G-10: report-specific and general guides appear once, with specific guides first in EN and HE', () => {
    for (const language of ['en', 'he'] as const) {
      useUIStore.setState({ language });
      for (const report of ['by-label', 'il-month-journey', 'us-quarter-journey', 'group-summary']) {
        const entry = currentScreenHelp('reports', report, 'export', '');
        assert.ok(entry, `help exists for ${report}`);
        const specific = articlesForScreen(report);
        const overlap = specific.filter(article => articlesForScreen('reports').some(general => general.id === article.id));
        assert.ok(overlap.length, `${report} exercises overlap`);
        render(<ScreenHelpDialog entry={entry} activeTab="reports" onClose={() => {}} />);
        const summaries = Array.from(screen.getByRole('dialog').querySelectorAll('summary')).map(node => node.textContent);
        for (const article of overlap) {
          const title = language === 'he' ? article.titleHe : article.titleEn;
          assert.equal(summaries.filter(text => text === title).length, 1, `${article.id} appears once on ${report} in ${language}`);
        }
        const titles = specific.map(article => language === 'he' ? article.titleHe : article.titleEn);
        const specificPositions = titles.map(title => summaries.indexOf(title));
        assert.ok(specificPositions.every(index => index >= 0));
        assert.deepEqual(specificPositions, [...specificPositions].sort((a, b) => a - b));
        const generalOnly = articlesForScreen('reports').find(article => !specific.some(item => item.id === article.id));
        if (generalOnly) assert.ok(summaries.indexOf(language === 'he' ? generalOnly.titleHe : generalOnly.titleEn) > Math.max(...specificPositions));
        cleanup();
      }
    }
    useUIStore.setState({ language: 'en' });
  });

  test('ScreenHelpDialog keeps Close help first and Open Help & Guide last for focus wrap', () => {
    render(
      <ScreenHelpDialog
        entry={{
          key: 'sales',
          id: 'sales',
          group: 'Core',
          label: 'Sales',
          labels: ['Sales'],
          labelHe: 'מכירות',
          help: 'Create and track invoices.',
          helpHe: 'יצירה ומעקב אחר חשבוניות.',
        }}
        activeTab="sales"
        onClose={() => {}}
      />,
    );
    const dialog = screen.getByRole('dialog');
    const buttons = Array.from(dialog.querySelectorAll('button'));
    assert.match(buttons[0].textContent || '', /Close help/);
    assert.match(buttons[buttons.length - 1].textContent || '', /Open Help & Guide/);
  });
});
