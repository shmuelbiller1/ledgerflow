import { ChartAccount, Transaction, TransactionLine, Workspace, Invoice, Bill, InventoryItem, DimensionNode } from '../../types';
import type { LineAccountWeight } from '../../kernel/templates/TransactionTemplates';
import { isLockedDate } from '../../lib/periodLock';
import { rateUsedFor, rateUsedId, type RateUsed } from '../../lib/rateUsed';
import { minorUnitRate } from '../../lib/currencyMinorUnits';
import { isPostable } from '../../lib/txFilters';
import { BookCurrencyMissingError, bookCurrencyFrom } from '../../lib/bookCurrency';
import { TransactionTemplates } from '../../kernel/templates/TransactionTemplates';


export interface EntityMutation {
  collection: string;
  docId: string;
  action: 'create' | 'update' | 'delete';
  data?: Record<string, unknown>;
}

export interface LedgerPostContext {
  accounts?: ChartAccount[];
  invoices?: Invoice[];
  lockDate?: string | null;
  lockException?: { fromDate?: string; toDate?: string } | null;
  transactions?: Transaction[];
  workspaces?: Workspace[];
  inventory?: InventoryItem[];
  dimensionNodes?: DimensionNode[];
  idempotencyKey?: string;
  bypassPost?: boolean;
  uid?: string;
  today?: string;
  capture?: Array<{ txs: PostableTransaction[]; entityMutation?: EntityMutation }>;
  lockChecked?: boolean;
}

export type PostableTransaction = Omit<Partial<Transaction>, 'lines' | 'status' | 'type'> & {
  uid: string;
  workspaceId: string;
  date: string;
  description: string;
  totalAmountCents: number;
  currency?: string;
  status?: Transaction['status'] | string;
  type?: Transaction['type'] | string;
  lines: TransactionLine[];
};

export interface PostingHost {
  accounts(): ChartAccount[];
  transactions(): Transaction[];
  invoices(): Invoice[];
  workspaces(): Workspace[];
  dimensionNodes?(): DimensionNode[];
  lockDate(): string | null;
  lockException(): unknown;
  loadInventory(documentData: Partial<Invoice> | Partial<Bill>): Promise<InventoryItem[]>;
  today(): string;
  uid(): string | undefined;
  send(txs: PostableTransaction[], workspaceId: string, entityMutation?: EntityMutation, context?: LedgerPostContext): Promise<void>;
}

let host: PostingHost | null = null;

export function registerPostingHost(next: PostingHost | null): void {
  host = next;
}

export function liveDocumentPostings(
  transactions: Transaction[],
  matches: (tx: Transaction) => boolean,
  options: { excludeTypes?: Set<string> } = {},
): Transaction[] {
  const own = transactions.filter(tx => matches(tx) && !options.excludeTypes?.has(String(tx.metadata?.type || '')));
  const reversedIds = new Set(own.filter(tx => tx.metadata?.isReversal).map(tx => tx.metadata?.reversesTxId || tx.metadata?.reversedTransactionId));
  return own.filter(tx => isPostable(tx) && !tx.metadata?.isReversal && !reversedIds.has(tx.id));
}

export function reversalEntries(
  previous: Transaction[],
  options: {
    uid: string;
    workspaceId: string;
    today: string;
    context?: LedgerPostContext;
    describe: (previous: Transaction) => string;
    metadata: (previous: Transaction) => Record<string, unknown>;
    verifyLock?: boolean;
  },
): PostableTransaction[] {
  return previous.map(prevTx => {
    if (options.verifyLock) verifyLockDate(prevTx.date, options.context);
    return {
      uid: options.uid,
      workspaceId: options.workspaceId,
      date: reversalDate(prevTx.date, options.today, options.context),
      description: options.describe(prevTx),
      totalAmountCents: prevTx.totalAmountCents,
      currency: reversalCurrency(prevTx, options.workspaceId, options.context),
      exchangeRate: prevTx.exchangeRate || 1,
      status: 'completed',
      type: 'actual',
      createdAt: new Date().toISOString(),
      metadata: {
        ...options.metadata(prevTx),
        reversesTxId: prevTx.id,
        isReversal: true
      },
      lines: TransactionTemplates.buildReversalLines(prevTx.lines || [], prevTx.description)
    };
  });
}

export function postingToday(context?: LedgerPostContext): string {
  return context?.today || host?.today() || new Date().toISOString().slice(0, 10);
}

export function postingUid(context?: LedgerPostContext): string {
  return context?.uid || host?.uid() || 'system';
}

export function getAccounts(context?: LedgerPostContext): ChartAccount[] {
  return context?.accounts || host?.accounts() || [];
}

export function getLockDate(context?: LedgerPostContext): string | null {
  if (context && context.lockDate !== undefined) return context.lockDate;
  return host ? host.lockDate() : null;
}

export function getTransactions(context?: LedgerPostContext): Transaction[] {
  return context?.transactions || host?.transactions() || [];
}

export function getInvoices(context?: LedgerPostContext): Invoice[] {
  return context?.invoices || host?.invoices() || [];
}

export function getWorkspaces(context?: LedgerPostContext): Workspace[] {
  return context?.workspaces || host?.workspaces() || [];
}

function baseCurrencyOf(workspaceId: string, context?: LedgerPostContext): string {
  const code = bookCurrencyFrom(getWorkspaces(context).find(w => w.id === workspaceId));
  if (!code) throw new BookCurrencyMissingError();
  return code;
}

function reversalCurrency(previous: Transaction, workspaceId: string, context?: LedgerPostContext): string {
  if (previous.currency) return previous.currency;
  return baseCurrencyOf(workspaceId, context);
}

export function getDimensionNodes(context?: LedgerPostContext): DimensionNode[] {
  return context?.dimensionNodes || host?.dimensionNodes?.() || [];
}

function lockException(context?: LedgerPostContext): unknown {
  return context && context.lockDate !== undefined ? context.lockException ?? null : host?.lockException() ?? null;
}

export async function loadInventory(documentData: Partial<Invoice> | Partial<Bill>, context?: LedgerPostContext): Promise<InventoryItem[]> {
  if (context?.inventory) return context.inventory;
  return host ? host.loadInventory(documentData) : [];
}

export function inBaseCurrency<T extends { currency?: string; exchangeRate?: number; date?: string; lines: TransactionLine[]; metadata?: Record<string, unknown> }>(
  tx: T, workspaceId: string, context?: LedgerPostContext, recordedRate?: Partial<RateUsed> | null,
): T {
  const baseCurrency = baseCurrencyOf(workspaceId, context);
  const documentCurrency = tx.currency || baseCurrency;
  const rateUsed = documentCurrency !== baseCurrency
    ? rateUsedFor({ currency: documentCurrency, base: baseCurrency, rate: tx.exchangeRate || 1, date: String(tx.date || ''), recorded: recordedRate })
    : null;
  return {
    ...tx,
    currency: baseCurrency,
    exchangeRate: 1,
    metadata: { ...(tx.metadata || {}), documentCurrency, documentExchangeRate: tx.exchangeRate || 1, ...(rateUsed ? { rateUsed } : {}) },
    lines: tx.lines.map(l => ({ ...l, exchangeRate: 1, ...(rateUsed ? { rateUsedId: rateUsedId(rateUsed) } : {}) })),
  };
}

export function documentMinorRate(doc: { currency?: string; exchangeRate?: number }, workspaceId: string, context?: LedgerPostContext): number {
  const baseCurrency = baseCurrencyOf(workspaceId, context);
  return minorUnitRate(doc.exchangeRate || 1, doc.currency || baseCurrency, baseCurrency);
}

export function verifyLockDate(dateStr: string, context?: LedgerPostContext): void {
  if (!dateStr || context?.lockChecked) return;
  const lockDate = getLockDate(context);
  if (isLockedDate(dateStr, lockDate, lockException(context) as never)) {
    throw new Error(`Period is locked on or before ${lockDate}. Cannot post or modify transaction on ${dateStr}.`);
  }
}

export function reversalDate(originalDate: string | undefined, today: string, context?: LedgerPostContext): string {
  if (!originalDate) return today;
  const day = originalDate.slice(0, 10);
  return isLockedDate(day, getLockDate(context), lockException(context) as never) ? today : day;
}

export function findAccount(
  accounts: ChartAccount[],
  workspaceMappings: Record<string, string>,
  keys: string[],
  predicate: (a: ChartAccount) => boolean
): { id: string; name: string } | undefined {
  for (const key of keys) {
    const mappedId = workspaceMappings[key.toLowerCase()];
    const acc = mappedId ? accounts.find(a => a.id === mappedId) : undefined;
    if (acc) return { id: acc.id, name: acc.name };
  }
  const found = accounts.find(predicate);
  return found ? { id: found.id, name: found.name } : undefined;
}

export function resolveAccount(
  accounts: ChartAccount[],
  workspaceMappings: Record<string, string>,
  keys: string[],
  predicate: (a: ChartAccount) => boolean,
  errorName: string
): { id: string; name: string } {
  const found = findAccount(accounts, workspaceMappings, keys, predicate);
  if (found) return found;

  throw new Error(`Missing ${errorName} account. Please set up a ${errorName} account in Chart of Accounts or Workspace Settings.`);
}

export function lineAccounts(
  lines: Array<{ accountId?: string; amountCents?: number; dimensions?: Record<string, string> }> | undefined,
  accounts: ChartAccount[],
  fallback: { id: string; name: string },
  usable: (a: ChartAccount) => boolean
): LineAccountWeight[] | undefined {
  if (!Array.isArray(lines) || lines.length === 0) return undefined;
  return lines.map(line => {
    const key = String(line.accountId || '').trim();
    const account = key ? accounts.find(a => a.id === key) || accounts.find(a => (a.name || '').toLowerCase() === key.toLowerCase()) : undefined;
    const labels = Object.fromEntries(Object.entries(line.dimensions || {})
      .filter(([k, v]) => k && typeof v === 'string' && v.trim() !== '').map(([k, v]) => [k, v.trim()]));
    return {
      account: account && usable(account) ? { id: account.id, name: account.name } : fallback,
      weightCents: Number(line.amountCents) || 0,
      ...(Object.keys(labels).length > 0 ? { dimensions: labels } : {}),
    };
  });
}

export async function postTxsServerApi(
  txs: PostableTransaction[],
  workspaceId: string,
  entityMutation?: EntityMutation,
  context?: LedgerPostContext
): Promise<void> {
  if ((!txs || txs.length === 0) && !entityMutation) return;
  if (context?.capture) {
    context.capture.push({ txs: txs || [], ...(entityMutation ? { entityMutation } : {}) });
    return;
  }
  if (!host) throw new Error('Postings cannot be sent here: no posting host is registered (pass context.capture to collect them)');
  await host.send(txs, workspaceId, entityMutation, context);
}

export function taxLineStamp(doc: { taxCodeId?: string; taxTreatment?: TransactionLine['taxTreatment']; taxBreakdown?: TransactionLine['taxBreakdown']; metadata?: Record<string, unknown> }): Partial<TransactionLine> {
  const parts = (Array.isArray(doc.taxBreakdown) ? doc.taxBreakdown : [])
    .filter(p => p && Number.isFinite(Number(p.rate)))
    .map(p => ({ ...p, name: String(p.name), rate: Number(p.rate), taxCents: Math.round(Number(p.taxCents) || 0) }));
  if (!doc.taxCodeId && parts.length === 0) return {};
  return {
    ...(parts.length === 1 ? { taxRate: parts[0].rate } : {}),
    ...(doc.taxCodeId ? { taxCodeId: doc.taxCodeId } : {}),
    ...(doc.taxTreatment ? { taxTreatment: doc.taxTreatment } : {}),
    ...(parts.length ? { taxBreakdown: parts } : {}),
    ...(typeof doc.metadata?.customTaxSource === 'string' && doc.metadata.customTaxSource ? { taxSource: doc.metadata.customTaxSource } : {}),
  };
}
