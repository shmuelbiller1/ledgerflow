/**
 * Q-4: the What's new card — the dated list in src/content/whats-new.json is valid and bilingual, the newest
 * release is shown once to each person, dismissing it is remembered per person, and a newer release is
 * shown again.
 */
import './helpers/dom';
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import WhatsNewPanel from '../components/support/WhatsNewPanel';
import { WHATS_NEW_RELEASES, latestWhatsNew, whatsNewFor, whatsNewProblems, whatsNewStorageKey, type WhatsNewRelease } from '../lib/whatsNew';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import type { User } from '../lib/db/auth';

const signIn = (uid: string) => useAuthStore.setState({ user: { uid, email: `${uid}@example.test` } as User, isGuest: false });
const release = (id: string, date: string): WhatsNewRelease => ({
  id, date,
  en: { title: `Update ${id}`, items: ['One thing', 'Another thing'] },
  he: { title: `עדכון ${id}`, items: ['דבר אחד', 'דבר נוסף'] },
});

beforeEach(() => {
  localStorage.clear();
  useUIStore.setState({ language: 'en', activeTab: 'dashboard' });
  signIn('person-a');
});
afterEach(() => { cleanup(); localStorage.clear(); });

test('Q-4: src/content/whats-new.json is newest first, dated, and has Hebrew for every English line', () => {
  const file = JSON.parse(fs.readFileSync('src/content/whats-new.json', 'utf8')) as { releases: WhatsNewRelease[] };
  assert.ok(file.releases.length > 0);
  assert.deepEqual(whatsNewProblems(file.releases), []);
  assert.deepEqual(WHATS_NEW_RELEASES, file.releases, 'the app reads this very file');
  assert.equal(latestWhatsNew()?.id, file.releases[0].id);
});

test('Q-4: the checker names a missing translation, a bad date, a repeated id and the wrong order', () => {
  const english = { ...release('b', '2026-12-01'), he: { title: 'Update b', items: ['One thing', 'Another thing'] } };
  const problems = whatsNewProblems([release('a', '2026-11-01'), english, { ...release('a', '1 Dec') }, { ...release('c', '2026-10-01'), he: { title: 'עדכון', items: ['דבר'] } }]);
  assert.ok(problems.includes('b: newer than the release above it (newest first)'));
  assert.ok(problems.includes('b: a Hebrew line has no Hebrew (missing translation)'));
  assert.ok(problems.includes('a: the id is used twice'));
  assert.ok(problems.includes('a: the date is not YYYY-MM-DD'));
  assert.ok(problems.includes('c: 2 English items but 1 Hebrew'));
  assert.equal(latestWhatsNew([english]), undefined, 'an invalid list is not shown');
  assert.equal(whatsNewFor(null, null, [release('a', '2026-11-01')]), undefined, 'nobody signed in sees nothing');
});

test('Q-4: shown once, dismissed per person, and a newer release comes back', () => {
  const first = [release('r1', '2026-12-01')];
  const view = render(<WhatsNewPanel releases={first} />);
  assert.ok(screen.getByRole('region', { name: 'What’s new' }));
  assert.ok(screen.getByText('Update r1'));
  fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
  assert.equal(screen.queryByTestId('whats-new-panel'), null, 'dismissed at once');
  assert.equal(localStorage.getItem(whatsNewStorageKey('person-a')), 'r1');
  view.unmount();

  render(<WhatsNewPanel releases={first} />);
  assert.equal(screen.queryByTestId('whats-new-panel'), null, 'not shown again to the same person');
  cleanup();

  signIn('person-b');
  render(<WhatsNewPanel releases={first} />);
  assert.ok(screen.getByTestId('whats-new-panel'), 'another person on the same browser still sees it once');
  fireEvent.click(screen.getByRole('button', { name: 'Close What’s new' }));
  assert.equal(screen.queryByTestId('whats-new-panel'), null, 'the close button dismisses too');
  cleanup();

  signIn('person-a');
  render(<WhatsNewPanel releases={[release('r2', '2026-12-08'), ...first]} />);
  assert.ok(screen.getByText('Update r2'), 'a newer release is shown');
});

test('Q-4: Hebrew readers get the Hebrew text, right to left, and "all updates" opens Help', () => {
  useUIStore.setState({ language: 'he' });
  render(<WhatsNewPanel releases={[release('r1', '2026-12-01')]} />);
  const panel = screen.getByRole('region', { name: 'מה חדש' });
  assert.equal(panel.getAttribute('dir'), 'rtl');
  assert.ok(screen.getByText('עדכון r1'));
  assert.ok(screen.getByText('דבר נוסף'));
  fireEvent.click(screen.getByRole('button', { name: 'כל העדכונים' }));
  assert.equal(useUIStore.getState().activeTab, 'help');
  assert.equal(localStorage.getItem(whatsNewStorageKey('person-a')), 'r1');
});

test('Q-4: no one signed in, no card', () => {
  useAuthStore.setState({ user: null });
  render(<WhatsNewPanel releases={[release('r1', '2026-12-01')]} />);
  assert.equal(screen.queryByTestId('whats-new-panel'), null);
});
