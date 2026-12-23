/**
 * EU-B5: undo instead of "Are you sure?". A reversible change (archive, restore, categorise, set a label…) is made
 * at once; when it saved, "Done · Undo" shows for ten seconds and Undo saves the exact previous value back.
 * Confirmations stay for void and delete.
 */
import { toast } from 'sonner';
import { tradeWords } from '../locales/areas/trade-words';

export const UNDO_MS = 10_000;

export async function changeWithUndo<V>(opts: {
  /** what the screen says when it is done, e.g. `"Acme" archived` */
  done: string;
  /** what it says after Undo */
  undone: string;
  before: V;
  after: V;
  /** saves a value; false (or a throw) means it was not saved and the save already said why */
  save: (value: V) => Promise<boolean>;
}): Promise<boolean> {
  const { done, undone, before, after } = opts;
  // a save that throws has already shown why (handleFirestoreError); here it only means "not saved"
  const save = (value: V) => opts.save(value).catch(() => false);
  if (!(await save(after))) return false;
  toast.success(done, {
    duration: UNDO_MS,
    action: { label: tradeWords.t('projectUndo.undo'), onClick: () => { void save(before).then(ok => { if (ok) toast.success(undone); }); } },
  });
  return true;
}
