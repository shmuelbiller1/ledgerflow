/**
 * "Who did what" (docs/PLAN.md §21, #1470 E13): the audit trail in plain words. Shared by the server, which decides who did
 * a thing from what it wrote itself, and the page. A connected app is never shown as the person: the page says the app
 * prepared it and the person said yes.
 */
import type { RecordRef } from './recordLinks';

export const WHO_KINDS = ['person', 'flo', 'app', 'api', 'self'] as const;
export type WhoKind = typeof WHO_KINDS[number];

/** What a row is about, for the filter. */
export const WHAT_KINDS = ['documents', 'payments', 'entries', 'bank', 'other'] as const;
export type WhatKind = typeof WHAT_KINDS[number];
export const WHAT_TYPES: Record<Exclude<WhatKind, 'other'>, readonly string[]> = {
  documents: ['invoices', 'bills', 'creditNotes', 'vendorCredits', 'estimates', 'purchaseOrders', 'invoice', 'bill', 'creditNote', 'vendorCredit'],
  payments: ['payment', 'payments'],
  entries: ['transaction', 'transactions', 'journalEntries', 'journalTemplates'],
  bank: ['bank_line', 'bankLine', 'bankLines', 'bank', 'reconciliation', 'reconciliations'],
};

export const WHO_ROLES = ['owner', 'accountant', 'bookkeeper', 'viewer'] as const;
/** One of the page's light colours for an agent (`--chart-1` to `--chart-8`); Flo always has the first. */
export const AGENT_COLOURS = 8;

export interface Who {
  /** `person:<uid>`, `app:<connection>`, `api:<name>`, `flo` or `self` (the program's own daily work) */
  key: string;
  kind: WhoKind;
  name: string;
  role?: string;
  colour?: number;
  count: number;
  lastAt?: string;
  /** prepared and still waiting for a person; prepared and refused, while those drafts are kept */
  waiting?: number;
  refused?: number;
  /** prepared and accepted, and how many of those a person put right first, while those drafts are kept */
  accepted?: number;
  corrected?: number;
  /** a connection that was stopped or ran out */
  stopped?: true;
}

export interface UndoCommand { command: string; input: Record<string, unknown> }
export interface WhoRow {
  id: string;
  at: string;
  who: string;
  /** the person who said yes to what an agent prepared, or who turned the daily recording on */
  yes?: string;
  action: string;
  text: string;
  record?: RecordRef;
  /** the draft it came from, and how many changes that draft made */
  draft?: { id: string; changes: number };
  /** recorded without a person's yes: a switch or a rule the owner turned on */
  alone?: true;
  undo?: UndoCommand;
  undone?: true;
}
export interface WhoDidWhat { who: Who[]; rows: WhoRow[]; next?: string }

const RECORD_OF: Record<string, RecordRef['type']> = {
  invoices: 'invoice', invoice: 'invoice', bills: 'bill', bill: 'bill', creditNotes: 'creditNote', creditNote: 'creditNote',
  vendorCredits: 'vendorCredit', vendorCredit: 'vendorCredit', estimates: 'estimate', purchaseOrders: 'purchaseOrder', payment: 'payment', payments: 'payment',
  transaction: 'transaction', transactions: 'transaction', bank_line: 'bankLine', bankLine: 'bankLine', bankLines: 'bankLine',
  customers: 'customer', vendors: 'vendor', projects: 'project', project: 'project', inventory: 'item', assets: 'asset',
  chartAccounts: 'account', chart_account: 'account',
};
export const recordOf = (entityType: string, entityId: string): RecordRef | undefined =>
  Object.hasOwn(RECORD_OF, entityType) && entityId ? { type: RECORD_OF[entityType], id: entityId } : undefined;

/** The record an undo changes, so the server can say whether it was undone already. */
export interface UndoTarget extends UndoCommand { collection: 'payments' | 'transactions' | 'invoices' | 'bills' | 'creditNotes' | 'vendorCredits'; id: string }

const CREATED: Record<string, { type: string; collection: UndoTarget['collection']; command: string }> = {
  INVOICE_CREATED: { type: 'invoices', collection: 'invoices', command: 'invoice.delete' },
  BILL_CREATED: { type: 'bills', collection: 'bills', command: 'bill.delete' },
  CREDIT_NOTE_CREATED: { type: 'creditNotes', collection: 'creditNotes', command: 'creditnote.delete' },
  VENDOR_CREDIT_CREATED: { type: 'vendorCredits', collection: 'vendorCredits', command: 'vendorcredit.delete' },
  TRANSACTION_CREATED: { type: 'transaction', collection: 'transactions', command: 'journal.reverse' },
};

/**
 * What undoes a row, using the same action a person has on the record's own page: a payment is voided, an entry gets a
 * reversing entry, a document is removed and its entries reversed. Only for something new; a change to an existing record
 * has no single way back, so the page only opens it. That action checks the role, the closed month and what depends on it.
 */
export function undoOf(row: { action: string; entityType: string; entityId: string; paymentId?: unknown; transactionId?: unknown; entryDate?: unknown }): UndoTarget | undefined {
  const payment = (id: string): UndoTarget => ({ command: 'payment.void', input: { paymentId: id }, collection: 'payments', id });
  if (row.action === 'BANK_LINE_PAID') return typeof row.paymentId === 'string' && row.paymentId ? payment(row.paymentId) : undefined;
  // a bank line recorded by a rule: reversed on its own day, so the line waits for a person again
  if (row.action === 'BANK_LINE_SPLIT') {
    const { transactionId: id, entryDate } = row;
    return typeof id === 'string' && id && typeof entryDate === 'string' && entryDate
      ? { command: 'journal.reverse', input: { id, reversalDate: entryDate }, collection: 'transactions', id } : undefined;
  }
  if (!row.entityId) return undefined;
  if (row.action === 'PAYMENT_RECORDED' && row.entityType === 'payment') return payment(row.entityId);
  const made = Object.hasOwn(CREATED, row.action) ? CREATED[row.action] : undefined;
  return made?.type === row.entityType ? { command: made.command, input: { id: row.entityId }, collection: made.collection, id: row.entityId } : undefined;
}
