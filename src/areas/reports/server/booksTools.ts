/**
 * Shared reads for the six explain-the-books tools of the connected-app surface (booksTools.ts).
 *
 * Each tool builds on the books’ own calculations so no figure in an answer can differ from the
 * report that owns it. This file only loads the rows the calculations read, builds the links the
 * answers hand back, and holds the one small helper the six answers use for text: a sentence in a
 * three-language triple, so a connected app can show it in the language the person chose. No figure
 * computed here is ever re-derived elsewhere.
 */
import type { Firestore } from '../../../server/db/firestore';
import type { ChartAccount, Transaction } from '../../../types';
import { recordHash, type RecordType } from '../../../lib/recordLinks';
import { getTrustedAppUrl } from '../../../server/utils/urlHelper';
import { addDaysYMD } from '../../../lib/calendarDate';
import { booksToolsRows } from '../../../locales/both/books-tools';

/** Everything the six tools need from the workspace the caller asked about. */
export interface BooksToolsContext {
  workspaceId: string;
  workspace: Record<string, unknown>;
  /** the books' currency, the caller guarantees it is set */
  currency: string;
}

export type ToolLocale = 'en' | 'he' | 'es';

/**
 * A row of the books-tools table, in the language the caller asked for: the note of an answer, or
 * the wording of one of the bank-line reasons. An ask for an unknown row falls back to the row's
 * own text, so a typo shows rather than an assertion failure.
 */
export function toolText(row: string, locale: ToolLocale = 'en'): string {
  const pair = (booksToolsRows as Record<string, { en: string; he: string; es: string }>)[row];
  if (!pair) return row;
  return pair[locale] ?? pair.en;
}

/** The address an answer hands back: a person must be able to open the record from the link alone. */
export function appUrl(): string {
  try {
    return getTrustedAppUrl();
  } catch {
    return '';
  }
}

export function recordLink(app: string, type: RecordType, id: string): string {
  return `${app}/#${recordHash({ type, id })}`;
}

/** The chart accounts of a workspace, loaded once per answer. */
export async function loadAccounts(db: Firestore, workspaceId: string): Promise<ChartAccount[]> {
  const snap = await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(doc => ({ id: doc.id, ...doc.data() }) as ChartAccount);
}

/**
 * The entries of one period, straight off the live books (the same query the reports run), with
 * the optional label scope left to the callers.
 */
export async function loadTransactions(db: Firestore, workspaceId: string, startDate?: string, endDate?: string): Promise<Transaction[]> {
  let query = db.collection('transactions').where('workspaceId', '==', workspaceId);
  if (startDate) query = query.where('date', '>=', startDate);
  if (endDate) query = query.where('date', '<', addDaysYMD(endDate, 1));
  const transactions: Transaction[] = [];
  const maybeStream = (query as unknown as { stream?: () => AsyncIterable<{ id: string; data: () => Record<string, unknown> }> }).stream;
  if (typeof maybeStream === 'function') {
    for await (const chunk of maybeStream.call(query)) {
      transactions.push({ ...chunk.data(), id: chunk.id } as Transaction);
    }
    return transactions;
  }
  const snap = await query.get();
  for (const doc of snap.docs) {
    transactions.push({ ...doc.data(), id: doc.id } as Transaction);
  }
  return transactions;
}

/** Every row of one collection of a workspace, uncapped. */
export async function loadRows<T>(db: Firestore, workspaceId: string, collection: string): Promise<T[]> {
  const snap = await db.collection(collection).where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(doc => ({ ...doc.data(), id: doc.id }) as T);
}
