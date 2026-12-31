/**
 * F-29 Appwalk UI faults: layout reservations, invoice row actions menu, translated status labels,
 * due-today wording, cs-CZ amount column sizing, and warn banner contrast (see theme-contrast-pairs).
 */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { RecordPage } from '../components/common/RecordPage';
import DocumentLineEditor from '../components/common/DocumentLineEditor';
import { buildInvoiceColumns } from '../components/sales/salesColumns';
import { InvoiceRowActions } from '../areas/sales/ui/InvoiceRowActions';
import { screenStrings } from '../locales/areas/screen-strings';
import { registerBrowserWorkspacePrefs } from '../lib/workspacePrefs';
import { addDaysYMD } from '../lib/calendarDate';
import { getLocalDateISO } from '../lib/utils';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { makeChartAccount } from './fixtures';
import type { Invoice } from '../types';

afterEach(() => {
  cleanup();
  registerBrowserWorkspacePrefs(null);
});

const salesAccount = makeChartAccount({ id: 'acc-sales', code: '4000', name: 'Sales', type: 'revenue' });

function makeInvoice(overrides: Partial<Invoice>): Invoice {
  return {
    id: 'inv-1',
    uid: 'u1',
    workspaceId: 'ws-1',
    number: '1001',
    customerId: 'c1',
    customerName: 'Buyer',
    date: '2026-12-01',
    dueDate: '2026-12-31',
    status: 'pending',
    currency: 'USD',
    amountCents: 0,
    ...overrides,
  } as Invoice;
}

function buildColumns(overrides: {
  salesText?: (key: string, fallback: string) => string;
  onSpreadInvoice?: (invoice: Invoice) => void;
} = {}) {
  return buildInvoiceColumns({
    salesText: overrides.salesText ?? ((_k, fb) => fb),
    canEditContacts: true,
    payments: [],
    currentWorkspaceId: 'ws-1',
    homeCurrency: 'USD',
    canDecideApproval: false,
    openRecord: () => {},
    invoiceOpenerId: id => `inv-${id}`,
    updateEntity: async () => {},
    onEditInvoice: () => {},
    onDuplicateInvoice: () => {},
    onOpenPayment: () => {},
    onSpreadInvoice: overrides.onSpreadInvoice ?? (() => {}),
    onReverseWriteOff: () => {},
    onWriteOffInvoice: () => {},
    onEmailInvoice: () => {},
    onPreviewPdf: () => {},
    onDecideApproval: () => {},
    onVoidInvoice: async () => {},
  });
}

function renderCell(column: ReturnType<typeof buildColumns>[number], invoice: Invoice) {
  const cell = column.cell as (ctx: { row: { original: Invoice } }) => React.ReactNode;
  return render(<>{cell({ row: { original: invoice } })}</>);
}

describe('F-29: translated status labels and due-today wording', () => {
  test('partially paid renders its translated label, never the raw underscore code', () => {
    for (const language of ['en', 'es', 'he'] as const) {
      const label = screenStrings.t('sales.status.partially_paid', undefined, language);
      assert.ok(label && !label.includes('_'), `${language} has a translated partially paid label`);
    }
    const translated: Record<string, string> = {
      'status.partially_paid': screenStrings.t('sales.status.partially_paid', undefined, 'en'),
      'status.dueToday': screenStrings.t('sales.status.dueToday', undefined, 'en'),
    };
    const columns = buildColumns({ salesText: (key, fallback) => translated[key] ?? fallback });
    const statusColumn = columns.find(c => 'accessorKey' in c && c.accessorKey === 'status')!;
    const { container } = renderCell(statusColumn, makeInvoice({ status: 'partially_paid' }));
    assert.match(container.textContent || '', /partially paid/i);
    assert.doesNotMatch(container.textContent || '', /PARTIALLY_PAID|partially_paid/);
  });

  test('an invoice due today says Due today and has no 0 T-Days Left', () => {
    const translated: Record<string, string> = { 'status.dueToday': 'Due today' };
    const columns = buildColumns({ salesText: (key, fallback) => translated[key] ?? fallback });
    const dueColumn = columns.find(c => 'accessorKey' in c && c.accessorKey === 'dueDate')!;
    const { container } = renderCell(dueColumn, makeInvoice({ dueDate: getLocalDateISO() }));
    assert.match(container.textContent || '', /Due today/);
    assert.doesNotMatch(container.textContent || '', /T-Days Left/);
  });

  test('an invoice due tomorrow does not say Due today', () => {
    const translated: Record<string, string> = { 'status.dueToday': 'Due today' };
    const columns = buildColumns({ salesText: (key, fallback) => translated[key] ?? fallback });
    const dueColumn = columns.find(c => 'accessorKey' in c && c.accessorKey === 'dueDate')!;
    const { container } = renderCell(dueColumn, makeInvoice({ dueDate: addDaysYMD(getLocalDateISO(), 1) }));
    assert.match(container.textContent || '', /1\s*T-Days Left/);
    assert.doesNotMatch(container.textContent || '', /Due today/);
  });
});

describe('F-29: invoice row actions menu', () => {
  test('keeps primary actions and opens the remaining actions in a fixed menu that closes on Escape', () => {
    let spreadCalls = 0;
    const columns = buildColumns({
      salesText: (key, fallback) => (key === 'action.spread' ? 'Spread' : fallback),
      onSpreadInvoice: () => { spreadCalls += 1; },
    });
    const actionsColumn = columns.find(c => 'id' in c && c.id === 'actions')!;
    renderCell(actionsColumn, makeInvoice({ status: 'partially_paid' }));

    assert.ok(screen.getByRole('button', { name: /Edit invoice/i }), 'edit stays visible in the row');
    assert.ok(screen.getByRole('button', { name: /Receive payment for invoice/i }), 'receive payment stays visible in the row');

    const trigger = screen.getByRole('button', { name: /More actions for invoice 1001/i });
    assert.equal(trigger.getAttribute('aria-expanded'), 'false');
    fireEvent.click(trigger);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    const menu = screen.getByRole('menu', { name: /More actions for invoice 1001/i });
    assert.equal(menu.style.position, 'fixed', 'the menu is portalled and fixed so the table cannot clip it');
    assert.ok(screen.getByRole('menuitem', { name: 'Spread' }));
    assert.ok(screen.getByRole('menuitem', { name: /Void invoice/i }));
    assert.ok(screen.getByRole('menuitem', { name: /Download PDF/i }));

    fireEvent.keyDown(menu, { key: 'Escape' });
    assert.equal(screen.queryByRole('menu'), null, 'Escape closes the menu');

    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Spread' }));
    assert.equal(spreadCalls, 1);
    assert.equal(screen.queryByRole('menu'), null, 'choosing an action closes the menu');
  });

  test('on a phone it opens toward the side with more room, caps its height, and ignores its own scroll', (t) => {
    const savedHeight = window.innerHeight;
    const savedWidth = window.innerWidth;
    t.after(() => {
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: savedHeight });
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: savedWidth });
    });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 420 });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
    const actions = Array.from({ length: 8 }, (_, i) => ({ key: `a${i}`, label: `Action ${i}`, onSelect: () => {} }));
    render(<InvoiceRowActions moreLabel="More actions" actions={actions} />);
    const trigger = screen.getByRole('button', { name: 'More actions' });
    trigger.getBoundingClientRect = () => ({
      x: 250, y: 250, top: 250, left: 250, bottom: 290, right: 290, width: 40, height: 40, toJSON: () => ({}),
    }) as DOMRect;
    fireEvent.click(trigger);
    const menu = screen.getByRole('menu', { name: 'More actions' });
    // above has 238px of room, below only 118px: open upward and stay within 238px.
    assert.equal(menu.style.bottom, `${420 - 250 + 4}px`);
    assert.equal(menu.style.top, '');
    assert.equal(menu.style.maxHeight, '238px');

    fireEvent.scroll(menu);
    assert.ok(screen.getByRole('menu', { name: 'More actions' }), 'scrolling inside the menu keeps it open');
    fireEvent.scroll(document);
    assert.equal(screen.queryByRole('menu'), null, 'scrolling the page closes it');
  });
});

describe('F-29: layout reservations and responsive amount column', () => {
  test('the shell reserves the status bar above the tablet bottom nav and the phone Flo strip', () => {
    const bottomNav = fs.readFileSync('src/components/layout/BottomNav.tsx', 'utf8');
    const rootLayout = fs.readFileSync('src/core/layout/RootLayout.tsx', 'utf8');
    const flo = fs.readFileSync('src/components/intelligence/FloatingAssistant.tsx', 'utf8');
    assert.match(bottomNav, /bottom-0 md:bottom-8/, 'bottom nav sits above the 32px status bar at tablet size');
    assert.match(rootLayout, /pb-\[calc\(128px\+env\(safe-area-inset-bottom\)\)\]/, 'main reserves the Flo launcher strip on phone');
    assert.match(flo, /bottom-20 md:bottom-28 lg:bottom-20/, 'Flo moves up with the reservation at each breakpoint');
  });

  test('the record header lets the title keep its width and wraps the actions when space is short', () => {
    render(<RecordPage backLabel="Back" onBack={() => {}} title="Invoice INV-2026-0356" secondaryActions={<button type="button">Send</button>} />);
    const heading = screen.getByRole('heading', { name: 'Invoice INV-2026-0356' });
    const titleBlock = heading.parentElement?.parentElement;
    const headerRow = titleBlock?.parentElement;
    assert.match(headerRow?.className || '', /lg:flex-wrap/);
    assert.match(titleBlock?.className || '', /lg:shrink-0/);
    assert.match(titleBlock?.className || '', /lg:max-w-full/);
  });

  test('cs-CZ long currency format keeps the invoice amount in an auto-sized, non-wrapping column', () => {
    setComponentWorkspace('owner');
    registerBrowserWorkspacePrefs(() => ({ moneyDisplay: { locale: 'cs-CZ' } }));
    const { container } = render(
      <DocumentLineEditor
        side="invoice"
        lines={[{ id: 'l1', description: 'Consulting', quantity: 1, rateCents: 0, amountCents: 0, accountId: salesAccount.id }]}
        onChange={() => {}}
        createLine={() => ({ id: 'l2', description: '', quantity: 1, rateCents: 0, amountCents: 0, accountId: salesAccount.id })}
        accounts={[salesAccount]}
        currency="USD"
        date="2026-12-31"
      />,
    );
    const descInput = container.querySelector('#inv-item-desc-0') || screen.getAllByRole('textbox')[0];
    const grid = descInput.closest('.grid');
    assert.ok(grid, 'the invoice line is a grid');
    assert.match(grid!.className, /md:grid-cols-\[repeat\(10,minmax\(0,1fr\)\)_auto_auto\]/);
    const amount = container.querySelector('.whitespace-nowrap.font-mono');
    assert.ok(amount, 'amount text does not wrap');
    assert.match(amount!.textContent || '', /0,00\s*US\$/);
  });
});
