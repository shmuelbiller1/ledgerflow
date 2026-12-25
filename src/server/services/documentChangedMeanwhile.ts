import { changedJournalInputs, DOCUMENT_JOURNAL_INPUTS } from '../../services/ledgerPost/documentPostingInputs';
import { isUpdatedAtMismatch } from '../../lib/recordVersion';
import { canonicalJson } from '../../lib/auditHashChain';
import { UNPOSTED_DOCUMENT_STATUSES } from './billSourceGuard';
import { HttpError } from '../auth/requestUser';

type Stored = Record<string, unknown> | undefined;

/** A posting field compared by value: key order, and null against absent, are not changes. */
export function postingFieldValue(value: unknown): string {
  return canonicalJson(JSON.parse(JSON.stringify(value ?? null), (_key, v) => (v === null ? undefined : v)));
}
export const samePostingValue = (a: unknown, b: unknown): boolean => postingFieldValue(a) === postingFieldValue(b);

/** Whom it is with, and what a credit takes back: they decide its entries too, beside the amounts and the day. */
const ALSO = ['customerId', 'vendorId', 'invoiceId', 'billId', 'accountId', 'returnedGoods'];
/** Draft, void and the like each count as themselves; every status with entries is one: a payment meanwhile changes no entry of the document. */
const standing = (stored: Record<string, unknown>): string => {
  const status = String(stored.status ?? '');
  return UNPOSTED_DOCUMENT_STATUSES.has(status) ? status : 'posted';
};

function differ(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  // `a` with every field named, so that one that is gone counts as changed too
  const named = Object.fromEntries(DOCUMENT_JOURNAL_INPUTS.map(path => [path.split('.')[0], a[path.split('.')[0]]]));
  return standing(a) !== standing(b) || changedJournalInputs(named, b, samePostingValue).length > 0 || ALSO.some(key => !samePostingValue(a[key], b[key]));
}

/**
 * Whether somebody else saved this document between the moment its entries were worked out (`read`) and the moment they are
 * written (`now`). The entries would then be those of another version: a draft one person sends while another is still
 * changing it was booked at the old amount, or booked and a draft again (#1659).
 * Two people making the same document at once: the ledger commit itself tells a repeat of the same posting from another one.
 */
export function documentChangedMeanwhile(read: Stored, now: Stored, written: Record<string, unknown>): boolean {
  if (read && now) return differ(read, now);
  if (read) return true; // removed meanwhile
  return Boolean(now) && differ(written, now!) && !(standing(written) === 'posted' && standing(now!) === 'posted');
}

const partsOf = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? value as Record<string, unknown> : {});
/** An empty box is a field that was never filled in. */
const filled = (value: unknown): unknown => (value === '' ? null : value);

/**
 * The fields of a whole-form save that somebody else changed after the form was opened, and that the save would put back or
 * overwrite. `opened` is the document as the form showed it, with its `updatedAt`. A field both people set to the same thing is
 * no conflict, nor is a change of something the form does not send (a payment, a reminder that went out); so nobody is stopped
 * without a reason. A caller that sends no `opened` is not checked, as before.
 */
export function changedSinceOpened(opened: Stored, now: Stored, written: Record<string, unknown>, metadata: 'merged' | 'replaced' = 'merged'): string[] {
  if (!opened || !now || !isUpdatedAtMismatch(opened.updatedAt, now.updatedAt)) return [];
  const lost = (was: Record<string, unknown>, is: Record<string, unknown>, save: Record<string, unknown>, keys: string[]) =>
    keys.filter(key => !samePostingValue(filled(was[key]), filled(is[key])) && !samePostingValue(filled(save[key]), filled(is[key])));
  if (metadata === 'replaced') return lost(opened, now, written, Object.keys(written));
  const meta = (row: Record<string, unknown>) => partsOf(row.metadata);
  return [
    ...lost(opened, now, written, Object.keys(written).filter(key => key !== 'updatedAt' && key !== 'metadata')),
    // the save merges its metadata into what is saved, so only the parts it names can be lost
    ...lost(meta(opened), meta(now), meta(written), Object.keys(meta(written))).map(key => `metadata.${key}`),
  ];
}

/**
 * The same for the records that are not documents: a customer, an item, a purchase order, a quote. Two people who put goods
 * received on one purchase order each send the whole list, and the second list does not know the first delivery.
 * `opened` is the record as the screen showed it, at least the fields the save sends, with its `updatedAt`.
 */
export function refuseIfChangedSinceOpened(opened: Stored, now: Stored, written: Record<string, unknown>, metadata: 'merged' | 'replaced' = 'merged'): void {
  if (changedSinceOpened(opened, now, written, metadata).length === 0) return;
  throw changedAfterOpenedError();
}
export const changedAfterOpenedError = () =>
  Object.assign(new HttpError('Somebody changed this after you opened it, so nothing was saved. Close it, open it again to see their change, and then make yours.', 409), { code: 'CONFLICT' });
/** The refusal above, for the description of a command that takes `opened`. */
export const CHANGED_SINCE_OPENED = { code: 'CONFLICT', when: 'Somebody saved one of these fields after `opened` was read, and this save would put it back.', next: 'Read the record again and send the change on top of it.' } as const;
