/**
 * useDialog (E-08…E-20): a dialog is announced with its title, takes focus, keeps Tab inside,
 * closes on Escape (an inner dialog alone) and gives focus back when it closes. Also checks that
 * the money dialogs use it.
 */
import './helpers/dom';
import test, { afterEach, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React, { useLayoutEffect, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useDialog } from '../hooks/useDialog';
import { TransactionGridBody } from '../components/ledger/TransactionGridBody';
import type { TransactionGridModel } from '../components/ledger/TransactionGrid';

function Dialog({ onClose, title, children }: { onClose: () => void; title: string; children?: React.ReactNode }) {
  const { dialogProps, titleId } = useDialog(onClose);
  return (
    <div {...dialogProps}>
      <h2 id={titleId}>{title}</h2>
      <button type="button">Close</button>
      <input aria-label={`${title} name`} />
      <button type="button">Save</button>
      {children}
    </div>
  );
}

function Page({ onClose = () => {} }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Open</button>
      {open && <Dialog title="New thing" onClose={() => { onClose(); setOpen(false); }} />}
    </>
  );
}

describe('useDialog', () => {
  before(() => {
    // jsdom has no layout: report every element as visible
    HTMLElement.prototype.getClientRects = function () { return [{}] as unknown as DOMRectList; };
  });
  afterEach(() => cleanup());

  test('Escape is ready as soon as the dialog is committed, before passive effects', () => {
    let closes = 0;
    function ImmediatelyInteractiveDialog() {
      const { dialogProps } = useDialog(() => { closes += 1; });
      useLayoutEffect(() => {
        dialogProps.ref.current?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      }, [dialogProps.ref]);
      return <div {...dialogProps}>Preview</div>;
    }
    render(<ImmediatelyInteractiveDialog />);
    assert.equal(closes, 1, 'a visible dialog must never miss Escape while waiting for passive effects');
  });

  test('announced as a modal dialog named by its title; focus moves to the first field', () => {
    render(<Page />);
    fireEvent.click(screen.getByText('Open'));
    const dialog = screen.getByRole('dialog', { name: 'New thing' });
    assert.equal(dialog.getAttribute('aria-modal'), 'true');
    assert.equal(document.activeElement, screen.getByLabelText('New thing name'));
  });

  test('Tab and Shift+Tab stay inside the dialog', () => {
    render(<Page />);
    fireEvent.click(screen.getByText('Open'));
    const dialog = screen.getByRole('dialog');
    const save = screen.getByText('Save');
    const close = screen.getByText('Close');
    save.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    // the hook moves focus itself only at the edges
    assert.equal(document.activeElement, close);
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    assert.equal(document.activeElement, save);
  });

  test('a tabindex="-1" backdrop is skipped when wrapping Tab and Shift+Tab', () => {
    function BackdropDialog() {
      const { dialogProps, titleId } = useDialog(() => {});
      return (
        <div {...dialogProps}>
          <button type="button" tabIndex={-1} aria-hidden="true">Backdrop</button>
          <h2 id={titleId}>New thing</h2>
          <button type="button">Close</button>
          <input aria-label="New thing name" />
          <button type="button">Save</button>
        </div>
      );
    }
    render(<BackdropDialog />);
    const dialog = screen.getByRole('dialog', { name: 'New thing' });
    const close = screen.getByText('Close');
    const save = screen.getByText('Save');
    save.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    assert.equal(document.activeElement, close, 'Tab from the last control wraps to the first real control, not the backdrop');
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    assert.equal(document.activeElement, save, 'Shift+Tab from the first real control wraps to the last real control');
  });

  test('Escape closes it and focus goes back to the button that opened it', () => {
    let closed = 0;
    render(<Page onClose={() => { closed++; }} />);
    const opener = screen.getByText('Open');
    opener.focus();
    fireEvent.click(opener);
    act(() => { fireEvent.keyDown(screen.getByLabelText('New thing name'), { key: 'Escape' }); });
    assert.equal(closed, 1);
    assert.equal(screen.queryByRole('dialog'), null);
    assert.equal(document.activeElement, opener);
  });

  test('focus returns after commit even while an animated exit keeps the dialog DOM connected', () => {
    function RetainedDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
      const { dialogProps } = useDialog(onClose, open);
      const close = React.useRef<HTMLButtonElement>(null);
      useLayoutEffect(() => {
        // Model React's selection restoration during the closing commit: the old dialog
        // remains connected for its exit animation, and focus briefly goes back inside it.
        if (!open) close.current?.focus();
      }, [open]);
      return <div {...dialogProps}><button ref={close}>Exit control</button></div>;
    }
    function AnimatedPage() {
      const [open, setOpen] = useState(false);
      const [shown, setShown] = useState(false);
      return <><button onClick={() => { setShown(true); setOpen(true); }}>Open animated dialog</button>
        {shown && <RetainedDialog open={open} onClose={() => setOpen(false)} />}</>;
    }
    render(<AnimatedPage />);
    const opener = screen.getByText('Open animated dialog');
    opener.focus();
    fireEvent.click(opener);
    const exit = screen.getByText('Exit control');
    assert.equal(document.activeElement, exit);
    fireEvent.keyDown(exit, { key: 'Escape' });
    assert.equal(exit.isConnected, true, 'the animation still owns the exiting DOM');
    assert.equal(document.activeElement, opener, 'React selection restoration must not steal opener focus');
  });

  test('switching from one open column filter to the next keeps focus in the new filter', () => {
    function Harness() {
      const [activeFilterColumn, setActiveFilterColumn] = React.useState<string | null>(null);
      const model = {
        naturalColumnOrder: [], columnLayout: { order: [], widths: {} }, columnOrder: [], stats: { inflowCents: 0, outflowCents: 0, count: 0 }, formId: 'use-dialog-grid',
        filterCriteria: {}, onFilterApplied: () => {}, searchTerm: '', setSearchTerm: () => {}, viewMode: 'grid', selectedIds: new Set<string>(), setSelectedIds: () => {},
        sortConfig: null, handleSort: () => {}, transactionsWithBalance: [], totalBalancedSum: 0, selectedMetricsResult: { sum: 0, mean: 0 },
        activeFilterColumn, setActiveFilterColumn, columnSearchTerms: {}, setColumnSearchTerms: () => {}, show: () => true,
        columnFilterValues: { category: [], project: [] }, toggleColumnFilter: () => {}, pivotData: [], isMobileGrid: false, isTabletGrid: false, rowHeight: 48,
        gridCols: '1fr', itemData: {}, itemKey: () => 'empty', navigationFields: [], gridAnnouncement: '', onGridFocusChange: () => {},
        onGridEdit: () => {}, focusedCell: null, editingCell: null,
      } as unknown as TransactionGridModel;
      return <TransactionGridBody model={model} />;
    }
    render(<Harness />);
    const date = screen.getByRole('button', { name: 'Filter by date' });
    date.focus();
    fireEvent.click(date);
    assert.ok(screen.getByRole('dialog', { name: 'Date Selection' }).contains(document.activeElement));
    const description = screen.getByRole('button', { name: 'Filter by description' });
    description.focus();
    fireEvent.click(description);
    const descriptionDialog = screen.getByRole('dialog', { name: 'Text Filters' });
    assert.equal(screen.queryByRole('dialog', { name: 'Date Selection' }), null);
    assert.ok(descriptionDialog.contains(document.activeElement), 'focus moves into the new filter, not back to the closing one');
    fireEvent.keyDown(descriptionDialog, { key: 'Escape' });
    assert.equal(screen.queryByRole('dialog'), null);
    assert.equal(document.activeElement, description, 'Escape returns focus to the filter trigger');
  });

  test('a scrolling panel with buttons is no stop of its own; one with text alone is', () => {
    function Panel({ children }: { children: React.ReactNode }) {
      const { dialogProps, titleId } = useDialog(() => {});
      return <div {...dialogProps}><div role="region" aria-labelledby={titleId} tabIndex={0}><h2 id={titleId}>Restore?</h2>{children}</div></div>;
    }
    const first = render(<Panel><button type="button">Cancel</button><button type="button">Replace</button></Panel>);
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const replace = screen.getByRole('button', { name: 'Replace' });
    assert.equal(document.activeElement, cancel, 'the first button has the focus, not the panel');
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    assert.equal(document.activeElement, replace);
    fireEvent.keyDown(replace, { key: 'Tab' });
    assert.equal(document.activeElement, cancel);
    first.unmount();
    const saving = render(<Panel><button type="button" disabled>Cancel</button></Panel>);
    assert.equal(document.activeElement, screen.getByRole('dialog'), 'while a save has the buttons switched off, the focus stays on the window');
    saving.unmount();
    render(<Panel><p>A long text</p></Panel>);
    assert.equal(document.activeElement, screen.getByRole('region'), 'text alone can still be scrolled with the keyboard');
  });

  test('no form is called a region: it keeps its own role', () => {
    const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => (
      entry.isDirectory() ? files(`${dir}/${entry.name}`) : entry.name.endsWith('.tsx') ? [`${dir}/${entry.name}`] : []));
    const wrong = [...files('src/components'), ...files('src/areas')].filter(file => /<form\b(?:=>|[^>])*role="region"/.test(fs.readFileSync(file, 'utf8')));
    assert.deepEqual(wrong, []);
  });

  test('Escape in a dialog inside another closes only the inner one', () => {
    let outer = 0;
    let inner = 0;
    render(
      <Dialog title="Outer" onClose={() => { outer++; }}>
        <Dialog title="Inner" onClose={() => { inner++; }} />
      </Dialog>,
    );
    fireEvent.keyDown(screen.getByLabelText('Inner name'), { key: 'Escape' });
    assert.equal(inner, 1);
    assert.equal(outer, 0);
  });

  test('Escape still closes it after focus drifted out of the dialog (#146)', () => {
    let closed = 0;
    render(<Page onClose={() => { closed++; }} />);
    const opener = screen.getByText('Open');
    opener.focus();
    fireEvent.click(opener);
    assert.ok(screen.getByRole('dialog'));
    // the control that held focus is gone (a Save button after its save): focus falls to the body
    (document.activeElement as HTMLElement).blur();
    assert.equal(document.activeElement, document.body);
    act(() => { fireEvent.keyDown(document.body, { key: 'Escape' }); });
    assert.equal(closed, 1, 'the modal answers Escape even when the event starts outside it');
    assert.equal(screen.queryByRole('dialog'), null);
    assert.equal(document.activeElement, opener, 'focus still returns to the opener');
  });

  test('Tab after focus drifted to the body returns into the dialog', () => {
    render(<Page />);
    fireEvent.click(screen.getByText('Open'));
    const close = screen.getByText('Close');
    const save = screen.getByText('Save');
    (document.activeElement as HTMLElement).blur();
    assert.equal(document.activeElement, document.body);
    fireEvent.keyDown(document.body, { key: 'Tab' });
    assert.equal(document.activeElement, close, 'Tab from a busy/disabled dialog control lands on the first focusable control');
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: 'Tab', shiftKey: true });
    assert.equal(document.activeElement, save, 'Shift+Tab from the body lands on the last focusable control');
  });

  test('drifted-focus Escape closes nested dialogs one at a time, the topmost first', () => {
    let outer = 0;
    let inner = 0;
    function Nested() {
      const [innerOpen, setInnerOpen] = useState(true);
      return (
        <Dialog title="Outer" onClose={() => { outer++; }}>
          {innerOpen && <Dialog title="Inner" onClose={() => { inner++; setInnerOpen(false); }} />}
        </Dialog>
      );
    }
    render(<Nested />);
    (document.activeElement as HTMLElement).blur();
    act(() => { fireEvent.keyDown(document.body, { key: 'Escape' }); });
    assert.equal(inner, 1, 'the first drifted Escape closes the inner dialog');
    assert.equal(outer, 0, '…and not the one under it in the same key press');
    act(() => { fireEvent.keyDown(document.body, { key: 'Escape' }); });
    assert.equal(outer, 1, 'the next drifted Escape reaches the outer dialog');
  });

  test('the money dialogs use it', () => {
    const files = [
      'src/components/sales/InvoiceModal.tsx', 'src/components/purchases/BillModal.tsx', 'src/components/sales/ReceivePaymentModal.tsx',
      'src/components/common/PartyModal.tsx', 'src/components/transactions/TransactionEditModal.tsx',
      'src/components/ledger/JournalEntryModal.tsx', 'src/components/purchases/PurchaseOrdersView.tsx', 'src/components/finance/CreditNotesView.tsx',
      'src/areas/stock/ui/InventoryItemDialog.tsx', 'src/areas/stock/ui/StockAdjustDialog.tsx', 'src/areas/stock/ui/StockCountDialog.tsx',
      'src/areas/stock/ui/CogsDialog.tsx', 'src/components/sales/WriteOffModal.tsx', 'src/components/common/MergePartyDialog.tsx',
      'src/components/ledger/MergeAccountDialog.tsx', 'src/areas/assets/ui/DisposeAssetDialog.tsx',
    ];
    for (const f of files) assert.match(fs.readFileSync(f, 'utf8'), /useDialog\(/, f);
  });
});
