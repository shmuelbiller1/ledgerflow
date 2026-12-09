/**
 * C-99: Settings → Entity profiles (src/components/platform/settings/EntityProfileSettings.tsx)
 * and the model behind it (src/lib/entityProfiles.ts).
 *
 * What a person must be able to see and do: an entity's legal name, tax ids, registered address and
 * logo stated in words (never a field hidden in JSON), a save that goes to the server as the whole
 * set and is confirmed back, a viewer who cannot change anything, a concurrent edit refused instead
 * of overwritten, a logo that is really a PNG or JPEG, the page in Hebrew when the app is Hebrew —
 * and the registered command that carries the write (this import is what tells the SEC-1 ratchet
 * the command file has a test).
 */
import './helpers/dom';
import test, { afterEach, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EntityProfileSettings from '../components/platform/settings/EntityProfileSettings';
import { entityProfilesSaveCommand } from '../server/commands/entityProfiles';
import { entityProfilesProblem, compactEntityProfiles } from '../lib/entityProfiles';
import { auth, db } from '../firebase';
import { getSupabase } from '../lib/db/client';
import { useAuthStore } from '../stores/useAuthStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useUIStore } from '../stores/useUIStore';
import { markComponentCollectionsLoaded, setComponentWorkspace } from './helpers/componentFixtures';
import type { Workspace } from '../types';
import type { EntityProfiles } from '../lib/entityProfiles';

const realFetch = globalThis.fetch;
let workspace: Workspace;
let latest: Workspace;
function api(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }); }

beforeEach(() => {
  workspace = setComponentWorkspace();
  latest = structuredClone(workspace);
  auth.currentUser = useAuthStore.getState().user;
  useLedgerStore.setState({ dimensionNodes: [{ id: 'entity', dimensionId: 'world', description: 'Entity' }], truncatedCollections: {}, auditLogs: [] });
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { id: workspace.id, data: latest }, error: null }) };
  mock.method(db, 'client', () => ({ from: () => query }) as unknown as ReturnType<typeof db.client>);
  globalThis.fetch = async () => api({ message: 'Unexpected request' }, 500);
  markComponentCollectionsLoaded('auditLogs');
});
afterEach(async () => {
  cleanup(); mock.restoreAll(); globalThis.fetch = realFetch; auth.currentUser = null;
  useUIStore.setState({ language: 'en' });
  getSupabase().realtime.disconnect(); await getSupabase().auth.dispose();
});
function profiles(value: EntityProfiles) {
  workspace = { ...workspace, entityProfiles: value };
  latest = structuredClone(workspace);
  useAuthStore.getState().setWorkspaces([workspace]);
}

test('the registered command is the one the screen saves through', () => {
  assert.equal(entityProfilesSaveCommand.name, 'savedlist.entityprofiles');
  assert.deepEqual([...(entityProfilesSaveCommand.roles || [])], ['owner', 'accountant']);
});

test('the model accepts a full profile and refuses what must never be stored', () => {
  assert.equal(entityProfilesProblem({ books: { legalName: 'Acme Ltd', taxIds: [{ country: 'IL', kind: 'vat', value: '123456789' }], address: { line1: '1 Rothschild Blvd', city: 'Tel Aviv' }, logoDataUrl: 'data:image/png;base64,AAAA' } }), null);
  assert.match(String(entityProfilesProblem({ books: { taxIds: [{ country: 'il', kind: 'vat', value: '1' }] } })), /two uppercase letters/);
  assert.match(String(entityProfilesProblem({ books: { logoDataUrl: 'javascript:alert(1)' } })), /PNG or JPEG/);
  assert.match(String(entityProfilesProblem({ books: { address: { line1: '' } } })), /street line/);
  // blanks are dropped, not stored: an emptied field clears itself
  assert.deepEqual(compactEntityProfiles({ books: { legalName: '  ', taxIds: [], address: { line1: '' } } }), {});
});

test('the saved profile is stated in words: legal name, tax ids, address and logo', () => {
  profiles({ books: { legalName: 'Acme Ltd', taxIds: [{ country: 'IL', kind: 'vat', value: '123456789' }], address: { line1: '1 Rothschild Blvd', city: 'Tel Aviv', country: 'Israel' }, logoDataUrl: 'data:image/png;base64,AAAA' } });
  render(<EntityProfileSettings />);
  assert.match(screen.getByTestId('entity-legal-name').textContent || '', /Acme Ltd/);
  assert.match(screen.getByTestId('entity-tax-ids').textContent || '', /VAT number \(IL\): 123456789/);
  assert.match(screen.getByTestId('entity-address').textContent || '', /1 Rothschild Blvd, Tel Aviv, Israel/);
  assert.ok(screen.getByTestId('entity-logo').querySelector('img'), 'the logo shows as an image, not a data URL dump');
});

test('saving sends the whole set to entity-profiles and the server confirms it', async () => {
  profiles({ labels: { 'world:entity': { legalName: 'Keep Me Ltd' } } });
  render(<EntityProfileSettings />);
  fireEvent.click(screen.getByTestId('entity-profile-edit'));
  fireEvent.change(screen.getByTestId('entity-legal-name-input'), { target: { value: 'Acme Ltd' } });
  fireEvent.click(screen.getByTestId('entity-tax-id-add'));
  fireEvent.change(screen.getByTestId('entity-tax-id-country-0'), { target: { value: 'il' } });
  fireEvent.change(screen.getByTestId('entity-tax-id-value-0'), { target: { value: '123456789' } });
  let sent: EntityProfiles | undefined;
  globalThis.fetch = async (input, init) => {
    assert.match(String(input), /\/workspaces\/component-workspace\/entity-profiles$/);
    assert.equal(init?.method, 'PUT');
    sent = JSON.parse(String(init?.body)).profiles;
    return api({ status: 'success', profiles: sent });
  };
  fireEvent.click(screen.getByTestId('entity-profile-save'));
  await waitFor(() => assert.ok(sent));
  // the other entity's profile travels untouched, and the country is stored uppercase
  assert.deepEqual(sent?.labels, { 'world:entity': { legalName: 'Keep Me Ltd' } });
  assert.deepEqual(sent?.books?.taxIds, [{ country: 'IL', kind: 'vat', value: '123456789' }]);
  assert.equal(sent?.books?.legalName, 'Acme Ltd');
  await waitFor(() => assert.match(screen.getByTestId('entity-profile-notice').textContent || '', /saved/i));
  assert.equal(useAuthStore.getState().getCurrentWorkspace()?.entityProfiles?.books?.legalName, 'Acme Ltd');
});

test('a viewer sees the profile and no way to change it', () => {
  workspace = setComponentWorkspace('viewer');
  latest = structuredClone(workspace);
  profiles({ books: { legalName: 'Acme Ltd' } });
  render(<EntityProfileSettings />);
  assert.match(screen.getByTestId('entity-legal-name').textContent || '', /Acme Ltd/);
  assert.equal(screen.queryByTestId('entity-profile-edit'), null);
  assert.equal(screen.queryByTestId('entity-tax-id-add'), null);
});

test('a concurrent edit to the profile is refused and the draft is retained', async () => {
  profiles({ books: { legalName: 'Acme Ltd' } });
  render(<EntityProfileSettings />);
  fireEvent.click(screen.getByTestId('entity-profile-edit'));
  fireEvent.change(screen.getByTestId('entity-legal-name-input'), { target: { value: 'Acme Draft Ltd' } });
  // another editor saves a different legal name for the books while this draft is open
  latest = { ...latest, entityProfiles: { books: { legalName: 'Someone Else Ltd' } } };
  let writes = 0;
  globalThis.fetch = async () => { writes++; return api({ message: 'should not be sent' }, 500); };
  fireEvent.click(screen.getByTestId('entity-profile-save'));
  await screen.findByRole('alert');
  assert.match(screen.getByRole('alert').textContent || '', /changed while you were editing/);
  assert.equal(writes, 0, 'the refused save must never reach the server');
  // the draft stays open with the typed name
  assert.equal((screen.getByTestId('entity-legal-name-input') as HTMLInputElement).value, 'Acme Draft Ltd');
});

test('a logo that is not a PNG or JPEG is refused before any request', async () => {
  profiles({ books: {} });
  render(<EntityProfileSettings />);
  fireEvent.click(screen.getByTestId('entity-profile-edit'));
  const input = screen.getByTestId('entity-logo-input');
  const file = new File(['not an image'], 'logo.txt', { type: 'text/plain' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  fireEvent.change(input);
  await screen.findByRole('alert');
  assert.match(screen.getByRole('alert').textContent || '', /PNG or JPEG/);
  assert.equal(screen.queryByTestId('entity-logo-preview'), null);
});

test('the screen is Hebrew when the app is Hebrew', () => {
  profiles({ books: { legalName: 'חברה בע"מ' } });
  act(() => useUIStore.setState({ language: 'he' }));
  render(<EntityProfileSettings />);
  assert.equal(screen.getByRole('heading', { level: 2 }).textContent, 'פרופילי ישויות');
  fireEvent.click(screen.getByTestId('entity-profile-edit'));
  assert.ok(screen.getByTestId('entity-profile-form'));
  assert.match(screen.getByTestId('entity-profile-save').textContent || '', /שמור פרופיל/);
});
