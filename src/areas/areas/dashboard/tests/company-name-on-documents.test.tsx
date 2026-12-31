/** SF-34: one set of books, several companies by label: each document carries the name of its own company, everywhere. */
import './helpers/dom';
import test, { afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import BrandingProfilesSettings from '../components/platform/settings/BrandingProfilesSettings';
import BrandingSettings from '../components/platform/settings/BrandingSettings';
import PublicInvoicePage from '../components/sales/PublicInvoicePage';
import { BrandingSchema } from '../lib/branding';
import { floBranding } from '../server/services/agentOperations';
import { compactBranding, keepUnmentioned } from '../server/services/brandingService';
import { documentCompany, layoutDocumentPdf } from '../server/services/pdfService';
import { useAuthStore } from '../stores/useAuthStore';
import type { Workspace } from '../types';

const books = {
  id: 'w', name: 'All my work', currency: 'EUR', uid: 'me', roles: { me: 'owner' }, dimensions: [{ id: 'brand', name: 'Brand' }],
  branding: { companyName: 'Copper Kite Ltd' }, brandingProfiles: { labels: { 'brand:north': { companyName: 'North Kite GmbH' }, 'brand:south': { footer: 'x' } } },
} as unknown as Workspace;
const of = (brand?: string) => ({ number: 'INV-7', currency: 'EUR', amountCents: 5000, status: 'sent', items: [], ...(brand ? { dimensions: { brand } } : {}) });

describe('the name on a document', () => {
  test('is the one of its label, else of the books’ branding, else the name of the books; the PDF prints the same', () => {
    for (const [doc, name] of [[of('north'), 'North Kite GmbH'], [of('north/shop'), 'North Kite GmbH'], [of('south'), 'Copper Kite Ltd'], [of(), 'Copper Kite Ltd'], [undefined, 'Copper Kite Ltd']] as const) {
      assert.equal(documentCompany(doc, books), name);
      if (doc) assert.equal(layoutDocumentPdf('invoice', doc as never, books as never).company.name, name);
    }
    assert.equal(documentCompany(of('north'), { ...books, branding: undefined, brandingProfiles: undefined }), 'All my work');
    assert.equal(documentCompany(of(), undefined), '');
  });
  test('changes only when somebody says so, and never by Flo', () => {
    const stored = { companyName: 'Copper Kite Ltd' };
    assert.deepEqual(keepUnmentioned({ footer: 'x' }, { footer: 'x' }, stored), { footer: 'x', companyName: 'Copper Kite Ltd' });
    assert.deepEqual(keepUnmentioned({ companyName: '' }, compactBranding({ companyName: ' ' }), stored), {});
    assert.deepEqual(compactBranding({ companyName: ' Kite ' }), { companyName: 'Kite' });
    assert.equal(BrandingSchema.safeParse({ companyName: 'x'.repeat(121) }).success, false);
    assert.equal(floBranding.safeParse({ companyName: 'Somebody else' }).success, false);
  });
});

test('a public invoice that is still loading says so, inside the main part of the page', () => {
  const real = globalThis.fetch;
  globalThis.fetch = () => new Promise<Response>(() => {});
  try {
    window.history.pushState({}, '', '/i/tok');
    render(<PublicInvoicePage />);
    assert.ok(within(screen.getByRole('main')).getByRole('status'));
  } finally { cleanup(); globalThis.fetch = real; }
});

describe('in Settings', () => {
  afterEach(cleanup);
  const open = () => useAuthStore.setState({ user: { uid: 'me' } as never, isGuest: false, workspaces: [books], currentWorkspaceId: 'w' });
  test('the books’ own name can be typed, with the name of the books as the hint', () => {
    open(); render(<BrandingSettings />);
    const field = screen.getByLabelText<HTMLInputElement>('Company name on documents');
    assert.deepEqual([field.value, field.placeholder], ['Copper Kite Ltd', 'All my work']);
    fireEvent.change(field, { target: { value: 'Kite Works' } });
    assert.equal(field.value, 'Kite Works');
  });
  test('a label shows whose name it prints and can have its own', () => {
    open(); render(<BrandingProfilesSettings />);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'brand:south' } });
    assert.ok(screen.getByText('Copper Kite Ltd'));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'brand:north' } });
    assert.ok(screen.getByText('North Kite GmbH'));
    fireEvent.click(screen.getByRole('button', { name: "Edit this label's branding" }));
    assert.equal(screen.getByLabelText<HTMLInputElement>('Company name on documents').value, 'North Kite GmbH');
  });
});
