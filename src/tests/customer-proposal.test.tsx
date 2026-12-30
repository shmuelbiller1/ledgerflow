/**
 * Step 7 "Add two customers": read a customer's name, email, phone and aliases from the text of
 * an invoice, order or email, propose them in the form, and save once. Nothing is guessed when the
 * text does not give it, and a customer that may already be in the books is named before a second
 * one is made.
 */
import { stubFetch } from './helpers/dom';
import test, { afterEach, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import CustomerModal from '../components/sales/CustomerModal';
import { proposePartyFromText } from '../areas/crm/domain/partyProposal';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import type { Customer } from '../types';

const text = 'Bill to: Alder Street Offices\nEmail: billing@alder.example\nAlso known as: Alder Offices, Alder St\nPhone: 555-0100';
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

describe('Customer proposed from the source text', () => {
  beforeEach(() => {
    stubFetch(404);
    useLedgerStore.setState({ customers: [], vendors: [] });
    useDataNeedsStore.setState({ asked: [], loaded: { customers: true, vendors: true }, failed: {} });
  });
  afterEach(() => cleanup());

  test('name, email, phone and aliases come from the text; nothing is made up', () => {
    const p = proposePartyFromText(text, 'customer');
    assert.equal(p.name, 'Alder Street Offices');
    assert.equal(p.email, 'billing@alder.example');
    assert.equal(p.phone, '555-0100');
    assert.deepEqual(p.aliases, ['Alder Offices', 'Alder St']);
    assert.deepEqual(proposePartyFromText('Total due 1250.00 on 2026-11-22, tax 8.25%', 'customer'), { aliases: [] });
  });

  test('the proposal fills empty fields only, nothing is saved by itself, and Save Customer saves once', () => {
    const saved: Partial<Customer>[] = [];
    render(<CustomerModal isOpen onClose={() => {}} onSave={c => { saved.push(c); }} />);
    fireEvent.change(screen.getByLabelText('Paste the invoice, order or email text (optional)'), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Propose details' }));
    assert.equal(field('Customer Name').value, 'Alder Street Offices');
    assert.equal(field('Email Address').value, 'billing@alder.example');
    assert.equal(field('Phone Number').value, '555-0100');
    assert.equal(field('Other names on papers and emails (aliases)').value, 'Alder Offices, Alder St');
    assert.ok(screen.getByText(/Nothing is saved yet/));
    assert.equal(saved.length, 0);
    fireEvent.submit(field('Customer Name').closest('form')!);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, 'Alder Street Offices');
    assert.deepEqual(saved[0].metadata?.aliases, ['Alder Offices', 'Alder St']);
  });

  test('a text with no customer name asks for it and saves nothing', () => {
    const saved: Partial<Customer>[] = [];
    render(<CustomerModal isOpen onClose={() => {}} onSave={c => { saved.push(c); }} />);
    fireEvent.change(screen.getByLabelText('Paste the invoice, order or email text (optional)'), { target: { value: 'Email: billing@alder.example' } });
    fireEvent.click(screen.getByRole('button', { name: 'Propose details' }));
    assert.equal(field('Customer Name').value, '');
    assert.ok(screen.getByText(/does not give the customer name/));
    assert.equal(saved.length, 0);
  });

  test('a customer that may already exist is named, and a different one is saved only after the person says so', () => {
    useLedgerStore.setState({ customers: [{ id: 'c1', name: 'Alder Street Offices', email: 'billing@alder.example', status: 'active', metadata: { aliases: ['Alder Offices'] } } as unknown as Customer] });
    const saved: Partial<Customer>[] = [];
    render(<CustomerModal isOpen onClose={() => {}} onSave={c => { saved.push(c); }} />);
    fireEvent.change(field('Customer Name'), { target: { value: 'Alder St Offices' } });
    fireEvent.change(field('Email Address'), { target: { value: 'billing@alder.example' } });
    fireEvent.submit(field('Customer Name').closest('form')!);
    assert.equal(saved.length, 0, 'not saved while the existing customer may be the same one');
    assert.ok(screen.getByText(/may be an existing customer: Alder Street Offices/));
    fireEvent.click(screen.getByRole('button', { name: 'This is a different customer — save it' }));
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, 'Alder St Offices');
  });

  test('while the contact lists are still loading no new customer is saved, and nothing is called "no match"', () => {
    useDataNeedsStore.setState({ asked: [], loaded: { customers: false, vendors: true }, failed: {} });
    const saved: Partial<Customer>[] = [];
    render(<CustomerModal isOpen onClose={() => {}} onSave={c => { saved.push(c); }} />);
    fireEvent.change(field('Customer Name'), { target: { value: 'Alder Street Offices' } });
    fireEvent.submit(field('Customer Name').closest('form')!);
    assert.equal(saved.length, 0, 'loading is not yet known, so the duplicate check has no answer');
    assert.ok(screen.getByText(/contact list is still loading/i));
    act(() => { useDataNeedsStore.setState({ loaded: { customers: true, vendors: true } }); });
    fireEvent.submit(field('Customer Name').closest('form')!);
    assert.equal(saved.length, 1, 'after loading the form saves again');
  });

  test('an alias finds the existing customer instead of making a second one', () => {
    useLedgerStore.setState({ customers: [{ id: 'c1', name: 'Alder Street Offices', status: 'active', metadata: { aliases: ['Alder St'] } } as unknown as Customer] });
    const saved: Partial<Customer>[] = [];
    render(<CustomerModal isOpen onClose={() => {}} onSave={c => { saved.push(c); }} />);
    fireEvent.change(field('Customer Name'), { target: { value: '  alder st ' } });
    fireEvent.submit(field('Customer Name').closest('form')!);
    assert.equal(saved.length, 0);
    assert.ok(screen.getByText(/may be an existing customer: Alder Street Offices/));
  });
});
