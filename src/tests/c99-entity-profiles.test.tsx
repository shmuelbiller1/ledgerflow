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
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import EntityProfileSettings from '../components/platform/settings/EntityProfileSettings';
import { entityProfilesSaveCommand } from '../server/commands/entityProfiles';
import { entityProfilesProblem, compactEntityProfiles, entityLogoBytes, entityProfilesRevision, removedEntityProfiles, MAX_TOTAL_LOGO_BYTES } from '../lib/entityProfiles';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import { api, settingsScreenHarness } from './helpers/settingsScreenHarness';
import type { EntityProfiles } from '../lib/entityProfiles';
import type { Firestore } from '../server/db/firestore';
import { EntityProfileError, setEntityProfiles } from '../server/services/entityProfileService';
import { MockTransactionalDb } from './helpers/mockTransactionalDb';

const harness = settingsScreenHarness();
function profiles(value: EntityProfiles) { harness.keep({ entityProfiles: value }); }

test('the registered command is the one the screen saves through', () => {
  assert.equal(entityProfilesSaveCommand.name, 'savedlist.entityprofiles');
  assert.deepEqual([...(entityProfilesSaveCommand.roles || [])], ['owner', 'accountant']);
});

test('the model accepts a full profile and refuses what must never be stored', () => {
  assert.equal(entityProfilesProblem({ books: { legalName: 'Acme Ltd', taxIds: [{ country: 'IL', kind: 'vat', value: '123456789' }], address: { line1: '1 Rothschild Blvd', city: 'Tel Aviv' }, logoDataUrl: 'data:image/png;base64,AAAA' }, labels: { 'world:subsidiary': { legalName: 'Subsidiary', parentEntityKey: 'world:parent' } } }), null);
  assert.equal(compactEntityProfiles({ labels: { 'world:subsidiary': { legalName: 'Subsidiary', parentEntityKey: 'world:parent' } } }).labels?.['world:subsidiary'].parentEntityKey, 'world:parent');
  assert.match(String(entityProfilesProblem({ labels: { 'world:a': { legalName: 'A', parentEntityKey: 'world:a' } } })), /cannot be its own parent/);
  assert.match(String(entityProfilesProblem({ labels: { 'world:a': { legalName: 'A', parentEntityKey: 'world:b' }, 'world:b': { legalName: 'B', parentEntityKey: 'world:a' } } })), /cannot contain a cycle/);
  assert.match(String(entityProfilesProblem({ books: { taxIds: [{ country: 'il', kind: 'vat', value: '1' }] } })), /two uppercase letters/);
  assert.match(String(entityProfilesProblem({ books: { logoDataUrl: 'javascript:alert(1)' } })), /PNG or JPEG/);
  // an address that keeps a city but has no street line is refused by name, not dropped without a word
  assert.match(String(entityProfilesProblem({ books: { address: { line1: '', city: 'Tel Aviv' } } })), /street line/);
  // blanks are dropped, not stored: an emptied field clears itself
  assert.deepEqual(compactEntityProfiles({ books: { legalName: '  ', taxIds: [], address: { line1: '' } } }), {});
});

test('AI #1 audit of #1277: "leave a field empty to clear it" holds through the check, not only through compaction', () => {
  // a blank added tax-id row, and a tax id emptied to remove it, clear instead of being refused for the country
  assert.equal(entityProfilesProblem({ books: { legalName: 'Acme Ltd', taxIds: [{ country: '', kind: 'vat', value: '' }] } }), null);
  assert.equal(entityProfilesProblem({ books: { legalName: 'Acme Ltd', taxIds: [{ country: 'IL', kind: 'vat', value: '123' }, { country: 'IL', kind: 'company', value: '   ' }] } }), null);
  // an address emptied of every line clears; so does a profile emptied of everything
  assert.equal(entityProfilesProblem({ books: { legalName: 'Acme Ltd', address: { line1: '', city: '', postalCode: '  ' } } }), null);
  assert.equal(entityProfilesProblem({ labels: { 'world:World A': { legalName: '', taxIds: [], address: { line1: '' } } } }), null);
  assert.deepEqual(compactEntityProfiles({ books: { legalName: 'Acme Ltd', taxIds: [{ country: '', kind: 'vat', value: '' }], address: { line1: '' } } }), { books: { legalName: 'Acme Ltd' } });
  // what is checked is still checked: wrong types and lower-case countries on a kept tax id are refused
  assert.match(String(entityProfilesProblem({ books: { taxIds: [{ country: 'il', kind: 'vat', value: '1' }] } })), /two uppercase letters/);
  assert.ok(entityProfilesProblem({ books: { legalName: 42 } }));
});

test('AI #1 audit of #1277: label keys are "dimension:node", and all logos together stay under the request limit', () => {
  assert.match(String(entityProfilesProblem({ labels: { nocolon: { legalName: 'X' } } })), /dimension:node/);
  assert.match(String(entityProfilesProblem({ labels: { ':World A': { legalName: 'X' } } })), /dimension:node/);
  assert.match(String(entityProfilesProblem({ labels: { 'world:': { legalName: 'X' } } })), /dimension:node/);
  assert.equal(entityProfilesProblem({ labels: { 'property:A/C1': { legalName: 'X' } } }), null);
  // 190 KB each: two fit, three (570 KB) pass the per-logo cap but not the workspace's 512 KB
  const logo = `data:image/png;base64,${'A'.repeat(Math.ceil(190 * 1024 * 4 / 3))}`;
  assert.ok(entityLogoBytes({ books: { logoDataUrl: logo } }) >= 190 * 1024);
  assert.equal(entityProfilesProblem({ books: { logoDataUrl: logo }, labels: { 'world:A': { logoDataUrl: logo } } }), null);
  const three = { books: { logoDataUrl: logo }, labels: { 'world:A': { logoDataUrl: logo }, 'world:B': { logoDataUrl: logo } } };
  assert.match(String(entityProfilesProblem(three)), new RegExp(`at most ${MAX_TOTAL_LOGO_BYTES / 1024} KB`));
  // and what is accepted fits the server's 1 MB JSON body with room to spare
  const accepted = { books: { logoDataUrl: logo }, labels: { 'world:A': { logoDataUrl: logo } } };
  assert.ok(JSON.stringify({ profiles: accepted }).length < 1024 * 1024 * 0.75);
});

test('AI #1 audit of #1277: the revision is the same for the same profiles and names what a save would remove', () => {
  const a = { books: { legalName: 'Acme Ltd' }, labels: { 'world:A': { legalName: 'A Ltd' }, 'world:B': { legalName: 'B Ltd' } } };
  const reordered = { labels: { 'world:B': { legalName: 'B Ltd' }, 'world:A': { legalName: ' A Ltd ' } }, books: { legalName: 'Acme Ltd', taxIds: [] } };
  assert.equal(entityProfilesRevision(a), entityProfilesRevision(reordered), 'blanks and key order do not change the revision');
  assert.notEqual(entityProfilesRevision(a), entityProfilesRevision({ ...a, books: { legalName: 'Acme Limited' } }));
  assert.match(entityProfilesRevision({}), /^[0-9a-f]{16}$/);
  // an API caller sending only the books would drop both label profiles: the preview names them
  assert.deepEqual(removedEntityProfiles(a, { books: { legalName: 'Acme Ltd' } }), ['world:A', 'world:B']);
  assert.deepEqual(removedEntityProfiles(a, a), []);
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
  harness.asViewer();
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
  harness.latest = { ...harness.latest, entityProfiles: { books: { legalName: 'Someone Else Ltd' } } };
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

test('AI #1 audit of #1277: the server refuses a save made from an old revision (409) and returns the new one', async () => {
  const mock = new MockTransactionalDb();
  const db = mock as unknown as Firestore;
  const stored = { labels: { 'world:A': { legalName: 'A Ltd' }, 'world:B': { legalName: 'B Ltd' } } };
  mock.data.set('workspaces/c99-cas', { uid: 'owner-1', roles: {}, entityProfiles: stored });
  const read = entityProfilesRevision(stored);
  // someone else saves B in between
  const first = await setEntityProfiles(db, { workspaceId: 'c99-cas', uid: 'owner-1', profiles: { labels: { ...stored.labels, 'world:B': { legalName: 'B Limited' } } }, revision: read });
  assert.notEqual(first.revision, read);
  // the slower editor, still holding the old revision, is refused and nothing changes
  await assert.rejects(
    setEntityProfiles(db, { workspaceId: 'c99-cas', uid: 'owner-1', profiles: { labels: { ...stored.labels, 'world:A': { legalName: 'A Limited' } } }, revision: read }),
    (error: unknown) => error instanceof EntityProfileError && error.status === 409,
  );
  assert.equal((mock.data.get('workspaces/c99-cas') as { entityProfiles: EntityProfiles }).entityProfiles.labels?.['world:B']?.legalName, 'B Limited');
  assert.equal((mock.data.get('workspaces/c99-cas') as { entityProfiles: EntityProfiles }).entityProfiles.labels?.['world:A']?.legalName, 'A Ltd');
  // with the current revision the save goes through
  await setEntityProfiles(db, { workspaceId: 'c99-cas', uid: 'owner-1', profiles: { labels: { 'world:A': { legalName: 'A Limited' }, 'world:B': { legalName: 'B Limited' } } }, revision: first.revision });
  assert.equal((mock.data.get('workspaces/c99-cas') as { entityProfiles: EntityProfiles }).entityProfiles.labels?.['world:A']?.legalName, 'A Limited');
});

test('AI #1 audit of #1293, nit 4: a key stored before keys had to be dimension:node never locks the workspace out', async () => {
  // only new keys must have the shape; an old one kept as it is passes, in the browser's check and the server's
  const legacy = { labels: { 'World A': { legalName: 'Old Ltd' }, 'world:World B': { legalName: 'B Ltd' } } };
  assert.match(String(entityProfilesProblem(legacy)), /dimension:node/);
  assert.equal(entityProfilesProblem(legacy, { storedKeys: ['World A'] }), null);
  assert.match(String(entityProfilesProblem({ labels: { ...legacy.labels, 'New One': { legalName: 'X' } } }, { storedKeys: ['World A'] })), /dimension:node/, 'a new malformed key is still refused');
  const mock = new MockTransactionalDb();
  mock.data.set('workspaces/c99-legacy', { uid: 'owner-1', roles: {}, entityProfiles: { labels: { 'World A': { legalName: 'Old Ltd' } } } });
  const saved = await setEntityProfiles(mock as unknown as Firestore, { workspaceId: 'c99-legacy', uid: 'owner-1', profiles: legacy });
  assert.deepEqual(Object.keys(saved.profiles.labels || {}).sort((a, b) => a.localeCompare(b)), ['World A', 'world:World B']);
  await assert.rejects(
    setEntityProfiles(mock as unknown as Firestore, { workspaceId: 'c99-legacy', uid: 'owner-1', profiles: { labels: { ...legacy.labels, nocolon: { legalName: 'X' } } } }),
    (error: unknown) => error instanceof EntityProfileError && error.status === 400,
  );
});
