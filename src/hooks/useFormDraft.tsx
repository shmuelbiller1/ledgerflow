/**
 * EU-B3: never lose typed work. An open form is kept in this browser's storage (per person, form and workspace, and
 * per document when it already exists) while it has unsaved changes. Opening the same form again offers "Continue your
 * unsaved …?", and "Unfinished work" lists it (EASY-6); saving or discarding clears it. Storage that refuses (private
 * mode, full) only means nothing is kept — the form works as before.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { clearFormDraft, draftKey, readFormDraft, takeContinue, writeFormDraft, type DraftForm, type StoredDraft } from '../lib/formDrafts';
import { featureSearch } from '../locales/areas/featureSearch';
import { useArea } from '../locales/useArea';
import { useAuthStore } from '../stores/useAuthStore';
import { useUIStore } from '../stores/useUIStore';

/**
 * `value` is what to keep (only while `dirty`); `restore` puts a kept value back into the form.
 * Returns the offer to show (or null) and `clear()` for after a save or a discard.
 */
export function useFormDraft<T>(opts: { form: DraftForm; workspaceId?: string | null; documentId?: string; open: boolean; dirty: boolean; value: T; restore: (value: T) => void;
  /** a kept value this form can take back; one that is not (an older shape, a hand edit) is removed, never offered */
  valid: (value: unknown) => value is T }) {
  const { form, workspaceId, documentId, open, dirty, value, restore, valid } = opts;
  const t = useArea(featureSearch);
  const language = useUIStore(state => state.language);
  const uid = useAuthStore(state => state.user?.uid);
  const key = workspaceId ? draftKey(form, workspaceId, documentId, uid) : '';
  // what is typed belongs to the books and the person the form was opened for: a form still open after changing
  // company is not kept, or offered, in the other one
  const owner = open && key ? `${workspaceId}:${uid || ''}` : '';
  const [openedFor, setOpenedFor] = useState('');
  if (!open ? openedFor !== '' : openedFor === '' && owner !== '') setOpenedFor(owner);
  const own = !openedFor || openedFor === owner;
  const [offer, setOffer] = useState<StoredDraft<T> | null>(null);
  // the offer is made once per opening (adjusting state during render), before anything typed now is kept over it
  const [offeredFor, setOfferedFor] = useState('');
  const want = open && own && key ? key : '';
  if (offeredFor !== want) {
    setOfferedFor(want);
    const kept = want ? readFormDraft<T>(want) : null;
    if (kept && !valid(kept.value)) clearFormDraft(want);
    setOffer(kept && valid(kept.value) ? kept : null);
  }

  useEffect(() => {
    if (!want || !dirty || offer) return; // an open offer is not overwritten until it is answered
    writeFormDraft(want, value);
  }, [want, dirty, value, offer]);

  const clear = useCallback(() => { if (key && own) clearFormDraft(key); setOffer(null); }, [key, own]);
  const accept = useCallback(() => { if (offer) restore(offer.value); setOffer(null); }, [offer, restore]);
  const decline = useCallback(() => clear(), [clear]);
  // opened with "Continue" from the list of unfinished work: that was the answer
  useEffect(() => { if (offer && want && takeContinue(want)) void Promise.resolve().then(accept); }, [offer, want, accept]);

  const banner = offer ? (
    <div role="status" className="mx-4 mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-[var(--warn-line)] bg-[var(--warn-soft)] px-3 py-2 text-sm text-[var(--warn)]">
      <span className="flex-1">{t('draft.offer', { form: t(`draft.${form}`), time: new Date(offer.savedAt).toLocaleString(language) })}</span>
      <button type="button" onClick={accept} className="min-h-11 min-w-11 rounded border border-[var(--warn-line)] bg-[var(--panel)] px-2.5 py-1 font-semibold">{t('draft.continue')}</button>
      <button type="button" onClick={decline} className="min-h-11 min-w-11 rounded px-2.5 py-1 font-semibold underline">{t('draft.discard')}</button>
    </div>
  ) : null;

  return { banner, clear, hasOffer: Boolean(offer) };
}
