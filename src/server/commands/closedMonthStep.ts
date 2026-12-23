import type { StepPreview } from '../db/pg/sandboxReviewStore';
import { documentCurrency } from '../../lib/bookCurrency';
import { formatCurrency } from '../../lib/moneyFormat';
import { journalFieldsOf } from '../../lib/sandboxReviewContract';
import type { AnyCommandDefinition } from './types';

type Row = Record<string, unknown>;
const asRow = (value: unknown): Row | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
const words = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/** The document inside a command's input (`{ bill: … }`, `{ transaction: … }`), or the input itself. */
const documentIn = (input: unknown): Row => {
  const outer = asRow(input) ?? {};
  return Object.values(outer).map(asRow).find(row => row && Object.keys(row).some(key => /date$/i.test(key))) ?? outer;
};

/** The accounts a proposed entry names, so the caller can look up what they are called. */
export const closedMonthAccounts = (input: unknown): string[] =>
  [...new Set((journalFieldsOf(input)?.lines ?? []).map(line => line.accountId).filter(Boolean))];

/** What an outside assistant wanted in a closed month, written out from its own input: the action itself could not run. */
export function closedMonthPreview(command: AnyCommandDefinition, input: unknown, workspace: Row, accountNames: ReadonlyMap<string, string> = new Map()): StepPreview {
  const doc = documentIn(input);
  const amount = doc.amountCents;
  const lines = [
    words(doc.vendorName) || words(doc.customerName),
    words(doc.number) && `Number ${words(doc.number)}`,
    words(doc.description) || words(doc.memo) || words(doc.notes),
    typeof amount === 'number' && Number.isSafeInteger(amount) ? formatCurrency(amount, documentCurrency(doc, workspace)) : '',
  ].filter((line): line is string => Boolean(line));
  const date = [doc.date, doc.issueDate, doc.paymentDate, ...Object.entries(doc).filter(([key]) => /date$/i.test(key)).map(([, value]) => value)]
    .map(words).find(value => /^\d{4}-\d{2}-\d{2}/.test(value))?.slice(0, 10);
  const accounts = (journalFieldsOf(input)?.lines ?? []).map(({ accountId, amountCents, description }) => ({
    accountId, amountCents, ...(accountNames.has(accountId) ? { accountName: accountNames.get(accountId) } : {}), ...(description ? { description } : {}),
  }));
  return {
    title: command.describe.sentence.replace(/\.$/, ''), lines, effects: [], allocatedIds: {}, closedMonth: true,
    ...(date ? { effectiveDate: date } : {}), ...(accounts.length ? { accounts } : {}),
  } as StepPreview;
}
