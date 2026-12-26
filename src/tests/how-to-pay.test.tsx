/** EASE P-16: bank details and a pay link on invoices still owed, per currency, and only where a person put them. */
import { stubFetchWithBodies } from './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import BrandingSettings from '../components/platform/settings/BrandingSettings';
import PublicInvoicePage from '../components/sales/PublicInvoicePage';
import { BrandingSchema } from '../lib/branding';
import { howToPayFor, payLinkProblem } from '../lib/brandingConstants';
import { brandingForLabels } from '../lib/entityBranding';
import { floBranding } from '../server/services/agentOperations';
import { compactBranding, howToPayChange, keepUnmentioned } from '../server/services/brandingService';
import { wrapText } from '../server/services/pdfText';
import { layoutDocumentPdf } from '../server/services/pdfService';
import { useAuthStore } from '../stores/useAuthStore';
import type { Workspace } from '../types';
import { makeInvoice } from './fixtures';

const howToPay = { text: 'Kite Bank\nAccount 12-345', link: 'https://pay.example/kite', currencies: { EUR: 'IBAN XX00 1234' } };

describe('what an invoice says', () => {
  test('the words for its currency, else the general ones; no unsafe link', () => {
    assert.deepEqual(howToPayFor({ howToPay }, 'EUR'), { text: 'IBAN XX00 1234', link: howToPay.link });
    assert.deepEqual(howToPayFor({ howToPay }, 'JPY'), { text: howToPay.text, link: howToPay.link });
    assert.equal(howToPayFor({}, 'USD'), null);
    assert.equal(howToPayFor({ howToPay: { link: 'HTTPS://pay.example/kite' } }, 'USD')?.link, 'https://pay.example/kite');
    assert.deepEqual(['https://a.example/x?y=1', '', 'http://a.example', 'javascript:alert(1)', 'https://user:pw@a.example', 'a.example', 'https://a.example/a b'].map(payLinkProblem), [false, false, true, true, true, true, true]);
    assert.equal(BrandingSchema.safeParse({ howToPay: { link: 'javascript:alert(1)' } }).success, false);
    assert.equal(BrandingSchema.safeParse({ howToPay: { currencies: { euro: 'x' } } }).success, false);
  });
  test('a label with its own details never borrows another company’s account', () => {
    const north = brandingForLabels({ howToPay }, { labels: { 'brand:north': { howToPay: { text: 'North Bank 9' } } } }, { brand: 'north' }, ['brand']);
    assert.deepEqual(howToPayFor(north, 'EUR'), { text: 'North Bank 9', link: '' });
    assert.equal(howToPayFor(brandingForLabels({ howToPay }, { labels: { 'brand:north': { footer: 'x' } } }, { brand: 'north' }, ['brand']), 'EUR')?.text, 'IBAN XX00 1234');
  });
  test('on the PDF of an invoice still owed, with its number as the reference; on nothing else', () => {
    const on = (type: 'invoice' | 'estimate', over: object = {}) => layoutDocumentPdf(type, { number: 'INV-7', currency: 'EUR', amountCents: 5000, status: 'sent', items: [], ...over }, { currency: 'USD', branding: { howToPay } }).howToPay;
    assert.deepEqual(on('invoice'), { heading: 'How to pay (reference: INV-7)', lines: ['IBAN XX00 1234', 'https://pay.example/kite'] });
    assert.deepEqual(on('invoice', { currency: 'USD' })?.lines, ['Kite Bank', 'Account 12-345', 'https://pay.example/kite']);
    for (const over of [{ status: 'paid' }, { status: 'void' }, { depositCents: 5000 }, { metadata: { saleReceipt: true } }]) assert.equal(on('invoice', over), undefined, JSON.stringify(over));
    assert.equal(on('estimate'), undefined);
  });
});

test('saving: only what is mentioned changes, and the audit keeps the account from before', () => {
  assert.equal(floBranding.safeParse({ footer: 'x', howToPay: { text: 'another account' } }).success, false, 'Flo cannot say where customers pay');
  assert.deepEqual(keepUnmentioned({ footer: 'x' }, { footer: 'x' }, { howToPay }), { footer: 'x', howToPay });
  assert.deepEqual(keepUnmentioned({ footer: 'x', howToPay: null }, { footer: 'x' }, { howToPay }), { footer: 'x' });
  assert.deepEqual(compactBranding({ howToPay: { text: '  ', link: '', currencies: { EUR: ' ' } } }), {});
  assert.deepEqual(compactBranding({ howToPay: { text: ' A ', currencies: { EUR: 'B', GBP: '' } } }), { howToPay: { text: 'A', currencies: { EUR: 'B' } } });
  assert.equal(howToPayChange({ howToPay }, { howToPay: { ...howToPay } }), null);
  assert.deepEqual(howToPayChange({ howToPay }, {}), { howToPayBefore: howToPay, howToPayAfter: null });
});

test('a long payment link is cut into lines that fit the page', () => {
  const width = (text: string) => text.length * 6;
  const link = `https://pay.example/${'x'.repeat(270)}`;
  const lines = wrapText({ widthOfString: width } as never, link, 495);
  assert.equal(lines.join(''), link);
  assert.ok(lines.every(line => width(line) <= 495));
  assert.deepEqual(wrapText({ widthOfString: width } as never, 'two words\n\nlast', 495), ['two words', '', 'last']);
});

describe('on the screens', () => {
  afterEach(cleanup);
  const page = async (over: object) => {
    stubFetchWithBodies(200, { invoice: { ...makeInvoice({ currency: 'EUR', number: 'INV-7', amountCents: 5000, status: 'sent', paymentToken: 'tok' }), ...over } });
    window.history.pushState({}, '', '/i/tok');
    render(<PublicInvoicePage />);
    await waitFor(() => screen.getByRole('heading', { name: 'Invoice INV-7' }));
  };
  test('the customer sees where to pay instead of "not set up"', async () => {
    await page({ howToPay: { text: 'IBAN XX00 1234', link: 'https://pay.example/kite' } });
    assert.ok(screen.getByText('IBAN XX00 1234'));
    assert.ok(screen.getByText('Please write INV-7 as the reference.'));
    assert.equal(screen.getByRole('link', { name: 'Pay at pay.example' }).getAttribute('href'), 'https://pay.example/kite');
    assert.equal(screen.queryByText(/Online payment isn/), null);
  });
  test('a paid invoice says nothing about it', async () => {
    await page({ status: 'paid', amountPaidCents: 5000, howToPay: { text: 'IBAN XX00 1234', link: '' } });
    assert.equal(screen.queryByText('IBAN XX00 1234'), null);
  });
  test('the owner writes it, adds a currency and sees a wrong link at once', async () => {
    useAuthStore.setState({ user: { uid: 'owner', getIdToken: async () => 't' } as never, currentWorkspaceId: 'w1', workspaces: [{ id: 'w1', uid: 'owner', name: 'Shop', currency: 'USD', roles: {}, branding: {} } as unknown as Workspace] });
    const calls = stubFetchWithBodies(200, { status: 'success', branding: {} });
    render(<BrandingSettings />);
    fireEvent.change(screen.getByLabelText('Bank details, in your own words'), { target: { value: 'Kite Bank' } });
    fireEvent.change(screen.getByLabelText('Another account for one currency'), { target: { value: 'EUR' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add details' }));
    fireEvent.change(screen.getByLabelText('Details for invoices in EUR'), { target: { value: 'IBAN' } });
    fireEvent.change(screen.getByLabelText('Payment link (optional)'), { target: { value: 'pay.example' } });
    assert.ok(screen.getByRole('alert'));
    fireEvent.change(screen.getByLabelText('Payment link (optional)'), { target: { value: 'https://pay.example' } });
    assert.equal(screen.queryByRole('alert'), null);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save branding' })); });
    assert.deepEqual(calls[0].body, { branding: { howToPay: { text: 'Kite Bank', currencies: { EUR: 'IBAN' }, link: 'https://pay.example' } } });
  });
});
