/**
 * C-60: the declared-vs-verified banner on tax screens.
 *
 * The count must fall when a fact is verified on C-56's Settings → Facts (a directly kept fact on
 * the same attribute and value speaks for the profile's declaration), the banner line must disappear
 * once nothing is unverified, and its button must open the Facts screen — not Tax profiles.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import TaxCapabilityNotice from '../components/reporting/TaxCapabilityNotice';
import { summarizeProfileFacts } from '../lib/tax/capability';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import type { Workspace } from '../types';
import type { TaxProfiles } from '../areas/tax/domain/tax/profile';
import type { FactSources } from '../lib/rules/facts';

let workspace: Workspace;
const PROFILES: TaxProfiles = {
  books: {
    name: 'Acme IL Ltd',
    place: { country: 'IL', city: 'Tel Aviv' },
    registrations: [{ kind: 'vat', number: '514000111', place: { country: 'IL' }, filing: 'monthly' }],
  },
};

beforeEach(() => {
  workspace = setComponentWorkspace();
  useUIStore.setState({ activeTab: 'dashboard', activeSettingsTab: 'appearance' });
});
afterEach(() => cleanup());

function keepFacts(direct: FactSources | undefined) {
  workspace = { ...workspace, factSources: direct };
  useAuthStore.getState().setWorkspaces([workspace]);
}

test('a verified fact kept on the Facts screen covers the profile declaration it repeats', () => {
  const direct: FactSources = { books: [{ attribute: 'country', value: 'IL', evidence: { kind: 'document', ref: 'VAT cert', verifiedBy: 'test-user', verifiedAt: '2026-12-01' } }] };
  const summary = summarizeProfileFacts(PROFILES, direct);
  // books: country IL (profile) + registration (profile) + country IL (direct). The direct verified
  // country speaks for the profile's country; the registration is still only declared.
  assert.equal(summary.verifiedCount, 1);
  assert.equal(summary.declaredCount, 2); // city Tel Aviv + the VAT registration
  assert.equal(summary.hasUnverified, true);
  assert.equal(summarizeProfileFacts(PROFILES, undefined).verifiedCount, 0);
});

test('the banner hides the declared-facts line once every profile fact is covered', () => {
  const direct: FactSources = { books: [
    { attribute: 'country', value: 'IL', evidence: { kind: 'document', ref: 'cert', verifiedBy: 'u', verifiedAt: '2026-12-01' } },
    { attribute: 'city', value: 'Tel Aviv', evidence: { kind: 'authority', ref: 'municipal', verifiedBy: 'u', verifiedAt: '2026-12-01' } },
    { attribute: 'registration', value: 'vat:IL:514000111', evidence: { kind: 'registration', ref: '514000111', verifiedBy: 'u', verifiedAt: '2026-12-01' } },
  ] };
  const summary = summarizeProfileFacts(PROFILES, direct);
  assert.equal(summary.hasUnverified, false, JSON.stringify(summary));
  keepFacts(direct);
  render(<TaxCapabilityNotice screenId="tax-returns-by-registration" profiles={PROFILES} />);
  assert.ok(screen.getByText(/Calculation only/));
  assert.equal(screen.queryByText(/declared fact\(s\)/), null);
});

test('the banner button opens Settings → Facts', () => {
  keepFacts(undefined);
  render(<TaxCapabilityNotice screenId="tax-returns-by-registration" profiles={PROFILES} />);
  assert.ok(screen.getByText(/declared fact\(s\)/));
  fireEvent.click(screen.getByRole('button', { name: 'Verify declared facts' }));
  assert.equal(useUIStore.getState().activeTab, 'settings');
  assert.equal(useUIStore.getState().activeSettingsTab, 'facts');
});

test('a directly kept declared fact is disclosed too', () => {
  keepFacts({ books: [{ attribute: 'legalForm', value: 'llc', evidence: { kind: 'declared' } }] });
  render(<TaxCapabilityNotice screenId="tax-returns-by-registration" profiles={PROFILES} />);
  const line = screen.getByText(/declared fact\(s\)/);
  assert.match(line.textContent || '', /[2-9]\d* declared/);
  act(() => useUIStore.setState({ activeTab: 'dashboard' }));
});
