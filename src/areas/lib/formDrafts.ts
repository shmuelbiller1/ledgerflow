/**
 * Forms kept in this browser while they have unsaved changes (EU-B3, EASY-6): one entry per person, books, form and
 * document. `useFormDraft` keeps and offers them; "Unfinished work" lists them. Nothing here is sent to the server.
 *
 * MA16: the key carries the signed-in person too. Two people share a browser; sign-out clears the whole
 * `lf_form_draft` family, but a session replaced without a sign-out (token expiry, another account signing in
 * on the same machine) must not be offered the previous person's typed work.
 */
import type { NewRecordType, RecordType } from './recordLinks';
import { UNFINISHED_EVENT } from './unfinishedWork';

export const DRAFT_PREFIX = 'lf_form_draft';
/** a kept draft older than this is not offered (and is removed) */
export const DRAFT_MAX_AGE_MS = 14 * 86_400_000;

type Kept = Record<string, unknown>;
interface FormInfo {
  /** what opens an empty form of this kind */
  create: NewRecordType;
  /** what the document is, for a draft of one that already exists */
  record?: RecordType;
  /** whom or what the draft is about, from the kept value */
  about: (value: Kept) => unknown;
}
const part = (value: Kept, name: string): Kept => (value[name] && typeof value[name] === 'object' ? value[name] as Kept : {});
const FORMS = {
  invoice: { create: 'invoice', record: 'invoice', about: v => part(v, 'invoice').customerName },
  'sale-receipt': { create: 'invoice', about: v => part(v, 'invoice').customerName },
  bill: { create: 'bill', record: 'bill', about: v => part(v, 'bill').vendorName },
  bills: { create: 'bills', about: v => (Array.isArray(v.rows) ? v.rows.find(row => row?.sent)?.sent.bill.vendorName : '') },
  'journal-entry': { create: 'journalEntry', about: v => v.description },
  estimate: { create: 'estimate', about: v => v.customerName || v.description },
  'purchase-order': { create: 'purchaseOrder', about: v => v.vendorName },
  'expense-claim': { create: 'expenseClaim', about: v => v.payeeName },
} satisfies Record<string, FormInfo>;
export type DraftForm = keyof typeof FORMS;

/** `uid` is appended when known, so drafts are per person; without a signed-in user the key is the browser-wide one. */
export const draftKey = (form: DraftForm, workspaceId: string, documentId?: string, uid?: string | null) =>
  `${DRAFT_PREFIX}:${workspaceId}:${form}:${documentId || 'new'}${uid ? `:${uid}` : ''}`;

export interface StoredDraft<T> { savedAt: number; value: T }

export function readFormDraft<T>(key: string, now = Date.now()): StoredDraft<T> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDraft<T>;
    if (!parsed || typeof parsed.savedAt !== 'number' || now - parsed.savedAt > DRAFT_MAX_AGE_MS) { localStorage.removeItem(key); return null; }
    return parsed;
  } catch {
    return null; // unreadable storage offers nothing; the form opens empty as before
  }
}

const listChanged = () => { window.dispatchEvent(new window.Event(UNFINISHED_EVENT)); };

export function writeFormDraft(key: string, value: unknown): boolean {
  try {
    const added = localStorage.getItem(key) === null;
    localStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), value }));
    if (added) listChanged(); // not on every letter: the list shows that there is a draft, not its text
    return true;
  } catch { return false; }
}

/** false when storage refused (then nothing was kept either) */
export function clearFormDraft(key: string): boolean {
  try {
    if (localStorage.getItem(key) !== null) { localStorage.removeItem(key); listChanged(); }
    return true;
  } catch { return false; }
}

export interface ListedDraft extends Omit<FormInfo, 'about'> { key: string; form: DraftForm; documentId?: string; about: string; savedAt: number }

/** The kept forms of this person in these books, newest first. */
export function listFormDrafts(uid: string | null | undefined, workspaceId: string | null | undefined): ListedDraft[] {
  if (!workspaceId) return [];
  const start = `${DRAFT_PREFIX}:${workspaceId}:`;
  const end = uid ? `:${uid}` : '';
  let keys: string[];
  try { keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) || ''); } catch { return []; }
  return keys.flatMap(key => {
    if (!key.startsWith(start) || !key.endsWith(end)) return [];
    const [form, documentId, ...more] = key.slice(start.length, key.length - end.length).split(':');
    // without a signed-in person, a key with one more part is somebody's own
    if (!Object.hasOwn(FORMS, form) || !documentId || more.length) return [];
    const kept = readFormDraft<Kept>(key);
    if (!kept?.value || typeof kept.value !== 'object') return [];
    const { about, ...info } = FORMS[form as DraftForm] as FormInfo;
    const subject = about(kept.value);
    return [{ ...info, key, form: form as DraftForm, ...(documentId === 'new' ? {} : { documentId }), about: typeof subject === 'string' ? subject.trim().slice(0, 60) : '', savedAt: kept.savedAt }];
  }).sort((a, b) => b.savedAt - a.savedAt);
}

/** "Continue" in the list already is the answer to "Continue your unsaved …?": the form that opens next does not ask again. */
let answered: { key: string; at: number } | null = null;
export const continueDraft = (key: string) => { answered = { key, at: Date.now() }; };
/** which form was asked for, without using the answer up */
export const continuing = (form: DraftForm) => Boolean(answered && Date.now() - answered.at < 60_000 && answered.key.split(':')[2] === form);
export function takeContinue(key: string): boolean {
  const yes = Boolean(answered && answered.key === key && Date.now() - answered.at < 60_000);
  if (yes) answered = null;
  return yes;
}

/** Whether a kept value still has the shape its form writes: these texts, and this list with at least the rows it had. */
export function keptWith(value: unknown, texts: string[], list: string): value is Kept {
  if (!value || typeof value !== 'object') return false;
  const kept = value as Kept;
  return texts.every(name => typeof kept[name] === 'string') && Array.isArray(kept[list]) && kept[list].every(row => Boolean(row) && typeof row === 'object');
}
