/**
 * #1319 Trust (line 92): the tax rule engine's evidence trail is on screen. Each tax line says which rules applied
 * and why (each condition, in words), which did not and why (facts to verify, the rule that replaced or switched it
 * off, the conflict or loop left for a person), and the official source. An invoice or a bill links straight to it.
 *
 * The rules in the lib tests are this file's own, so each outcome is known; the screen tests use the real packs
 * (Texas sales tax, the German reverse charge on B2B services) so the trail is the one a customer would see.
 */
import './helpers/dom';
import test, { afterEach, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import RuleOutcomeViewerReportView, { RuleWhy } from '../components/reporting/RuleOutcomeViewerReportView';
import TaxRuleTrailLink from '../components/common/TaxRuleTrailLink';
import Reports from '../components/reporting/Reports';
import { evaluateWorkspaceRuleOutcomes, type OutcomeRuleItem } from '../lib/rules/outcomeViewer';
import { readRuleTrailFocus, ruleTrailFocusId } from '../lib/rules/ruleTrailFocus';
import { copyReportLink, reportShareUrl } from '../lib/reportViews';
import type { TaxEffect } from '../lib/rules/packs';
import type { Rule } from '../lib/rules/rules';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';

afterEach(() => {
  cleanup();
  mock.restoreAll();
  window.history.replaceState(null, '', '/');
  useUIStore.setState({ language: 'en' } as never);
});

const rate = (name: string, r: number): TaxEffect => ({ kind: 'rate', level: 'state', name, rate: r }) as TaxEffect;
const source = { authority: 'Test authority', url: 'https://example.gov/rule' };
const RULES: Array<Rule<TaxEffect>> = [
  { id: 'std', name: 'Standard rate', scope: 'line', when: [{ attribute: 'country', op: 'in', values: ['US'] }, { attribute: 'state', op: 'in', values: ['NY'] }], combine: 'accumulate', effect: rate('NY State', 0.04), validFrom: '2020-01-01', source, status: 'calculation' },
  { id: 'clothing', name: 'Clothing exemption', scope: 'line', when: [{ attribute: 'productCategory', op: 'in', values: ['clothing'] }], combine: 'override', targets: ['std'], effect: rate('Clothing', 0), validFrom: '2020-01-01', source, status: 'calculation' },
  { id: 'osek-off', name: 'Exempt dealer', scope: 'line', when: [{ attribute: 'productCategory', op: 'in', values: ['exempt-goods'] }], combine: 'exclude', targets: ['std'], effect: rate('Exempt', 0), validFrom: '2020-01-01', source, status: 'calculation' },
  { id: 'rc', name: 'Reverse charge', scope: 'document', when: [{ attribute: 'buyerVatStatus', op: 'in', values: ['valid'] }], requiresVerified: ['buyerVatStatus'], combine: 'accumulate', effect: rate('RC', 0), validFrom: '2020-01-01', source, status: 'calculation' },
  { id: 'loop-a', name: 'Loop A', scope: 'line', when: [{ attribute: 'supplyKind', op: 'in', values: ['goods'] }], combine: 'override', targets: ['loop-b'], effect: rate('A', 0.01), validFrom: '2020-01-01', source, status: 'calculation' },
  { id: 'loop-b', name: 'Loop B', scope: 'line', when: [{ attribute: 'supplyKind', op: 'in', values: ['goods'] }], combine: 'override', targets: ['loop-a'], effect: rate('B', 0.02), validFrom: '2020-01-01', source, status: 'calculation' },
];

function evaluate(items: Array<Record<string, unknown>>) {
  return evaluateWorkspaceRuleOutcomes({
    startDate: '2026-05-01', endDate: '2026-05-31', dimensionOrder: ['world'],
    profiles: { books: { name: 'Books', place: { country: 'US', state: 'NY' } } } as never,
    customers: [{ id: 'c-eu', taxId: 'DE123456789', country: 'DE' }],
    invoices: [{ id: 'inv-1', status: 'sent', invoiceNumber: 'INV-1', customerId: 'c-eu', date: '2026-05-10', metadata: { taxPlace: { country: 'US', state: 'NY' } }, items }],
    rules: RULES,
  }).find(e => e.id === 'invoice:inv-1')!;
}

describe('the trail is structured, not a joined code string', () => {
  test('each outcome carries what explains it, and each line has its own trail', () => {
    const entry = evaluate([
      { description: 'Shirt', taxCategory: 'clothing' },
      { description: 'Desk' },
      { description: '', taxCategory: 'exempt-goods' },
      { description: 'Widget', supplyKind: 'goods' },
    ]);
    const item = (bucket: string, id: string) => entry.items.find(i => i.bucket === bucket && i.rule.id === id)!;
    assert.deepEqual(item('applied', 'std').because, RULES[0].when, 'an applied rule lists the conditions that held');
    assert.equal(item('applied', 'std').reason, 'country in US; state in TX'.replace('TX', 'NY'), 'the flat reason stays for the CSV');
    assert.deepEqual(item('blocked', 'rc').missing, ['buyerVatStatus']);
    // two lines displace the same rule for different reasons: the document keeps both, never only the first
    assert.deepEqual(item('displaced', 'std').replacedBy, ['clothing', 'osek-off']);
    assert.deepEqual(item('undecided', 'loop-a').cycle, ['loop-b']);
    assert.equal(item('undecided', 'loop-a').conflicting, undefined);

    // the document joins its lines; each line keeps its own answer
    assert.deepEqual(entry.lines!.map(l => [l.index, l.label, l.items.map(i => `${i.bucket}:${i.rule.id}`).sort((a, b) => (a < b ? -1 : 1))]), [
      [0, 'Shirt', ['applied:clothing', 'displaced:std']],
      [1, 'Desk', ['applied:std']],
      [2, '', ['applied:osek-off', 'displaced:std']],
      [3, 'Widget', ['applied:std', 'undecided:loop-a', 'undecided:loop-b']],
    ]);
    assert.deepEqual(entry.lines![0].items.find(i => i.rule.id === 'std')!.replacedBy, ['clothing']);
    assert.deepEqual(entry.lines![2].items.find(i => i.rule.id === 'std')!.replacedBy, ['osek-off']);
    // the document-level rule is on the document, not on any line
    assert.ok(entry.lines!.every(l => !l.items.some(i => i.rule.id === 'rc')));
  });

  test('a document without lines has no line trail, and an entity profile has none', () => {
    const entry = evaluateWorkspaceRuleOutcomes({
      startDate: '2026-05-01', endDate: '2026-05-31', dimensionOrder: ['world'],
      profiles: { books: { name: 'Books', place: { country: 'US', state: 'NY' } } } as never,
      invoices: [{ id: 'inv-2', status: 'sent', date: '2026-05-10', items: [] }],
      rules: RULES,
    });
    assert.equal(entry.find(e => e.id === 'invoice:inv-2')!.lines, undefined);
    assert.equal(entry.find(e => e.kind === 'entity')!.lines, undefined);
  });
});

describe('the reason, in words', () => {
  const entry = () => evaluate([{ description: 'Shirt', taxCategory: 'clothing' }, { description: '', taxCategory: 'exempt-goods' }, { description: 'Widget', supplyKind: 'goods' }]);
  const why = (item: OutcomeRuleItem, items: OutcomeRuleItem[]) => render(<RuleWhy item={item} items={items} />).container.textContent;

  test('applied, blocked, replaced, switched off, in a loop: each says what happened, by name', () => {
    const { items, lines } = entry();
    assert.equal(why(items.find(i => i.bucket === 'applied' && i.rule.id === 'std')!, items), 'Applied because:Country is USState or region is NY');
    cleanup();
    assert.equal(why(items.find(i => i.bucket === 'blocked')!, items), 'Its conditions hold, but these must be verified, not only declared, before it applies: Buyer VAT number.');
    cleanup();
    assert.equal(why(lines![0].items.find(i => i.bucket === 'displaced')!, items), 'Replaced by Clothing exemption.');
    cleanup();
    // an exclusion switches a rule off; it does not replace it
    assert.equal(why(lines![1].items.find(i => i.bucket === 'displaced')!, items), 'Switched off by Exempt dealer.');
    cleanup();
    // the document's own row joins both lines: one override, one exclusion, each named as what it did
    assert.equal(why(items.find(i => i.bucket === 'displaced')!, items), 'Replaced by Clothing exemption. Switched off by Exempt dealer.');
    cleanup();
    assert.equal(why(items.find(i => i.rule.id === 'loop-a')!, items), 'It overrides and is overridden in a loop with Loop B, so a person must decide.');
  });

  test('conflicting facts, a rule with no conditions, and other operators', () => {
    const base = entry().items[0];
    assert.equal(why({ ...base, bucket: 'undecided', conflicting: ['state', 'accountingMethod'] }, []), 'The facts disagree on State or region, Accounting method, so nothing is decided until a person resolves it.');
    cleanup();
    assert.equal(why({ ...base, bucket: 'applied', because: [] }, []), 'Applies on every entry in its dates (no conditions).');
    cleanup();
    assert.equal(why({ ...base, bucket: 'applied', because: [
      { attribute: 'productCategory', op: 'notIn', values: ['groceries', 'medicine'] },
      { attribute: 'registration', op: 'exists' },
      { attribute: 'exemptStatus', op: 'missing' },
    ] }, []), 'Applied because:Product tax category is not groceries or medicineTax registration is statedExempt status is not stated');
    cleanup();
    // a replacing rule that is not among the outcomes is named by its id, never left blank
    assert.equal(why({ ...base, bucket: 'displaced', replacedBy: ['gone-rule'] }, []), 'Replaced by gone-rule.');
    cleanup();
    // two overrides on two lines: both named
    assert.equal(why({ ...base, bucket: 'displaced', replacedBy: ['a-rule', 'b-rule'] }, []), 'Replaced by a-rule, b-rule.');
  });

  test('in Hebrew', () => {
    useUIStore.setState({ language: 'he' } as never);
    const { items } = entry();
    assert.equal(why(items.find(i => i.bucket === 'applied' && i.rule.id === 'std')!, items), 'חל כי:מדינה הוא USמדינה או מחוז הוא NY');
  });
});

describe('the rule outcome viewer shows the trail for a document, line by line', () => {
  function seedTexas() {
    setComponentWorkspace('accountant');
    markComponentCollectionsLoaded('invoices', 'bills', 'customers', 'vendors', 'inventory');
    const ws = useAuthStore.getState().getCurrentWorkspace()!;
    useAuthStore.setState({ isGuest: true, workspaces: [{ ...ws, currency: 'USD', taxProfiles: { books: { name: 'Austin Co', place: { country: 'US', state: 'TX' } } } } as never] });
    useLedgerStore.setState({
      invoices: [
        { id: 'inv-tx', invoiceNumber: 'INV-TX', customerName: 'Dallas Buyer', status: 'sent', date: '2026-05-10', metadata: { taxPlace: { country: 'US', state: 'TX' } }, items: [{ id: 'l1', description: 'Consulting' }, { id: 'l2', description: '' }] },
        { id: 'inv-other', invoiceNumber: 'INV-OTHER', customerName: 'Other Buyer', status: 'sent', date: '2026-05-10', metadata: { taxPlace: { country: 'US', state: 'TX' } }, items: [] },
      ] as never,
      bills: [], customers: [], vendors: [], inventory: [],
    });
  }

  test('a link opens the viewer on its document, with each line, each condition and the official source', async () => {
    seedTexas();
    window.history.replaceState(null, '', `/?report=rule-outcomes&start=2026-05-10&end=2026-05-10&focus=${ruleTrailFocusId('invoice', 'inv-tx')}#reports`);
    render(<RuleOutcomeViewerReportView startDate="2026-05-10" endDate="2026-05-10" />);
    // INV-OTHER is listed first by nothing but chance; the linked one is the one open
    const heading = await screen.findByRole('heading', { level: 3 });
    assert.match(heading.textContent || '', /^INV-TX · Dallas Buyer/);
    assert.ok(screen.getByText(/the rules suggest a rate, they do not set it/));
    const byLine = screen.getByRole('table', { name: /By line/ });
    const lineRows = within(byLine).getAllByRole('row').slice(1).map(r => r.textContent);
    assert.deepEqual(lineRows, [
      'Line 1: ConsultingTexas state sales tax 6.25% · Texas state sales tax (6.25%)Texas Department of RevenueNoneNone',
      'Line 2Texas state sales tax 6.25% · Texas state sales tax (6.25%)Texas Department of RevenueNoneNone',
    ]);
    const rules = screen.getByRole('table', { name: /Matched, displaced, blocked, and undecided rules/ });
    assert.match(within(rules).getByText('Applied because:').parentElement!.textContent || '', /Country is US.*State or region is TX/);
    assert.match(within(rules).getByRole('link', { name: /Comptroller|Texas/i }).getAttribute('href') || '', /^https:\/\//);
    // choosing another entry rewrites the link in the address bar, so a copy reopens what is on screen
    fireEvent.click(screen.getByRole('button', { name: 'INV-OTHER · Other Buyer' }));
    assert.equal(readRuleTrailFocus(window.location.search), 'invoice:inv-other');
  });

  test('a linked document that is not here is said so, and no other document is shown in its place', async () => {
    seedTexas();
    window.history.replaceState(null, '', '/?report=rule-outcomes&focus=invoice:not-loaded#reports');
    render(<RuleOutcomeViewerReportView startDate="2026-05-10" endDate="2026-05-10" />);
    await screen.findByText('The document from the link is not among the entries for these dates, or it is not loaded.');
    assert.equal(screen.queryByRole('heading', { level: 3 }), null);
  });

  test('two lines switched off by different exemptions: each line says which one, with its source; the document names both', async () => {
    setComponentWorkspace('accountant');
    markComponentCollectionsLoaded('invoices', 'bills', 'customers', 'vendors', 'inventory');
    const ws = useAuthStore.getState().getCurrentWorkspace()!;
    useAuthStore.setState({ isGuest: true, workspaces: [{ ...ws, currency: 'USD', taxProfiles: { books: { name: 'Austin Co', place: { country: 'US', state: 'TX' } } } } as never] });
    useLedgerStore.setState({
      invoices: [{ id: 'inv-rx', invoiceNumber: 'INV-RX', customerName: 'Dallas Buyer', status: 'sent', date: '2026-05-10', metadata: { taxPlace: { country: 'US', state: 'TX' } },
        items: [{ id: 'l1', itemId: 'i-bread', description: 'Bread' }, { id: 'l2', itemId: 'i-rx', description: 'Prescription' }] }] as never,
      inventory: [{ id: 'i-bread', name: 'Bread', taxCategory: 'groceries' }, { id: 'i-rx', name: 'Prescription', taxCategory: 'prescription-medicine' }] as never,
      bills: [], customers: [], vendors: [],
    });
    window.history.replaceState(null, '', '/?report=rule-outcomes&focus=invoice:inv-rx#reports');
    render(<RuleOutcomeViewerReportView startDate="2026-05-01" endDate="2026-05-31" />);
    const byLine = await screen.findByRole('table', { name: /By line/ });
    const headers = within(byLine).getAllByRole('columnheader').map(h => h.textContent);
    assert.deepEqual(headers, ['Line', 'Applied', 'Replaced or switched off', 'Blocked or undecided']);
    const [bread, rx] = within(byLine).getAllByRole('row').slice(1).map(r => within(r).getAllByRole('cell')[1]); // the line name is the row's header
    assert.match(bread.textContent || '', /^Texas state sales tax 6\.25%.*Switched off by TX groceries: exempt\.Texas Department of Revenue$/);
    assert.match(rx.textContent || '', /^Texas state sales tax 6\.25%.*Switched off by TX prescription-medicine: exempt\.Texas Department of Revenue$/);
    assert.match(within(bread).getByRole('link').getAttribute('href') || '', /^https:\/\//);
    assert.equal(within(bread).getByRole('link').getAttribute('rel'), 'noopener noreferrer');
    // the document's rules table names both exemptions on the one displaced row (as the CSV does)
    const rules = screen.getByRole('table', { name: /Matched, displaced, blocked, and undecided rules/ });
    assert.ok(within(rules).getByText('Switched off by TX groceries: exempt, TX prescription-medicine: exempt.'));
  });

  test('a blocked rule names the fact to verify (the German reverse charge on B2B services)', async () => {
    setComponentWorkspace('accountant');
    markComponentCollectionsLoaded('invoices', 'bills', 'customers', 'vendors', 'inventory');
    const ws = useAuthStore.getState().getCurrentWorkspace()!;
    useAuthStore.setState({ isGuest: true, workspaces: [{ ...ws, currency: 'EUR', taxProfiles: { books: { name: 'Berlin GmbH', place: { country: 'DE' }, registrations: [{ kind: 'vat', number: 'DE1', place: { country: 'DE' }, filing: 'monthly' }] } } } as never] });
    useLedgerStore.setState({
      invoices: [{ id: 'inv-eu', invoiceNumber: 'INV-EU', customerId: 'c-fr', customerName: 'Paris SARL', status: 'sent', date: '2026-05-10', metadata: { supplyKind: 'services' }, items: [{ id: 'l1', description: 'Design work', supplyKind: 'services' }] }] as never,
      customers: [{ id: 'c-fr', name: 'Paris SARL', taxId: 'FR12345678901', country: 'FR' }] as never,
      bills: [], vendors: [], inventory: [],
    });
    window.history.replaceState(null, '', '/?report=rule-outcomes&focus=invoice:inv-eu#reports');
    render(<RuleOutcomeViewerReportView startDate="2026-05-01" endDate="2026-05-31" />);
    const blocked = 'Its conditions hold, but these must be verified, not only declared, before it applies: Buyer VAT number.';
    await screen.findAllByText(blocked);
    const byLine = screen.getByRole('table', { name: /By line/ });
    // on its line and in the document's rules table
    assert.ok(within(byLine).getByText(blocked));
    assert.ok(within(screen.getByRole('table', { name: /Matched, displaced, blocked, and undecided rules/ })).getByText(blocked));
    assert.match(within(byLine).getAllByRole('row')[1].textContent || '', /^Line 1: Design work.*Germany standard VAT 19%.*Germany: B2B services/);
  });
});

describe('an invoice or a bill links to its trail', () => {
  test('the link opens the viewer on the document and its date', () => {
    setComponentWorkspace('owner');
    render(<TaxRuleTrailLink kind="bill" id="bill-7" date="2026-03-14T10:00:00Z" />);
    const link = screen.getByRole('link', { name: 'Why this tax? See the rules found for this document' });
    const href = new URL(link.getAttribute('href')!, 'https://app.test/');
    assert.equal(href.searchParams.get('report'), 'rule-outcomes');
    assert.equal(href.searchParams.get('start'), '2026-03-14');
    assert.equal(href.searchParams.get('end'), '2026-03-14');
    assert.equal(href.searchParams.get('focus'), 'bill:bill-7');
    assert.equal(href.hash, '#reports');
    let linked = 0;
    const onLink = () => { linked += 1; };
    window.addEventListener('ledgerflow:report-link', onLink);
    fireEvent.click(link);
    window.removeEventListener('ledgerflow:report-link', onLink);
    assert.equal(linked, 1);
    assert.equal(useUIStore.getState().activeTab, 'reports');
    assert.equal(useUIStore.getState().activeReportTab, 'rule-outcomes');
    assert.equal(readRuleTrailFocus(window.location.search), 'bill:bill-7');
    assert.ok(screen.getByText(/the rules suggest it, they do not set it/));
  });

  test('in Hebrew', () => {
    setComponentWorkspace('owner');
    useUIStore.setState({ language: 'he' } as never);
    render(<TaxRuleTrailLink kind="invoice" id="inv-1" date="2026-03-14" />);
    assert.ok(screen.getByRole('link', { name: 'למה המס הזה? החוקים שנמצאו למסמך זה' }));
  });

  test('no date or no id: no link (it could not open on the document)', () => {
    setComponentWorkspace('owner');
    const { container } = render(<><TaxRuleTrailLink kind="invoice" id="inv-1" date="" /><TaxRuleTrailLink kind="invoice" id="" date="2026-03-14" /></>);
    assert.equal(container.textContent, '');
  });

  test('Copy link keeps the document on the rule outcome viewer, and only there', async () => {
    const state = { report: 'rule-outcomes', year: 2026, timeframe: 'month', quarter: 0, month: 4, compare: 'none', startDate: '2026-05-10', endDate: '2026-05-10' } as const;
    const copies: string[] = [];
    const href = 'https://books.example/?report=rule-outcomes&focus=invoice:inv-tx&mode=detail#reports';
    const copied = await copyReportLink(state, href, text => { copies.push(text); });
    assert.equal(copied.ok, true);
    const url = new URL(copies[0]);
    assert.equal(url.searchParams.get('focus'), 'invoice:inv-tx');
    assert.equal(url.searchParams.get('report'), 'rule-outcomes');
    assert.equal(url.searchParams.get('mode'), 'detail');
    // another report's link does not carry it; a malformed focus is not carried either
    assert.equal(new URL(reportShareUrl({ ...state, report: 'pnl' }, href)).searchParams.get('focus'), null);
    assert.equal(new URL(reportShareUrl(state, 'https://books.example/?focus=customer:c1#reports')).searchParams.get('focus'), null);
    assert.equal(new URL(reportShareUrl(state, 'https://books.example/#reports')).searchParams.get('focus'), null);
  });

  test('end to end: the link opens Reports on the document; moving to another report drops it from the address', async () => {
    setComponentWorkspace('owner');
    markComponentCollectionsLoaded('transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors', 'inventory');
    useLedgerStore.setState({ accounts: [], transactions: [], invoices: [], bills: [], customers: [], vendors: [], inventory: [], truncatedCollections: {} } as never);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ banks: [], years: [2026], rows: [] }), { status: 200 })) as typeof fetch;
    try {
      render(<><TaxRuleTrailLink kind="invoice" id="inv-9" date="2026-05-10" /><Reports /></>);
      await act(async () => { fireEvent.click(screen.getByRole('link', { name: /Why this tax\?/ })); });
      assert.equal(useUIStore.getState().activeReportTab, 'rule-outcomes');
      await waitFor(() => assert.equal(readRuleTrailFocus(window.location.search), 'invoice:inv-9'));
      await act(async () => { useUIStore.getState().goToPage({ tab: 'reports', sub: 'pnl' }); });
      await waitFor(() => assert.match(window.location.search, /report=pnl/));
      assert.equal(new URLSearchParams(window.location.search).get('focus'), null);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('opening a viewer link in a fresh tab (or reloading it) keeps the document; a stale focus on another report is dropped', async () => {
    setComponentWorkspace('accountant');
    markComponentCollectionsLoaded('transactions', 'accounts', 'invoices', 'bills', 'customers', 'vendors', 'inventory');
    const ws = useAuthStore.getState().getCurrentWorkspace()!;
    useAuthStore.setState({ isGuest: true, workspaces: [{ ...ws, currency: 'USD', taxProfiles: { books: { name: 'Austin Co', place: { country: 'US', state: 'TX' } } } } as never] });
    useLedgerStore.setState({
      accounts: [], transactions: [], bills: [], customers: [], vendors: [], inventory: [], truncatedCollections: {},
      invoices: [
        { id: 'inv-first', invoiceNumber: 'INV-FIRST', customerName: 'First Buyer', status: 'sent', date: '2026-05-10', metadata: { taxPlace: { country: 'US', state: 'TX' } }, items: [] },
        { id: 'inv-9', invoiceNumber: 'INV-9', customerName: 'Linked Buyer', status: 'sent', date: '2026-05-10', metadata: { taxPlace: { country: 'US', state: 'TX' } }, items: [{ id: 'l1', description: 'Consulting' }] },
      ],
    } as never);
    // a fresh tab: the store still has its default report, as on a reload
    useUIStore.setState({ activeReportTab: 'pnl' } as never);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ banks: [], years: [2026], rows: [] }), { status: 200 })) as typeof fetch;
    try {
      window.history.replaceState(null, '', '/?report=rule-outcomes&start=2026-05-10&end=2026-05-10&focus=invoice:inv-9#reports');
      render(<Reports />);
      await waitFor(() => assert.equal(useUIStore.getState().activeReportTab, 'rule-outcomes'));
      const heading = await screen.findByRole('heading', { level: 3, name: /INV-9 · Linked Buyer/ }, { timeout: 5000 });
      assert.ok(heading);
      assert.equal(readRuleTrailFocus(window.location.search), 'invoice:inv-9');
      cleanup();
      // a focus left on another report's link is cleaned from the address
      useUIStore.setState({ activeReportTab: 'pnl' } as never);
      window.history.replaceState(null, '', '/?report=pnl&focus=invoice:inv-9#reports');
      render(<Reports />);
      await waitFor(() => assert.equal(new URLSearchParams(window.location.search).get('focus'), null));
      assert.match(window.location.search, /report=pnl/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test('only a well-formed focus is read from the address bar', () => {
    assert.equal(readRuleTrailFocus('?focus=invoice:abc-1'), 'invoice:abc-1');
    assert.equal(readRuleTrailFocus('?focus=entity:world:hq'), 'entity:world:hq');
    assert.equal(readRuleTrailFocus('?focus=customer:abc'), '');
    assert.equal(readRuleTrailFocus('?focus=invoice:a b'), '');
    assert.equal(readRuleTrailFocus('?report=pnl'), '');
  });
});
