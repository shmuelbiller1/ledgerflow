import { useEffect } from 'react';
import { applyLayout, belongsTo, coversKey, editedSince, isSyncedKey, resetLayout, snapshotLayout, takeSavedWork } from './layoutPreferences';
import { useSavedViewsStore } from '../stores/useSavedViewsStore';
import { runNamedCommand } from './commandByName';
import { hasUnsavedDocumentWork } from './pwaUpdateManager';
import { doc, getDoc } from './db/firestore';
import { db } from '../firebase';

const LAYOUT_RESET_EVENT = 'ledgerflow:layout-reset';

/**
 * Keeps the person's screen setup on their profile, so it survives signing out and follows them to
 * another browser (src/lib/layoutPreferences.ts). On sign-in the saved setup is put back (the page
 * reloads once if anything changed, so every screen reads it); after that, changes are saved every
 * few seconds and when the page is hidden or closed.

 * It is mounted by the signed-in layout (RootLayout), so none of it is in the first screen's bundle.
 */
const stampKey = (uid: string) => `lf_layout_synced_at:${uid}`;
const RELOADED = 'lf_layout_reloaded';
/** Set by a reset until it reaches the profile: the next load saves this browser's setup instead of restoring the old one */
/** Per person, so one account's unsaved reset never overrides another's saved layout */
const resetPendingKey = (uid: string) => `lf_layout_reset_pending:${uid}`;
/** What this browser last saved to the profile; a local setup that differs from it holds edits not yet saved */
const savedCopyKey = (uid: string) => `lf_layout_saved_copy:${uid}`;
/** The account whose setup this browser last held; unscoped keys (theme, speed dials) are shared by every account here */
const OWNER = 'lf_layout_owner';
// short, because the sign-out itself does not wait for a save (that would grow the first screen's bundle)
const EVERY_MS = 3_000;

let uidNow: string | undefined;
let lastSaved: string | undefined;
let ready = false;
let loading = false;

const readLocal = (key: string): string | null => { try { return localStorage.getItem(key); } catch { return null; } };
const writeLocal = (key: string, value: string | null) => {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value); }
  catch { /* best-effort: storage blocked, the setup stays for this visit */ }
};

/** Saves run one after another, so an older snapshot can never land after a newer one (a reset above all). */
let saving: Promise<void> = Promise.resolve();
function saveIfChanged(): Promise<void> {
  const next = saving.catch(() => undefined).then(saveNow);
  saving = next;
  return next;
}

async function saveNow(): Promise<void> {
  if (!ready || !uidNow) return;
  const values = snapshotLayout(uidNow);
  // storage that cannot be read is not an empty layout: never save it over the profile
  if (!values) return;
  const json = JSON.stringify(values);
  if (json === lastSaved) return;
  const owner = uidNow;
  await runNamedCommand('user.preferences', { layoutPreferences: { values } });
  // the account changed while this was saving: its answer says nothing about the new account's state
  if (uidNow !== owner) return;
  lastSaved = json;
  if (uidNow) { writeLocal(savedCopyKey(uidNow), json); writeLocal(OWNER, uidNow); }
  // the reset is done only when what was saved is still what this browser holds
  if (uidNow && JSON.stringify(snapshotLayout(uidNow)) === json) writeLocal(resetPendingKey(uidNow), null);
}

/** Settings → Appearance → Reset layout: clear, save to the profile, reload. */
async function onReset(event: Event): Promise<void> {
  const reload = (event as CustomEvent<{ reload?: () => void }>).detail?.reload ?? (() => window.location.reload());
  // kept until the reset reaches the profile, so a reload or a failed save cannot bring the old setup back
  if (!uidNow) return;
  writeLocal(resetPendingKey(uidNow), '1');
  resetLayout(uidNow);
  try { await saveIfChanged(); }
  catch (err) { /* best-effort: the reset is kept here (resetPendingKey) and saved on the next load */ console.warn('[layout] reset not saved yet', err instanceof Error ? err.message : err); }
  // pins are saved by report preferences on their own; give that a moment before the reload
  await new Promise(resolve => setTimeout(resolve, 1_000));
  reload();
}
const handleReset = (event: Event) => { void onReset(event); };

/** True when this browser changed its setup after its last save (and that change never reached the profile) */
function hasUnsavedEdits(uid: string, before: string): boolean {
  const now = JSON.stringify(snapshotLayout(uid));
  // changed while the profile was being read
  if (now !== before) return true;
  // another account used this browser last: what is here is theirs, not this person's edits
  if (readLocal(OWNER) !== uid) return false;
  const copy = readLocal(savedCopyKey(uid));
  return copy !== null && editedSince(copy, snapshotLayout(uid) ?? {}, uid);
}

/** Reads the saved setup once; true when saving may start. A failed read is tried again on the next tick. */
async function load(uid: string, isCancelled: () => boolean): Promise<void> {
  if (loading) return;
  loading = true;
  try {
    // taken before the read, so a change made while it is pending counts as this person's edit
    const before = JSON.stringify(snapshotLayout(uid));
    const profile = (await getDoc(doc(db, 'users', uid))).data();
    if (isCancelled()) return;
    const saved = (profile as { layoutPreferences?: { values?: Record<string, string>; updatedAt?: string } } | undefined)?.layoutPreferences;
    // a reset that has not reached the profile yet wins over the copy saved before it
    const values = saved?.values && typeof saved.values === 'object' ? saved.values : undefined;
    if (saved && values && readLocal(resetPendingKey(uid)) === null && !hasUnsavedEdits(uid, before)) {
      // a new saved copy, or another account held this browser last: put this person's setup back
      if (saved.updatedAt && (saved.updatedAt !== readLocal(stampKey(uid)) || readLocal(OWNER) !== uid)) {
        const changed = applyLayout(values, uid);
        writeLocal(stampKey(uid), saved.updatedAt);
        writeLocal(savedCopyKey(uid), JSON.stringify(snapshotLayout(uid)));
        writeLocal(OWNER, uid);
        let reloaded = true;
        try { reloaded = sessionStorage.getItem(RELOADED) === saved.updatedAt; sessionStorage.setItem(RELOADED, saved.updatedAt); }
        catch { /* best-effort: without session storage, never reload */ }
        // never reload over a form with unsaved work; the restored setup shows on the next load instead
        if (changed && !reloaded && !hasUnsavedDocumentWork()) { window.location.reload(); return; }
      }
      // what the profile holds, so a local change that never reached it is still sent
      lastSaved = JSON.stringify(Object.fromEntries(Object.entries(values).filter(([k]) => isSyncedKey(k) && belongsTo(k, uid)).sort(([a], [b]) => a.localeCompare(b))));
    } else if (values) takeSavedWork(values, uid);
    // the views are held in memory: what was just put back is what the next change must build on
    useSavedViewsStore.getState().loadViewsForWorkspace();
    writeLocal(coversKey(uid), '1');
    ready = true;
    await saveIfChanged();
  } finally { loading = false; }
}

/** Starts keeping `uid`'s setup in sync; returns the function that stops it. */
export function startLayoutSync(uid: string): () => void {
  let cancelled = false;
  uidNow = uid; ready = false; lastSaved = undefined;
  const tick = () => {
    const work = ready ? saveIfChanged() : load(uid, () => cancelled);
    // best-effort: a failed read or save is tried again on the next tick
    work.catch(err => console.warn('[layout] sync will retry', err instanceof Error ? err.message : err));
  };
  tick();
  const timer = window.setInterval(tick, EVERY_MS);
  const onHide = () => { if (ready) tick(); };
  window.addEventListener('pagehide', onHide);
  window.addEventListener(LAYOUT_RESET_EVENT, handleReset);
  return () => { cancelled = true; window.clearInterval(timer); window.removeEventListener('pagehide', onHide); window.removeEventListener(LAYOUT_RESET_EVENT, handleReset); ready = false; lastSaved = undefined; uidNow = undefined; };
}

/** Mounted in the signed-in layout: keeps this person's screen setup on their profile. */
export function useLayoutSync(uid: string | null | undefined): void {
  useEffect(() => (uid ? startLayoutSync(uid) : undefined), [uid]);
}
