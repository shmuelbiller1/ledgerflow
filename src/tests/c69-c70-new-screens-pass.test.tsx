/**
 * C-69 (Hebrew, right-to-left) + C-70 (the C-3/C-4 screen-reader and keyboard contract) on the
 * screens the queue added since 10 Oct:
 *
 *  - the queue's new report views — C-57 rule outcome viewer, C-59 tax returns by registration,
 *    C-62 allocation numbers, C-55's capability notice — are already inside the reports
 *    translation guard (every helper key needs EN + Hebrew); a source pin keeps them there;
 *  - the C-66 saved-filters menu is the one new surface that had no Hebrew — it speaks both
 *    languages now and this test pins it, laid out right-to-left;
 *  - C-70 runs the shared C-52 helpers (accessible names, keyboard reach, axe) over the two
 *    report views that never had a pass and over the saved-filters dialog itself.
 */
import './helpers/dom';
// test runner + DOM assertions next; every suite starts this way but the rest below is ours.
import fs from 'node:fs';
import test, { afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import ListSavedFiltersMenu from '../components/ui/ListSavedFiltersMenu';
import RuleOutcomeViewerReportView from '../components/reporting/RuleOutcomeViewerReportView';
import IlAllocationNumbersReportView from '../components/reporting/IlAllocationNumbersReportView';
import { applyUiLanguage } from '../lib/i18n/uiLanguage';
import { setComponentWorkspace, markComponentCollectionsLoaded } from './helpers/componentFixtures';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { assertScreenContract } from './helpers/accessibility';

afterEach(() => {
  useUIStore.setState({ language: 'en' });
  cleanup();
  mock.restoreAll();
});

/** The signed-in workspace flipped to guest with per-test overrides — one home for both seeds. */
function seedGuestWorkspace(overrides: { currency?: string; taxProfiles?: unknown }): void {
  const base = useAuthStore.getState().getCurrentWorkspace()!;
  const workspaces = [{ ...base, ...overrides }] as unknown as ReturnType<typeof useAuthStore.getState>['workspaces'];
  useAuthStore.setState({ isGuest: true, workspaces });
}

test('C-69: the saved-filters menu speaks Hebrew and the page lays out right-to-left', () => {
  setComponentWorkspace();
  useUIStore.setState({ language: 'he' });
  const root = { dir: 'ltr', lang: 'en' };
  applyUiLanguage('he', root);
  assert.equal(root.dir, 'rtl', 'Hebrew lays the page out right-to-left');

  render(<ListSavedFiltersMenu listId="invoices" current={{ search: 'x' }} onApply={() => {}} />);
  const trigger = screen.getByRole('button', { name: /^מסננים שמורים/ });
  fireEvent.click(trigger);

  assert.ok(screen.getByRole('dialog', { name: 'מסננים שמורים' }), 'the dialog is named in Hebrew');
  assert.ok(screen.getByText('עדיין אין מסננים שמורים ברשימה זו.'), 'the empty state speaks Hebrew');
  assert.ok(screen.getByLabelText('שם למסננים האלה'), 'the name field is labelled in Hebrew');
  assert.ok(screen.getByPlaceholderText('לדוגמה: שלא שולמו ברבעון הזה'), 'the placeholder speaks Hebrew');
  assert.ok(screen.getByRole('button', { name: /שמור את הנוכחי/ }), 'the save button speaks Hebrew');

  // a refused save answers in Hebrew too — the failure contract is bilingual
  fireEvent.click(screen.getByRole('button', { name: /שמור את הנוכחי/ }));
  assert.match(screen.getByRole('status').textContent || '', /הזינו שם כדי לשמור/, 'the empty-name failure is Hebrew');
});

test('C-69: every queue report screen since 10 Oct stays inside the translation guard', () => {
  const guard = fs.readFileSync('src/tests/reports-translation-guard.test.ts', 'utf8');
  for (const file of [
    'RuleOutcomeViewerReportView', // C-57
    'TaxReturnsByRegistrationView', // C-59
    'IlAllocationNumbersReportView', // C-62
    'TaxCapabilityNotice', // C-55 badge, r.cap.* keys
    'SalesTaxByPlaceReportView', // C-45
  ]) {
    assert.ok(guard.includes(`'${file}'`), `${file} must be scanned by the reports translation guard`);
  }
});

test('C-70: the rule outcome viewer passes C-3/C-4 — named controls, keyboard reach, captioned tables, axe', async () => {
  setComponentWorkspace('accountant');
  markComponentCollectionsLoaded('invoices', 'customers', 'vendors', 'bills', 'inventory');
  seedGuestWorkspace({
    currency: 'ILS',
    taxProfiles: {
      books: {
        name: 'Tel Aviv Practice',
        place: { country: 'IL', city: 'Tel Aviv' },
        registrations: [{ kind: 'vat', number: '514777001', place: { country: 'IL' }, filing: 'quarterly' }],
      },
    },
  });
  useLedgerStore.setState({
    invoices: [{
      id: 'inv-il-c70',
      invoiceNumber: 'INV-IL-C70',
      customerId: 'cust-haifa',
      customerName: 'Haifa Client',
      status: 'sent',
      date: '2026-05-12',
      dueDate: '2026-06-12',
      taxTreatment: 'standard',
      metadata: { taxPlace: { country: 'IL', city: 'Haifa' } },
      currency: 'ILS',
      taxVersion: 2,
      taxAmountCents: 1_620,
      amountCents: 11_620,
      items: [],
    }] as unknown as ReturnType<typeof useLedgerStore.getState>['invoices'],
    bills: [],
    customers: [],
    vendors: [],
    inventory: [],
  });

  const view = render(<RuleOutcomeViewerReportView startDate="2026-05-01" endDate="2026-05-31" />);
  await waitFor(() => assert.ok(screen.getByText(/INV-IL-C70 · Haifa Client/)));

  await assertScreenContract(view, 'rule outcome viewer');
});

test('C-70: the allocation numbers view passes C-3/C-4 — named controls, keyboard reach, captioned tables, axe', async () => {
  setComponentWorkspace('accountant');
  markComponentCollectionsLoaded('customers', 'invoices');
  seedGuestWorkspace({ currency: 'ILS' });
  useLedgerStore.setState({
    customers: [{
      id: 'cust-il-c70',
      name: 'Herzliya Tech Ltd',
      email: 'ap@herzliya.test',
      metadata: { vatNumber: '515222333' },
    }] as unknown as ReturnType<typeof useLedgerStore.getState>['customers'],
    invoices: [{
      id: 'inv-alloc-c70',
      invoiceNumber: 'INV-AL-C70',
      customerId: 'cust-il-c70',
      customerName: 'Herzliya Tech Ltd',
      status: 'sent',
      date: '2026-08-18',
      dueDate: '2026-09-18',
      currency: 'USD',
      exchangeRate: 3.6,
      taxVersion: 2,
      taxAmountCents: 36_000,
      amountCents: 236_000,
      items: [],
    }] as unknown as ReturnType<typeof useLedgerStore.getState>['invoices'],
  });

  const view = render(<IlAllocationNumbersReportView startDate="2026-08-01" endDate="2026-08-31" />);
  await waitFor(() => assert.ok(screen.getByRole('button', { name: 'INV-AL-C70' })));

  await assertScreenContract(view, 'allocation numbers report');
});

test('C-70: the saved-filters dialog passes C-3/C-4 — named controls, keyboard reach, axe', async () => {
  setComponentWorkspace();
  render(<ListSavedFiltersMenu listId="invoices" current={{ search: 'x' }} onApply={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: /^Saved filters/ }));
  const dialog = screen.getByRole('dialog', { name: 'Saved filters' });

  await assertScreenContract({ container: dialog }, 'saved filters dialog', { tables: false });
});
