/**
 * Step 8 "Add two vendors": read a vendor's details from a supplier bill, email or bank line
 * text, propose them with aliases, payment terms, bank details and the default expense account
 * field, and match repeat vendors by name, email, tax number or bank details. Nothing is made up;
 * a possible existing vendor is named, and the person confirms once.
 */
import { stubFetch } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import VendorModal from '../components/purchases/VendorModal';
import { proposePartyFromText } from '../areas/crm/domain/partyProposal';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { makeChartAccount } from './fixtures';
import type { Vendor } from '../types';

const billText = 'Supplier: Northfield Flour Mill\nEmail: ap@northfield.example\nVAT: 514-123-456\nTerms: Net 30\nAccount name: Northfield Flour Mill\nAccount number: 0012-3456\nRouting code: 021000021\nTrading as: Northfield Mill\nInvoice BIL-2026-0001 total 642.50 due 2026-11-22 tax 8.25%';
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement | HTMLSelectElement;

describe('Vendor proposed from the supplier bill, email or bank line', () => {
  beforeEach(() => {
    stubFetch(404);
    useDataNeedsStore.setState({ asked: [], loaded: { customers: true, vendors: true }, failed: {} });
    useLedgerStore.setState({ customers: [], vendors: [], accounts: [makeChartAccount({ id: 'cogs', code: '5000', name: 'Cost of Goods Sold', type: 'expense', category: 'COGS' })] });
  });
  afterEach(() => cleanup());

  test('name, email, tax number, terms, bank details and aliases come from the text; money and dates are ignored', () => {
    const p = proposePartyFromText(billText, 'vendor');
    assert.equal(p.name, 'Northfield Flour Mill');
    assert.equal(p.email, 'ap@northfield.example');
    assert.equal(p.taxNumber, '514-123-456');
    assert.equal(p.paymentTerms, 'Net 30');
    assert.deepEqual(p.bankDetails, { accountName: 'Northfield Flour Mill', accountNumber: '0012-3456', routingCode: '021000021' });
    assert.deepEqual(p.aliases, ['Northfield Mill']);
    assert.deepEqual(proposePartyFromText('Total 642.50 due 2026-11-22', 'vendor'), { aliases: [] });
  });

  test('the proposal fills empty fields, saves nothing by itself, and Save Vendor saves the details once', () => {
    const saved: Partial<Vendor>[] = [];
    render(<VendorModal isOpen onClose={() => {}} onSave={v => { saved.push(v); }} />);
    fireEvent.change(screen.getByLabelText('Paste the supplier bill, email or bank line text (optional)'), { target: { value: billText } });
    fireEvent.click(screen.getByRole('button', { name: 'Propose details' }));
    assert.equal(field('Vendor Name').value, 'Northfield Flour Mill');
    assert.equal(field('Email Address').value, 'ap@northfield.example');
    assert.equal(field('Tax number (as on their papers)').value, '514-123-456');
    assert.equal(field('Payment terms (as on their papers)').value, 'Net 30');
    assert.equal(field('Bank account name').value, 'Northfield Flour Mill');
    assert.equal(field('Bank account number').value, '0012-3456');
    assert.equal(field('Bank routing code').value, '021000021');
    assert.equal(field('Other names on papers and emails (aliases)').value, 'Northfield Mill');
    assert.ok(screen.getByText(/Nothing is saved yet/));
    assert.equal(saved.length, 0);
    fireEvent.change(field('Default account'), { target: { value: 'cogs' } });
    fireEvent.submit(field('Vendor Name').closest('form')!);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, 'Northfield Flour Mill');
    assert.equal(saved[0].taxNumber, '514-123-456');
    assert.equal(saved[0].paymentTerms, 'Net 30');
    assert.deepEqual(saved[0].bankDetails, { accountName: 'Northfield Flour Mill', accountNumber: '0012-3456', routingCode: '021000021' });
    assert.deepEqual(saved[0].metadata?.aliases, ['Northfield Mill']);
    assert.equal((saved[0].metadata?.documentDefaults as { accountId?: string }).accountId, 'cogs');
  });

  test('a text with no vendor name asks for it and saves nothing', () => {
    const saved: Partial<Vendor>[] = [];
    render(<VendorModal isOpen onClose={() => {}} onSave={v => { saved.push(v); }} />);
    fireEvent.change(screen.getByLabelText('Paste the supplier bill, email or bank line text (optional)'), { target: { value: 'Account number: 0012-3456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Propose details' }));
    assert.equal(field('Vendor Name').value, '');
    assert.ok(screen.getByText(/does not give the vendor name/));
    assert.equal(saved.length, 0);
  });

  test('a repeat vendor is found by email, tax number or bank details, and two possible ones are both named', () => {
    useLedgerStore.setState({ vendors: [
      { id: 'v1', name: 'Northfield Flour Mill', email: 'ap@northfield.example', status: 'active', metadata: {} } as unknown as Vendor,
      { id: 'v2', name: 'Northfield Mill', status: 'active', metadata: {}, bankDetails: { accountNumber: '00123456' } } as unknown as Vendor,
    ] });
    const saved: Partial<Vendor>[] = [];
    render(<VendorModal isOpen onClose={() => {}} onSave={v => { saved.push(v); }} />);
    fireEvent.change(field('Vendor Name'), { target: { value: 'Northfield Milling' } });
    fireEvent.change(field('Email Address'), { target: { value: 'ap@northfield.example' } });
    fireEvent.change(field('Bank account number'), { target: { value: '0012-3456' } });
    fireEvent.submit(field('Vendor Name').closest('form')!);
    assert.equal(saved.length, 0);
    const alert = screen.getByRole('alert');
    assert.match(alert.textContent || '', /Northfield Flour Mill/);
    assert.match(alert.textContent || '', /Northfield Mill/);
    fireEvent.click(screen.getByRole('button', { name: 'This is a different vendor — save it' }));
    assert.equal(saved.length, 1);
  });
});
