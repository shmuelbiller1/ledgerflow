/** C-46: the tax-code suggestion side panel on the invoice and bill forms (code, why, how often, Accept). */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TaxCodeSuggestionPanel } from '../components/transactions/TaxCodeSuggestionPanel';
import { unnamedInteractives, assertKeyboardReachable, assertNoSeriousAxeViolations } from './helpers/accessibility';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import type { Invoice } from '../types';

const ws = 'c46-ws';
const savedInvoice = (id: string, date: string, taxCodeId: string): Pick<Invoice, 'id' | 'workspaceId' | 'date' | 'dueDate' | 'taxCodeId' | 'customerId' | 'items'> => ({
  id, workspaceId: ws, date, dueDate: date, taxCodeId, customerId: 'c1',
  items: [{ id: `line-${id}`, itemId: 'i1', description: 'x', quantity: 1, rateCents: 100, amountCents: 100, accountId: 'acc' }],
});

const seed = (invoices: Invoice[]) => {
  useAuthStore.setState({ currentWorkspaceId: ws });
  useLedgerStore.setState({ invoices, bills: [] });
};

afterEach(cleanup);

test('C-46: the panel shows the suggested code with why and how often, and Accept applies it', () => {
  // Three recent invoices for the same customer and item, all with vat18.
  seed([savedInvoice('a', '2026-11-01', 'vat18'), savedInvoice('b', '2026-11-15', 'vat18'), savedInvoice('c', '2026-12-01', 'vat18')] as Invoice[]);
  const accepted: string[] = [];
  render(<TaxCodeSuggestionPanel contactId="c1" itemId="i1" codes={[{ id: 'vat18', name: 'VAT 18%' }, { id: 'zero', name: 'Zero rate' }]} onAccept={id => accepted.push(id)} />);
  const body = screen.getByTestId('tax-code-suggestion-body');
  // the code, why (the match that won) and how often (share of the matching documents)
  assert.ok(body.textContent?.includes('VAT 18%'), 'the suggested code shows its name');
  assert.ok(body.textContent?.includes('the same customer or vendor and item'), 'the why names the match');
  assert.match(body.textContent ?? '', /\d+% of \d+ matching documents/, 'the how often is share + count');
  fireEvent.click(screen.getByRole('button', { name: 'Accept VAT 18%' }));
  assert.deepEqual(accepted, ['vat18'], 'Accept hands the code back to the form');
});

test('C-46: once the form uses the suggested code the panel stops offering it', () => {
  seed([savedInvoice('a', '2026-11-01', 'vat18'), savedInvoice('b', '2026-11-15', 'vat18'), savedInvoice('c', '2026-12-01', 'vat18')] as Invoice[]);
  render(<TaxCodeSuggestionPanel contactId="c1" itemId="i1" currentTaxCodeId="vat18" codes={[{ id: 'vat18', name: 'VAT 18%' }]} onAccept={() => { throw new Error('must not accept what is already chosen'); }} />);
  const button = screen.getByRole('button', { name: 'Using VAT 18%' });
  assert.equal((button as HTMLButtonElement).disabled, true, 'already using it');
  assert.equal(screen.queryByTestId('tax-code-unusual'), null, 'the usual code is not unusual');
});

test('C-46: a code this form cannot offer is never suggested, even when the history learned it (Codex P2 on #1160)', () => {
  // The item i1 has appeared only on purchase bills with a purchase-only code; the invoice form's
  // codes contain only sales-vat, so purchase-only must never be offered (accepting it would clear
  // the rate and leave the invoice computing null tax).
  useAuthStore.setState({ currentWorkspaceId: ws });
  useLedgerStore.setState({
    invoices: [] as Invoice[],
    bills: [{
      id: 'b1', workspaceId: ws, date: '2026-11-15', dueDate: '2026-12-15', status: 'pending',
      taxCodeId: 'purchase-only', vendorId: 'v1',
      splits: [{ id: 's1', itemId: 'i1', description: 'x', amountCents: 100, accountId: 'exp' }],
    }] as never,
  });
  const view = render(<TaxCodeSuggestionPanel contactId="c1" itemId="i1" codes={[{ id: 'sales-vat', name: 'Sales VAT' }]} onAccept={() => {}} />);
  assert.equal(view.container.textContent, '', 'purchase-only is not on this form, so nothing is offered');
  cleanup();
  // With an allowed code in the same history, that allowed code is the suggestion — the filter is
  // to the form's codes, not a blanket silence.
  useLedgerStore.setState({
    invoices: [savedInvoice('ok', '2026-11-20', 'sales-vat')] as Invoice[],
    bills: [{
      id: 'b1', workspaceId: ws, date: '2026-11-15', dueDate: '2026-12-15', status: 'pending',
      taxCodeId: 'purchase-only', vendorId: 'v1',
      splits: [{ id: 's1', itemId: 'i1', description: 'x', amountCents: 100, accountId: 'exp' }],
    }] as never,
  });
  render(<TaxCodeSuggestionPanel contactId="c1" itemId="i1" codes={[{ id: 'sales-vat', name: 'Sales VAT' }]} onAccept={() => {}} />);
  assert.ok(screen.getByTestId('tax-code-suggestion-body').textContent?.includes('Sales VAT'), 'only the form’s own code is offered');
});

test('C-51: the panel reads in Hebrew — every label, sentence and button comes from the EN/HE dictionary', () => {
  seed([savedInvoice('a', '2026-11-01', 'vat18'), savedInvoice('b', '2026-11-15', 'vat18'), savedInvoice('c', '2026-12-01', 'vat18')] as Invoice[]);
  useUIStore.setState({ language: 'he' });
  try {
    render(<TaxCodeSuggestionPanel contactId="c1" itemId="i1" codes={[{ id: 'vat18', name: 'VAT 18%' }, { id: 'zero', name: 'Zero rate' }]} onAccept={() => {}} />);
    assert.ok(screen.getByLabelText('הצעת קוד מס'), 'the panel is named in Hebrew');
    const body = screen.getByTestId('tax-code-suggestion-body');
    assert.ok(body.textContent?.includes('נלמד ממסמכים'), 'the sentence is Hebrew');
    assert.ok(body.textContent?.includes('אותו לקוח או ספק ופריט'), 'the why names the match in Hebrew');
    assert.match(body.textContent ?? '', /100% מתוך 3 מסמכים תואמים/, 'the share and count read in Hebrew');
    assert.ok(screen.getByRole('button', { name: 'אישור VAT 18%' }), 'Accept reads in Hebrew');
    assert.equal(screen.queryByTestId('tax-code-unusual'), null, 'the usual code stays unflagged in Hebrew too');
  } finally {
    useUIStore.setState({ language: 'en' });
    cleanup();
  }
});

test('C-46: a chosen code that differs from the usual one is flagged, and no history renders nothing', () => {
  seed([savedInvoice('a', '2026-11-01', 'vat18'), savedInvoice('b', '2026-11-15', 'vat18'), savedInvoice('c', '2026-12-01', 'vat18')] as Invoice[]);
  const view = render(<TaxCodeSuggestionPanel contactId="c1" itemId="i1" currentTaxCodeId="zero" codes={[{ id: 'vat18', name: 'VAT 18%' }, { id: 'zero', name: 'Zero rate' }]} onAccept={() => {}} />);
  assert.ok(screen.getByTestId('tax-code-unusual').textContent?.length, 'the unusual warning shows');
  cleanup();
  seed([] as Invoice[]);
  const empty = render(<TaxCodeSuggestionPanel contactId="c1" itemId="i1" codes={[{ id: 'vat18', name: 'VAT 18%' }]} onAccept={() => {}} />);
  assert.equal(empty.container.textContent, '', 'without history there is no panel to show');
  cleanup();
  const noContact = render(<TaxCodeSuggestionPanel codes={[{ id: 'vat18', name: 'VAT 18%' }]} onAccept={() => {}} />);
  assert.equal(noContact.container.textContent, '', 'without a contact or item there is nothing to suggest');
  void view;
});

test('C-52: the suggestion panel passes the C-3/C-4 checks — named aside, focusable Accept, announced warning, axe', async () => {
  seed([savedInvoice('a', '2026-11-01', 'vat18'), savedInvoice('b', '2026-11-15', 'vat18'), savedInvoice('c', '2026-12-01', 'vat18')] as Invoice[]);
  const view = render(<TaxCodeSuggestionPanel contactId="c1" itemId="i1" currentTaxCodeId="zero" codes={[{ id: 'vat18', name: 'VAT 18%' }, { id: 'zero', name: 'Zero rate' }]} onAccept={() => {}} />);
  // C-3: the aside and its button are named; the warning is a live status region.
  assert.deepEqual(unnamedInteractives(view.container), []);
  assert.equal(screen.getByLabelText('Tax code suggestion').tagName, 'ASIDE');
  const warning = screen.getByRole('status');
  assert.ok(warning.textContent?.length, 'the unusual-code warning is announced as a status');
  // C-4: Accept takes keyboard focus — it is a native button, Tab/Enter/Space work unchanged.
  assertKeyboardReachable(view.container);
  const accept = screen.getByRole('button', { name: 'Accept VAT 18%' });
  accept.focus();
  assert.equal(document.activeElement, accept, 'Accept is where the keyboard lands');
  await assertNoSeriousAxeViolations(view.container, 'tax code suggestion panel');
});

test('C-52: the reach contract rejects a control the real Tab order skips (tabindex="-1")', () => {
  // Codex P1 on #1201: .focus() succeeds on a tabindex="-1" button, so a focus-only check would
  // report keyboard reach for a control no Tab press can ever land on. The contract must fail it.
  seed([savedInvoice('a', '2026-11-01', 'vat18'), savedInvoice('b', '2026-11-15', 'vat18'), savedInvoice('c', '2026-12-01', 'vat18')] as Invoice[]);
  const view = render(<TaxCodeSuggestionPanel contactId="c1" itemId="i1" codes={[{ id: 'vat18', name: 'VAT 18%' }]} onAccept={() => {}} />);
  const trap = document.createElement('button');
  trap.tabIndex = -1;
  trap.textContent = 'programmatic focus only';
  view.container.appendChild(trap);
  assert.throws(
    () => assertKeyboardReachable(view.container),
    /tabindex=-1/,
    'a control outside the Tab order must fail the reach contract, not pass it',
  );
});
