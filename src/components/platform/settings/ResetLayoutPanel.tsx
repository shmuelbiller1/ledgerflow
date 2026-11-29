import React, { useState } from 'react';
import { toast } from 'sonner';
import { RotateCcw } from 'lucide-react';
import { resetLayout } from '../../../lib/layoutPreferences';
import { saveLayoutNow } from '../../../hooks/useLayoutSync';

/**
 * One step back to the default screen setup: the order of every button list, pinned pages,
 * bookmarks, dashboard widgets, hidden columns and chart kinds. Appearance (text size, theme) and
 * the books are not touched. The reset is saved to the profile, so other devices follow it.
 */
export default function ResetLayoutPanel({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    resetLayout();
    try { await saveLayoutNow(); }
    catch { toast.error('Reset on this device. It could not be saved to your account yet; it will be tried again.'); }
    reload();
  };
  return <section className="ledger-card space-y-3 p-6" aria-labelledby="reset-layout-title">
    <div className="flex items-center gap-3">
      <RotateCcw aria-hidden="true" size={20} className="text-[var(--brass)]" />
      <h2 id="reset-layout-title" className="text-xl font-bold text-[var(--text)]">Screen layout</h2>
    </div>
    <p className="text-sm text-[var(--muted)]">Your button order, pinned pages, bookmarks, dashboard widgets and column choices are saved to your account, so they are the same after you sign out or use another device.</p>
    {!confirming
      ? <button type="button" onClick={() => setConfirming(true)} className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">Reset layout to default</button>
      : <div role="alertdialog" aria-labelledby="reset-layout-confirm" className="space-y-3 rounded-lg border border-[var(--line)] p-4">
          <p id="reset-layout-confirm" className="text-sm">Put every button, pinned page, bookmark, dashboard widget and column back where it started? Your books and your text size and theme are not changed.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void confirm()} disabled={busy} className="min-h-11 rounded-lg bg-red-600 px-4 text-sm font-semibold text-white disabled:opacity-50">{busy ? 'Resetting…' : 'Reset layout'}</button>
            <button type="button" onClick={() => setConfirming(false)} disabled={busy} className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">Cancel</button>
          </div>
        </div>}
  </section>;
}
