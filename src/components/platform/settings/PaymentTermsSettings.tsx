import React, { useId, useState } from 'react';
import { toast } from 'sonner';
import { X } from 'lucide-react';
import { saveWorkspaceSettings } from '../../../lib/workspaceSettingsSave';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import InlineEdit from '../../ui/InlineEdit';
import { MAX_TERM_DAYS, STANDARD_TERM_DAYS, normalizeTermDays } from '../../../lib/paymentTerms';

/**
 * CC-08: the workspace's own payment terms (Net N days), offered on invoices next to Due on Receipt
 * and the standard Net 15 / 30 / 60. Owners and accountants change the list; others read it.
 * Removing a term never changes an invoice that already uses it.
 */
export function PaymentTermsSettings() {
  const id = useId();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const saved = normalizeTermDays(useAuthStore(s => s.getCurrentWorkspace()?.paymentTermDays));
  const role = useCurrentRole();
  const canEdit = role === 'owner' || role === 'accountant';
  const [draft, setDraft] = useState('');
  const [saving, setSaving] = useState(false);

  const draftDays = Number(draft);
  const draftValid = draft.trim() !== '' && Number.isInteger(draftDays) && draftDays >= 1 && draftDays <= MAX_TERM_DAYS;
  const draftKnown = draftValid && (STANDARD_TERM_DAYS.includes(draftDays) || saved.includes(draftDays));

  // one save at a time; the reply is ignored after a sign-out or account switch. A refusal rejects,
  // so an in-place change (InlineEdit) reopens with what was typed.
  const save = async (next: number[], done: string, onSaved?: () => void): Promise<void> => {
    if (!workspaceId || saving || !canEdit) return;
    setSaving(true);
    const startedBy = useAuthStore.getState().user?.uid;
    const paymentTermDays = normalizeTermDays(next);
    try {
      await saveWorkspaceSettings(workspaceId, { paymentTermDays });
      const now = useAuthStore.getState();
      if (now.user?.uid !== startedBy) return;
      now.setWorkspaces(now.workspaces.map(w => (w.id === workspaceId ? { ...w, paymentTermDays } : w)));
      onSaved?.();
      toast.success(done);
    } catch (err) {
      console.error('[Settings] Failed to save payment terms:', err);
      throw new Error('Payment terms could not be saved (owners and accountants can change them).', { cause: err });
    } finally {
      setSaving(false);
    }
  };

  /** I-22: a term's days typed in place; refused when out of range or already offered. */
  const daysProblem = (from: number, next: unknown): string | null => {
    const days = Number(next);
    if (!Number.isInteger(days) || days < 1 || days > MAX_TERM_DAYS) return `Enter a whole number of days from 1 to ${MAX_TERM_DAYS}.`;
    if (days !== from && (STANDARD_TERM_DAYS.includes(days) || saved.includes(days))) return `Net ${days} is already offered.`;
    return null;
  };

  const add = (e: React.FormEvent): void => {
    e.preventDefault();
    if (!draftValid || draftKnown) return;
    save([...saved, draftDays], `Net ${draftDays} added`, () => setDraft('')).catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err)));
  };

  return (
    <div className="p-5 bg-[var(--panel)] border border-[var(--line)] rounded-xl space-y-3 md:col-span-2">
      <h3 className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">Payment terms</h3>
      <p className="text-xs text-[var(--muted)]">
        Invoices always offer Due on Receipt, Net 15, Net 30 and Net 60. Add your own (for example Net 7 or Net 90), or click one to change its days; the due date is the invoice date plus that many days. Removing one does not change invoices that already use it.
      </p>
      <ul className="flex flex-wrap gap-2" aria-label="Your payment terms">
        {saved.length === 0 && <li className="text-xs text-[var(--muted)]">No terms of your own yet.</li>}
        {saved.map(d => (
          <li key={d} className="flex items-center gap-1 px-3 py-1 rounded-full border border-[var(--line)] text-sm text-[var(--text)]">
            <InlineEdit
              kind="number"
              value={d}
              display={`Net ${d}`}
              label={`Days of Net ${d}`}
              canEdit={canEdit && !saving}
              validate={next => daysProblem(d, next)}
              onSave={next => save(saved.map(x => (x === d ? Number(next) : x)), `Net ${d} is now Net ${Number(next)}`)}
            />
            {canEdit && (
              <button
                type="button"
                disabled={saving}
                aria-label={`Remove Net ${d}`}
                onClick={() => { save(saved.filter(x => x !== d), `Net ${d} removed`).catch((err: unknown) => toast.error(err instanceof Error ? err.message : String(err))); }}
                className="min-h-11 min-w-11 flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)]"
              >
                <X aria-hidden="true" className="w-3.5 h-3.5" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {canEdit ? (
        <form onSubmit={add} className="flex flex-wrap items-end gap-2">
          <div className="space-y-1">
            <label htmlFor={`${id}-days`} className="text-xs text-[var(--muted)]">Days</label>
            <input
              id={`${id}-days`}
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_TERM_DAYS}
              step={1}
              value={draft}
              onChange={e => setDraft(e.target.value)}
              aria-describedby={`${id}-hint`}
              className="input-field w-28 bg-[var(--surface)] text-[var(--text)] text-sm p-2.5 rounded-lg border border-[var(--line)]"
            />
          </div>
          <button
            type="submit"
            disabled={saving || !draftValid || draftKnown}
            aria-busy={saving}
            className="min-h-11 px-4 rounded-lg border border-[var(--line)] text-sm font-medium text-[var(--text)] disabled:opacity-50"
          >
            Add term
          </button>
          <p id={`${id}-hint`} className="w-full text-xs text-[var(--muted)]" role={draft && (!draftValid || draftKnown) ? 'status' : undefined}>
            {draft && !draftValid ? `Enter a whole number of days from 1 to ${MAX_TERM_DAYS}.` : draftKnown ? `Net ${draftDays} is already offered.` : 'A whole number of days from 1 to 365.'}
          </p>
        </form>
      ) : (
        <p className="text-xs text-[var(--muted)]">Owners and accountants can change these.</p>
      )}
    </div>
  );
}
