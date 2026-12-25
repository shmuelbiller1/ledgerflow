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
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import WhatsNewPanel from '../components/support/WhatsNewPanel';
import ReleaseNotes from '../components/support/ReleaseNotes';
import { CHANGELOG_RELEASES, filterChangelogReleases } from '../lib/changelogEntries';
import {
  WHATS_NEW_RELEASES, latestWhatsNew, markWhatsNewSeen, takeWhatsNewHistoryRequest, whatsNewFor, whatsNewProblems,
  whatsNewSeen, whatsNewStorageKey, type WhatsNewRelease,
} from '../lib/whatsNew';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';
import type { User } from '../lib/db/auth';

const signIn = (uid: string) => useAuthStore.setState({ user: { uid, email: `${uid}@example.test` } as User, isGuest: false });
const release = (id: string, date: string): WhatsNewRelease => ({
  id, date, tags: ['Controls', 'Reports'],
  en: { title: `Update ${id}`, items: ['One thing', 'Another thing'] },
  he: { title: `עדכון ${id}`, items: ['דבר אחד', 'דבר נוסף'] },
  es: { title: `Actualización ${id}`, items: ['Una cosa', 'Otra cosa'] },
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
  const { es: _noSpanish, ...withoutSpanish } = release('d', '2026-09-01');
  const shortSpanish = { ...release('e', '2026-08-01'), es: { title: 'Actualización e', items: ['Una cosa'] } };
  const problems = whatsNewProblems([
    release('a', '2026-11-01'), english, { ...release('a', '1 Dec') },
    { ...release('c', '2026-10-01'), he: { title: 'עדכון', items: ['דבר'] } },
    withoutSpanish, shortSpanish,
  ]);
  assert.ok(problems.includes('b: newer than the release above it (newest first)'));
  assert.ok(problems.includes('b: a Hebrew line has no Hebrew (missing translation)'));
  assert.ok(problems.includes('a: the id is used twice'));
  assert.ok(problems.includes('a: the date is not YYYY-MM-DD'));
  assert.ok(problems.includes('c: 2 English items but 1 Hebrew'));
  assert.ok(problems.includes('d: no es title'));
  assert.ok(problems.includes('d: no es items'));
  assert.ok(problems.includes('e: 2 English items but 1 Spanish'));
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
  assert.equal(takeWhatsNewHistoryRequest(), true, 'Help is asked to open its What’s new history');
  assert.equal(takeWhatsNewHistoryRequest(), false, 'once');
});

test('Q-4 review: a date that does not exist is refused, and every item names a Help topic', () => {
  assert.deepEqual(whatsNewProblems([release('feb', '2026-02-30')]), ['feb: 2026-02-30 is not a real date']);
  assert.deepEqual(whatsNewProblems([release('apr', '2026-04-31')]), ['apr: 2026-04-31 is not a real date']);
  assert.deepEqual(whatsNewProblems([release('mon', '2026-13-01')]), ['mon: 2026-13-01 is not a real date']);
  assert.deepEqual(whatsNewProblems([release('leap', '2028-02-29'), release('end', '2026-12-31')]), [], 'a leap day and the last day of the year are real');
  assert.deepEqual(whatsNewProblems([release('bad', '2027-02-29')]), ['bad: 2027-02-29 is not a real date'], '2027 is not a leap year');
  assert.deepEqual(whatsNewProblems([{ ...release('t', '2026-12-01'), tags: ['Controls'] }]), ['t: needs one Help topic (tags) per item']);
  assert.deepEqual(whatsNewProblems([{ ...release('u', '2026-12-01'), tags: ['Controls', 'Payroll' as never] }]),
    ['u: a tag is not one of Reports, Banking, Tax preview, Onboarding, Accessibility, Controls']);
});

test('Q-4 review: storage the browser blocks outright never breaks the page around the card', () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new DOMException('The operation is insecure.', 'SecurityError'); } });
  try {
    assert.equal(whatsNewSeen('person-a'), null);
    assert.doesNotThrow(() => markWhatsNewSeen('person-a', 'r1'));
    render(<main><h1>Overview</h1><WhatsNewPanel releases={[release('r1', '2026-12-01')]} /><p>Cash on hand</p></main>);
    assert.ok(screen.getByRole('heading', { name: 'Overview' }));
    assert.ok(screen.getByText('Cash on hand'), 'the rest of the Overview renders');
    assert.ok(screen.getByTestId('whats-new-panel'), 'with nothing remembered, the card shows');
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    assert.equal(screen.queryByTestId('whats-new-panel'), null, 'and still goes away for this session');
    assert.ok(screen.getByText('Cash on hand'));
  } finally {
    if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
  }
});

test('Q-4 review: a dismissal belongs to the person who dismissed, even when the card is not remounted', () => {
  const list = [release('r1', '2026-12-01')];
  render(<WhatsNewPanel releases={list} />);
  // person A's browser cannot remember (private window), so only the session dismissal hides the card
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = () => { throw new DOMException('Quota exceeded', 'QuotaExceededError'); };
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
  } finally {
    Storage.prototype.setItem = setItem;
  }
  assert.equal(screen.queryByTestId('whats-new-panel'), null);
  act(() => signIn('person-b'));
  assert.ok(screen.getByTestId('whats-new-panel'), 'person B, signed in on the same screen, still sees the update');
  act(() => signIn('person-a'));
  assert.equal(screen.queryByTestId('whats-new-panel'), null, 'person A’s dismissal still holds');
});

test('Q-4 review: Help → What’s new lists every What’s new release, so “See all updates” finds the one just dismissed', () => {
  for (const item of WHATS_NEW_RELEASES) {
    const entry = CHANGELOG_RELEASES.find(r => r.id === item.id);
    assert.ok(entry, `${item.id} is in the Help history`);
    assert.equal(entry.title, item.en.title);
    assert.deepEqual(entry.items.map(i => i.text), item.en.items);
    assert.deepEqual(entry.items.map(i => i.tag), item.tags);
  }
  assert.deepEqual(CHANGELOG_RELEASES.map(r => r.date), [...CHANGELOG_RELEASES.map(r => r.date)].sort().reverse(), 'newest first');
  assert.equal(new Set(CHANGELOG_RELEASES.map(r => r.id)).size, CHANGELOG_RELEASES.length, 'no release twice');
  assert.ok(CHANGELOG_RELEASES.some(r => r.id === '2026-10-02-bookkeeping-and-workspace-controls'), 'the earlier weekly notes stay');
  const latest = WHATS_NEW_RELEASES[0];
  assert.ok(filterChangelogReleases(latest.tags[0]).some(r => r.id === latest.id), 'and it files under its topic');

  // the click path: dismiss on the Overview, land on Help with the history open and the update in it
  render(<WhatsNewPanel />);
  fireEvent.click(screen.getByRole('button', { name: 'See all updates' }));
  assert.equal(screen.queryByTestId('whats-new-panel'), null);
  cleanup();
  render(<ReleaseNotes />);
  const history = screen.getByTestId('release-notes') as HTMLDetailsElement;
  assert.equal(history.open, true, 'opened on arrival');
  assert.ok(within(history).getByRole('heading', { name: latest.en.title }));
  cleanup();
  render(<ReleaseNotes />);
  assert.equal((screen.getByTestId('release-notes') as HTMLDetailsElement).open, false, 'a later visit to Help starts closed, as before');
});

test('Q-4: no one signed in, no card', () => {
  useAuthStore.setState({ user: null });
  render(<WhatsNewPanel releases={[release('r1', '2026-12-01')]} />);
  assert.equal(screen.queryByTestId('whats-new-panel'), null);
});
