/**
 * What an outside assistant sees of one record (docs/PLAN.md §21, #1470 E11).
 *
 * It starts from what Flo's own read tools return (people and parties by an allowlist, tax numbers, bank details, pay and
 * links left out) and goes one step further, because this answer leaves LedgerFlow: text a person or a bank typed can hold a
 * full account number, so long numbers in it are cut to their last four digits. A field that is cut cannot be filtered or
 * sorted on either, and search looks at the cut text: otherwise a hidden number could be guessed digit by digit.
 */
import type { FieldPolicy } from './assistantFieldPolicy';

/** A bank line: what the bank showed and what was done with it. */
export const BANK_LINE_POLICY: FieldPolicy = {
  id: 'read', accountId: 'read', date: 'read', description: 'read', amountCents: 'read', currency: 'read', status: 'read',
  matchedTransactionId: 'read', matchedPaymentId: 'read', bankChange: 'read', source: 'read', createdAt: 'read', updatedAt: 'read', notes: 'read',
  bankCorrection: { read: { date: 'read', description: 'read', amountCents: 'read', currency: 'read' } },
};

const TYPED_TEXT = new Set(['description', 'memo', 'notes', 'note', 'reference', 'text', 'title', 'payee', 'label', 'message', 'terms', 'reason', 'comment', 'details', 'name', 'address', 'website']);
/** Text fields that are cut, so they cannot be asked about by filter or order. Names stay: they are how a person finds a record. */
const NOT_ASKED = new Set([...TYPED_TEXT].filter(key => key !== 'name'));
export const isTypedText = (path: string) => path.split('.').some(key => NOT_ASKED.has(key));

const IBAN = /\b[A-Z]{2}\d{2}(?:[ -]?[A-Z0-9]{4}){2,7}(?:[ -]?[A-Z0-9]{1,3})?\b/gi;
/** nine digits in a row or more, a card written in fours, or a personal or company tax number */
const LONG_NUMBER = /\d{9,}|\b\d{4}(?:[ -]\d{4}){2,3}(?:[ -]\d{1,4})?\b|\b\d{3}-\d{2}-\d{4}\b|\b\d{2}-\d{7}\b/g;
const lastFour = (found: string) => `…${found.replace(/[^A-Za-z0-9]/g, '').slice(-4)}`;

export function cutLongNumbers(text: string): string {
  return text
    .replace(IBAN, found => (found.replace(/\D/g, '').length >= 8 ? lastFour(found) : found))
    .replace(LONG_NUMBER, lastFour);
}

/** Every typed text in a record, at any depth, with its long numbers cut. */
export function cutTypedText<T>(value: T, key = ''): T {
  if (typeof value === 'string') return (TYPED_TEXT.has(key) ? cutLongNumbers(value) : value) as T;
  if (Array.isArray(value)) return value.map(item => cutTypedText(item, key)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, cutTypedText(inner, name)])) as T;
  return value;
}
