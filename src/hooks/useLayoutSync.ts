import { useEffect } from 'react';
import { doc, getDoc, getFirestore } from '../lib/db/firestore';
import { runNamedCommand } from '../lib/commandByName';
import { applyLayout, snapshotLayout } from '../lib/layoutPreferences';

/**
 * Keeps the person's screen setup on their profile, so it survives signing out and follows them to
 * another browser (src/lib/layoutPreferences.ts). On sign-in the saved setup is put back (the page
 * reloads once if anything changed, so every screen reads it); after that, changes are saved every
 * few seconds and once more on sign-out.
 */
const STAMP = 'lf_layout_synced_at';
const RELOADED = 'lf_layout_reloaded';
const EVERY_MS = 15_000;

let lastSaved: string | undefined;
let ready = false;

async function saveIfChanged(): Promise<void> {
  if (!ready) return;
  const values = snapshotLayout();
  const json = JSON.stringify(values);
  if (json === lastSaved) return;
  await runNamedCommand('user.preferences', { layoutPreferences: { values } });
  lastSaved = json;
}

/** Saves the setup now (after a reset), when the saved one has been loaded. */
export const saveLayoutNow = (): Promise<void> => saveIfChanged();

/** Saves the setup before sign-out; never blocks the sign-out for more than a couple of seconds. */
export async function flushLayout(): Promise<void> {
  try { await Promise.race([saveIfChanged(), new Promise(resolve => setTimeout(resolve, 2_000))]); }
  catch (err) { /* best-effort: sign-out must not wait on the layout */ console.warn('[layout] not saved before sign-out', err instanceof Error ? err.message : err); }
  finally { ready = false; lastSaved = undefined; }
}

export function useLayoutSync(uid: string | null | undefined, enabled: boolean): void {
  useEffect(() => {
    if (!uid || !enabled) return;
    let cancelled = false;
    ready = false;
    void (async () => {
      try {
        const snapshot = await getDoc(doc(getFirestore(), 'users', uid));
        if (cancelled) return;
        const saved = (snapshot.data() as { layoutPreferences?: { values?: Record<string, string>; updatedAt?: string } } | undefined)?.layoutPreferences;
        if (saved?.values && typeof saved.values === 'object') {
          let stamp: string | null = null;
          try { stamp = localStorage.getItem(STAMP); } catch { /* best-effort: storage blocked, the setup stays for this visit */ }
          if (saved.updatedAt && saved.updatedAt !== stamp) {
            const changed = applyLayout(saved.values);
            try { localStorage.setItem(STAMP, saved.updatedAt); } catch { /* best-effort: storage blocked, the setup stays for this visit */ }
            let reloaded = false;
            try { reloaded = sessionStorage.getItem(RELOADED) === saved.updatedAt; sessionStorage.setItem(RELOADED, saved.updatedAt); } catch { reloaded = true; }
            if (changed && !reloaded) { window.location.reload(); return; }
          }
          lastSaved = JSON.stringify(snapshotLayout());
        }
        ready = true;
        await saveIfChanged();
      } catch (err) {
        // best-effort: the profile could not be read: keep this browser's setup and do not overwrite the saved one
        console.warn('[layout] saved setup not loaded', err instanceof Error ? err.message : err);
      }
    })();
    const timer = window.setInterval(() => { saveIfChanged().catch(() => { /* best-effort: tried again on the next tick */ }); }, EVERY_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [uid, enabled]);
}
