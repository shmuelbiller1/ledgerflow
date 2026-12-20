import React, { useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { useUIStore } from '../../../stores/useUIStore';
import { useAuthStore } from '../../../stores/useAuthStore';

/** Handled by src/lib/layoutSync.ts */
export const LAYOUT_RESET_EVENT = 'ledgerflow:layout-reset';

/**
 * One step back to the default screen setup: the order of every button list, pinned pages,
 * bookmarks, dashboard widgets, hidden columns and chart kinds. Appearance (text size, theme) and
 * the books are not touched. The reset is saved to the profile, so other devices follow it.
 */
export default function ResetLayoutPanel({ reload = () => window.location.reload() }: { reload?: () => void }) {
  // the reset is carried out by the signed-in layout's sync; a guest has none (and nothing saved to an account)
  const signedIn = useAuthStore(s => Boolean(s.user) && !s.user?.isAnonymous && !s.isGuest);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = () => {
    if (busy) return;
    setBusy(true);
    // pins follow the person through report preferences, which saves this change itself
    useUIStore.setState({ pinnedPages: [] });
    // the signed-in layout's sync (src/lib/layoutSync.ts) clears the rest, saves it and reloads; an
    // event rather than an import keeps that code out of every page's preload list
    window.dispatchEvent(new CustomEvent(LAYOUT_RESET_EVENT, { detail: { reload } }));
  };
  return <section className="ledger-card space-y-3 p-6" aria-labelledby="reset-layout-title">
    <div className="flex items-center gap-3">
      <RotateCcw aria-hidden="true" size={20} className="text-[var(--brass-text)]" />
      <h2 id="reset-layout-title" className="text-xl font-bold text-[var(--text)]">Screen layout</h2>
    </div>
    <p className="text-sm text-[var(--muted)]">Your button order, pinned pages, bookmarks, dashboard widgets and column choices are saved to your account, so they are the same after you sign out or use another device.</p>
    {!signedIn
      ? <p className="text-sm text-[var(--muted)]">Sign in to save your layout to your account and to reset it.</p>
      : !confirming
      ? <button type="button" onClick={() => setConfirming(true)} className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">Reset layout to default</button>
      : <div role="alertdialog" aria-labelledby="reset-layout-confirm" className="space-y-3 rounded-lg border border-[var(--line)] p-4">
          <p id="reset-layout-confirm" className="text-sm">Put every button, pinned page, bookmark, dashboard widget and column back where it started? Your books and your text size and theme are not changed.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={confirm} disabled={busy} className="min-h-11 rounded-lg bg-[var(--neg)] px-4 text-sm font-semibold text-[var(--on-neg)] disabled:opacity-50">{busy ? 'Resetting…' : 'Reset layout'}</button>
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">Cancel</button>
          </div>
        </div>}
  </section>;
}
