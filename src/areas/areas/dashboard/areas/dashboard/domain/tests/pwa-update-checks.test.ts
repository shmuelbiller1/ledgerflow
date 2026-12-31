import test from 'node:test';
import assert from 'node:assert/strict';
import { UPDATE_CHECK_INTERVAL_MS, watchForNewVersions } from '../lib/pwaUpdateManager';

/** A document stand-in with a settable visibility and a visibilitychange listener. */
function fakeDoc(visibility: 'visible' | 'hidden') {
  const listeners: Array<() => void> = [];
  const doc = {
    visibilityState: visibility,
    addEventListener: (type: string, fn: () => void) => { if (type === 'visibilitychange') listeners.push(fn); },
  };
  return { doc: doc as unknown as Document, setVisible: (v: 'visible' | 'hidden') => { doc.visibilityState = v; listeners.forEach(fn => fn()); } };
}

test('an open tab asks for a new version every 30 minutes and when it comes back into view', async () => {
  let checks = 0;
  let tick: (() => void) | null = null;
  let interval = 0;
  const { doc, setVisible } = fakeDoc('visible');
  watchForNewVersions({ update: async () => { checks++; } }, doc, (fn, ms) => { tick = fn; interval = ms; });
  assert.equal(interval, UPDATE_CHECK_INTERVAL_MS);
  assert.equal(UPDATE_CHECK_INTERVAL_MS, 30 * 60_000);

  tick!();
  await Promise.resolve();
  assert.equal(checks, 1, 'the timer checks');

  setVisible('hidden');
  tick!();
  await Promise.resolve();
  assert.equal(checks, 1, 'a hidden tab does not check');

  setVisible('visible');
  await Promise.resolve();
  assert.equal(checks, 2, 'coming back into view checks at once');
});

test('a failed check (offline, server busy) is ignored and no registration means no checks', async () => {
  const { doc } = fakeDoc('visible');
  let tick: (() => void) | null = null;
  watchForNewVersions({ update: async () => { throw new Error('offline'); } }, doc, fn => { tick = fn; });
  tick!();
  await new Promise(r => setImmediate(r));
  let scheduled = false;
  watchForNewVersions(undefined, doc, () => { scheduled = true; });
  assert.equal(scheduled, false);
});
