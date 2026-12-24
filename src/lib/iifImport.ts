/**
 * E-29: QuickBooks Desktop **IIF** (Intuit Interchange Format) → the existing validated record-import
 * tables (Settings → Import data). Lists: accounts, customers, vendors, items, and the classes of
 * the books' Class label — a class is a label, never a list record (the QBO/Xero label import wires it the same way).
 *
 * IIF is tab-separated. A line beginning with `!` is a section: `!ACCNT` followed by the column names
 * of that section, then one row per record starting with the same word. QuickBooks also writes
 * transaction sections (`!TRNS` / `!SPL` / `!ENDTRNS`) — journals, invoices, bills, payments.
 *
 * Transactions are read too — as structured groups, so the screen can review them before posting
 * (E-54, `parseIifTransactions` in src/lib/iifTransactions.ts). An unbalanced group or one whose cells
 * cannot be read is refused with its line numbers; nothing is posted by a list reader.
 *
 * Nothing here guesses: an account with an unrecognised QuickBooks type is reported with its line
 * number instead of being given a type, a row without a name is reported, and a section whose header
 * never appeared is reported.
 */
import type { ImportKind } from './recordImport';
import { parseIifTransactions, type IifTransactionGroup } from './iifTransactions';

export type IifKind = ImportKind;

/**
 * One class the file carries, read from its !CLASS section. The name is the class's NAME cell,
 * never a guess; the parent and description cells are kept when the file carries those columns.
 */
export interface IifClass {
  /** 1-based line number of the CLASS row in the file. */
  row: number;
  /** the CLASS row's NAME cell (never empty — a row with no NAME is skipped). */
  name: string;
  /** the class it sits under: the PARENT cell, else the start of its own name when the file has that class; '' for neither. */
  parent: string;
  /** the CLASS row's DESCRIPTION cell ('' when the file carries no such column or the cell is empty). */
  description: string;
}

export interface IifReadResult {
  /** Ready-to-import tables, one per kind: a header row plus records, in the app's own column names. */
  tables: Record<IifKind, string[][]>;
  counts: Record<IifKind, number>;
  /**
   * The class rows of the file's !CLASS section, in file order. Classes are the books' Class label:
   * each entry is one value, with its parent when the file names one.
   */
  classes: IifClass[];
  /**
   * The transaction groups the file carries: every TRNS/SPL/ENDTRNS block, read with its line
   * numbers. `transactionsRefused` is the number of those that are refused (unbalanced or unreadable).
   */
  transactions: IifTransactionGroup[];
  /** How many transaction groups are refused (they are refused with their line numbers inside `transactions`). */
  transactionsRefused: number;
  /** Rows and sections that could not be read, with the file line number and the reason. */
  skipped: Array<{ line: number; type: string; reason: string }>;
  /** Section words this reader does not import (e.g. `!BUD`), reported once each. */
  unknownSections: string[];
}

export const IIF_HEADERS: Record<IifKind, string[]> = {
  accounts: ['Name', 'Code', 'Type', 'Category', 'Subtype', 'Description', 'Currency'],
  customers: ['Name', 'Email', 'Phone', 'Address', 'Currency', 'Notes', 'Payment terms'],
  vendors: ['Name', 'Email', 'Phone', 'Address', 'Category'],
  items: ['Name', 'SKU', 'Description', 'Sale price', 'Cost', 'Quantity on hand', 'Category'],
};

/**
 * QuickBooks Desktop account type codes → words the shared `parseAccountType` recognises.
 * A code that is not here is refused per row, never guessed.
 */
const ACCOUNT_TYPES: Record<string, string> = {
  BANK: 'Bank',
  AR: 'Accounts Receivable',
  AP: 'Accounts Payable',
  OCASSET: 'Other Current Asset',
  FIXASSET: 'Fixed Asset',
  OASSET: 'Other Asset',
  CCARD: 'Credit Card',
  OCLIAB: 'Other Current Liability',
  LTLIAB: 'Long Term Liability',
  EQUITY: 'Equity',
  INCOME: 'Income',
  COGS: 'Cost of Goods Sold',
  EXPENSE: 'Expense',
  OTHINCOME: 'Other Income',
  OTHEXPENSE: 'Other Expense',
  // Short codes QuickBooks Desktop writes in its own exports and Intuit's IIF Import Kit examples.
  INC: 'Income',
  EXP: 'Expense',
  EXINC: 'Other Income',
  EXEXP: 'Other Expense',
  OTHEXP: 'Other Expense',
  OTHINC: 'Other Income',
};

const SECTION_KIND: Record<string, IifKind> = { ACCNT: 'accounts', CUST: 'customers', VEND: 'vendors', ITEM: 'items', INVITEM: 'items' };
// QuickBooks names the item list INVITEM; ITEM is accepted for files from older LedgerFlow exports.
const TRANSACTION_SECTIONS = new Set(['TRNS', 'SPL', 'ENDTRNS']);

const clean = (value: string | undefined): string => String(value ?? '').replace(/^"|"$/g, '').trim();

/** One IIF line → its cells, tab-separated (QuickBooks does not quote; a stray quote is trimmed). */
const cells = (line: string): string[] => line.split('\t');

/**
 * Turns an uploaded IIF file's bytes into text. QuickBooks Desktop writes Windows-1252
 * ("Café" is the single byte E9), which a UTF-8 read turns into "Caf\uFFFD"; other tools write UTF-8.
 * Valid UTF-8 is read as UTF-8; anything else is read as Windows-1252, so no name is garbled.
 */
export function decodeIifBytes(bytes: ArrayBuffer | Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/**
 * Reads an IIF file into import tables.
 * `currency` is the currency the file's amounts are in (the books' own currency in the app); there is
 * no default because the IIF format does not declare one — the caller must say.
 * Throws only when the file is not IIF at all; everything else is reported in `skipped`.
 */
export function readIif(content: string, currency: string): IifReadResult {
  if (!content.trim()) throw new Error('The file is empty.');
  const lines = content.split(/\r?\n/);
  const tables: Record<IifKind, string[][]> = {
    accounts: [IIF_HEADERS.accounts],
    customers: [IIF_HEADERS.customers],
    vendors: [IIF_HEADERS.vendors],
    items: [IIF_HEADERS.items],
  };
  const headers = new Map<string, string[]>();
  const skipped: IifReadResult['skipped'] = [];
  const unknownSections: string[] = [];
  const classes: IifClass[] = [];
  let sawHeader = false;
  let sawTransactionSection = false;

  const transactions = parseIifTransactions(content, currency);
  const transactionsRefused = transactions.filter(group => group.issues.length > 0).length;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    const parts = cells(line);
    const type = clean(parts[0]).toUpperCase();
    const lineNumber = index + 1;

    if (type === '!HDR' || type === 'HDR') { sawHeader = true; continue; }

    // QuickBooks writes one record per transaction line: `TRNS` for the header, `SPL` for each split.
    // Transaction blocks are read by parseIifTransactions (see the file header), not by this loop,
    // which is the lists reader.
    // Transaction blocks — headers and records — are read by parseIifTransactions, not this loop.
    if (TRANSACTION_SECTIONS.has(type.replace(/^!/, ''))) { sawTransactionSection = true; continue; }

    if (type.startsWith('!')) {
      const name = type.slice(1);
      if (SECTION_KIND[name] || name === 'CLASS') {
        // The section's own column names follow the section word; keep them for the data rows.
        headers.set(name, parts.slice(1).map(cell => clean(cell).toUpperCase()));
      } else if (!unknownSections.includes(type) && name !== 'HDR') {
        unknownSections.push(type);
      }
      continue;
    }

    // The CLASS section is a list too, but a class is the books' Class label, not an import record.
    if (type === 'CLASS') {
      const classHeader = headers.get('CLASS');
      if (!classHeader) {
        skipped.push({ line: lineNumber, type, reason: `this CLASS row comes before its !CLASS column header, so its fields cannot be read.` });
        continue;
      }
      const value = (name: string): string => {
        const position = classHeader.indexOf(name);
        return position < 0 ? '' : clean(parts[position + 1]);
      };
      const className = value('NAME');
      if (!className) {
        skipped.push({ line: lineNumber, type, reason: `a CLASS row with no NAME was skipped; nothing could be identified to import.` });
        continue;
      }
      if (value('HIDDEN').toUpperCase() === 'Y') {
        skipped.push({ line: lineNumber, type, reason: `the class "${className}" is hidden in QuickBooks, so it is not added.` });
        continue;
      }
      classes.push({ row: lineNumber, name: className, parent: value('PARENT'), description: value('DESC') || value('DESCRIPTION') });
      continue;
    }

    const kind = SECTION_KIND[type];
    if (!kind) {
      // A data row of a section we do not import (a budget…): reported, not imported.
      if (type && !unknownSections.includes(type)) unknownSections.push(type);
      continue;
    }
    const header = headers.get(type);
    if (!header) {
      skipped.push({ line: lineNumber, type, reason: `this ${type} row comes before its !${type} column header, so its fields cannot be read.` });
      continue;
    }

    const value = (name: string): string => {
      const position = header.indexOf(name);
      return position < 0 ? '' : clean(parts[position + 1]);
    };
    const name = value('NAME');
    if (!name) {
      skipped.push({ line: lineNumber, type, reason: `a ${type} row with no NAME was skipped; nothing could be identified to import.` });
      continue;
    }

    if (kind === 'accounts') {
      const rawType = value('ACCNTTYPE').toUpperCase();
      const accountType = ACCOUNT_TYPES[rawType];
      if (!accountType) {
        skipped.push({ line: lineNumber, type, reason: `account "${name}" has QuickBooks type "${rawType || '(empty)'}", which is not a recognised account type; it was not imported with a guessed type.` });
        continue;
      }
      tables.accounts.push([name, value('ACCNUM'), accountType, '', '', value('DESC'), '']);
      continue;
    }

    if (kind === 'customers') {
      const address = [value('BADDR1'), value('BADDR2'), value('BADDR3'), value('BADDR4'), value('BADDR5')]
        .filter(Boolean).join(', ');
      tables.customers.push([name, value('EMAIL'), value('PHONE1'), address, '', value('NOTE'), value('TERMS')]);
      continue;
    }

    if (kind === 'vendors') {
      const address = [value('BADDR1'), value('BADDR2'), value('BADDR3'), value('BADDR4'), value('BADDR5')]
        .filter(Boolean).join(', ');
      tables.vendors.push([name, value('EMAIL'), value('PHONE1'), address, value('VTYPE')]);
      continue;
    }

    tables.items.push([
      name,
      value('SKU'),
      value('SALESDESC') || value('DESC'),
      value('PRICE'),
      value('COST'),
      '', // an IIF carries no reliable on-hand quantity, and a list import must not invent stock
      value('INVTYPE') || value('INVITEMTYPE'),
    ]);
  }

  if (!sawHeader && !sawTransactionSection && transactions.length === 0 && ![...headers.keys()].length) {
    throw new Error('This does not look like a QuickBooks IIF file: no !HDR and no list sections were found.');
  }

  const counts: Record<IifKind, number> = {
    accounts: tables.accounts.length - 1,
    customers: tables.customers.length - 1,
    vendors: tables.vendors.length - 1,
    items: tables.items.length - 1,
  };
  // QuickBooks names a class with its path ("North:Shop"): it sits under the class its path starts with. The whole name is
  // kept, because two classes may each have a "Shop", and other QuickBooks files name it the same way.
  const named = new Set(classes.map(c => c.name));
  for (const c of classes) {
    const above = c.name.slice(0, Math.max(0, c.name.lastIndexOf(':')));
    if (!c.parent && named.has(above)) c.parent = above;
  }

  return { tables, counts, classes, transactions, transactionsRefused, skipped, unknownSections };
}
