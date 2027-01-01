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
const BANK_LINE_POLICY: FieldPolicy = {
  id: 'read', accountId: 'read', date: 'read', description: 'read', amountCents: 'read', currency: 'read', status: 'read',
  matchedTransactionId: 'read', matchedPaymentId: 'read', bankChange: 'read', source: 'read', createdAt: 'read', updatedAt: 'read', notes: 'read',
  bankCorrection: { read: { date: 'read', description: 'read', amountCents: 'read', currency: 'read' } },
};

/** What the books do by themselves with an entry or a bank line. */
const RULE_POLICY: FieldPolicy = {
  id: 'read', name: 'read', groupName: 'read', groupIsActive: 'read', isActive: 'read', priority: 'read', stopProcessingOnMatch: 'read', confidence: 'read', hitCount: 'read', lastTriggeredAt: 'read', createdAt: 'read', updatedAt: 'read',
  condition: { read: { vendor: 'read', project: 'read', category: 'read', descriptionContains: 'read', descriptionStartsWith: 'read', amountThreshold: 'read', exactAmount: 'read', minAmountCents: 'read', maxAmountCents: 'read', dateRange: { read: { start: 'read', end: 'read' } } } },
  action: { read: { type: 'read', targetAccountId: 'read', targetTransactionKind: 'read', bankAccountId: 'read', contactId: 'read', targetNodeId: 'read', targetProject: 'read', targetCategory: 'read', targetClass: 'read', targetLocation: 'read', targetTags: 'read', flagForReview: 'read', descriptionPrefix: 'read', descriptionSuffix: 'read', setNotes: 'read', addTags: 'read', removeTags: 'read', setAmountCents: 'read', deleteTransaction: 'read' } },
};
/** Hours: what for, how long and how far they are, and the rate kept on the entry. Never who worked them, nor a pay run. */
const TIME_POLICY: FieldPolicy = {
  id: 'read', date: 'read', minutes: 'read', description: 'read', customerId: 'read', projectId: 'read', activityId: 'read', billable: 'read', rateCents: 'read', status: 'read', invoiceId: 'read', createdAt: 'read', approvedAt: 'read',
};
/** Where an invoice or a bill is in the team's own steps. */
const STAGE_POLICY: FieldPolicy = { id: 'read', stage: 'read', record: { read: { type: 'read', id: 'read' } }, updatedAt: 'read' };
/** The lists only an outside assistant asks for; every other one goes by assistantFieldPolicy.ts. */
export const partnerPolicyOf = (collection: string): FieldPolicy | undefined =>
  (({ bankLines: BANK_LINE_POLICY, autoRules: RULE_POLICY, timeEntries: TIME_POLICY, recordStages: STAGE_POLICY }) as Record<string, FieldPolicy>)[collection];

const TYPED_TEXT = new Set(['descriptionContains', 'descriptionStartsWith', 'descriptionPrefix', 'descriptionSuffix', 'setNotes', 'description', 'memo', 'notes', 'note', 'reference', 'text', 'title', 'payee', 'label', 'message', 'terms', 'reason', 'comment', 'details', 'name', 'accountName', 'partyName', 'linkedParty', 'address', 'website']);
/** Name maps such as accountNames: every value is a typed name, whatever its key is. */
const TYPED_TEXT_MAPS = new Set(['accountNames']);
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
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, inner]) => [name, cutTypedText(inner, TYPED_TEXT_MAPS.has(key) ? 'name' : name)])) as T;
  return value;
}
