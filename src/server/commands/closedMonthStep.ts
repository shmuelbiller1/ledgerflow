import type { Firestore, Transaction } from '../db/firestore';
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

/** A record this one belongs to (`creditId`, `billId`…): its amount is in that record's currency. */
const OF_ANOTHER_RECORD = /^(?:credit|creditNote|vendorCredit|invoice|bill|payment|expense|document|estimate|loan|asset)Id$/;

/** The currency the change's amount is in, or null when only the action itself could tell: then no amount is shown. */
async function amountCurrency(db: Firestore, tx: Transaction, input: unknown, workspaceId: string, workspace: Row): Promise<string | null> {
  const doc = documentIn(input);
  if (words(doc.currency)) return words(doc.currency);
  const paid = Array.isArray(doc.allocations) ? doc.allocations.map(asRow) : [];
  if (!paid.length) return Object.keys(doc).some(key => OF_ANOTHER_RECORD.test(key) && words(doc[key])) ? null : documentCurrency(doc, workspace);
  // a payment is in the currency of the invoices or bills it pays (createPaymentInTransaction)
  const currencies = new Set<string | null>();
  for (const part of paid) {
    const id = words(part?.documentId);
    const data = id ? (await tx.get(db.collection(part?.documentType === 'bill' ? 'bills' : 'invoices').doc(id))).data() : undefined;
    currencies.add(data?.workspaceId === workspaceId ? documentCurrency(data, workspace) : null);
  }
  return currencies.size === 1 ? [...currencies][0] : null;
}

export interface ClosedMonthFacts { accountNames: ReadonlyMap<string, string>; currency: string | null }

/** What the books say about the records a change names: what its accounts are called, and what currency its amount is in. */
export async function closedMonthFacts(db: Firestore, tx: Transaction, input: unknown, workspaceId: string, workspace: Row): Promise<ClosedMonthFacts> {
  const accountNames = new Map<string, string>();
  for (const id of new Set((journalFieldsOf(input)?.lines ?? []).map(line => line.accountId).filter(Boolean))) {
    const account = (await tx.get(db.collection('chartAccounts').doc(id))).data();
    if (account?.workspaceId === workspaceId && typeof account.name === 'string') accountNames.set(id, account.name);
  }
  return { accountNames, currency: await amountCurrency(db, tx, input, workspaceId, workspace) };
}

/** What an outside assistant wanted in a closed month, written out from its own input: the action itself could not run. */
export function closedMonthPreview(command: AnyCommandDefinition, input: unknown, { accountNames, currency }: ClosedMonthFacts): StepPreview {
  const doc = documentIn(input);
  const amount = doc.amountCents;
  const lines = [
    words(doc.vendorName) || words(doc.customerName),
    words(doc.number) && `Number ${words(doc.number)}`,
    words(doc.description) || words(doc.memo) || words(doc.notes),
    currency && typeof amount === 'number' && Number.isSafeInteger(amount) ? formatCurrency(amount, currency) : '',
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
