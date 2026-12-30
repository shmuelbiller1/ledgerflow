/**
 * Data-health checks (launch step 8; shortcut 11): each check is one entry in DATA_CHECKS with an
 * id, a label and a pure `run` over the workspace's records; the Data Health screen lists the
 * registry and links each finding to its record (Z-32). Adding a check = adding one entry.
 * Money is compared in integer cents with lineAmount() on postable entries (AGENTS.md).
 */
import type { BankStatementLine, Bill, ChartAccount, Customer, DimensionDefinition, Invoice, Payment, RecurringTransaction, Transaction, Vendor } from '../types';
import { isPostable, lineAmount } from './txFilters';
import type { PurchaseTaxBooks } from './tax/purchaseTax';
import { calculateAmountDue, cashPostedWithDocumentCents, depositAppliedCents } from './documentMath';
import { askableCents, openDueDay } from '../areas/sales/domain/heldBack';
import { convertMinorUnits } from './currencyMinorUnits';
import { BILL_IS_ISSUED, INVOICE_IS_ISSUED } from '../server/reports/computeReports';
import { findTaxDifferences } from '../areas/tax/domain/taxRecompute';
import { missingLabels } from './requiredLabels';
import { labelRoleFindings } from './labelRoles';
import { stockHistoryProblem, type StockMove } from './stockMoves';
import { STOCK_INVARIANT_CHECKS, type StockClosing } from '../lib/stockInvariants';
import { contactsMissingFilingDetails, filingDetailsSkippedChecks, itemsMissingPricing } from './dataQualityChecks';
import { formatCurrency } from './moneyFormat';
import { openingDebitCents, resolveAccountRole } from './accountUtils';
import type { RecordType } from './recordLinks';
import { ledgerKeyOfCollection } from './ledgerCollections';
import { amountMoved } from './openParts';
import { booksShared } from '../locales/areas/books-shared';
import { companyOutOfBalanceProblems, duplicateEntryProblems, missingCompanyProblems, negativeSavingsProblems, personalCostProblems } from './bookProblems';

export { RECORD_TABS } from './recordLinks';
export type { RecordType } from './recordLinks';

export type CheckSeverity = 'high' | 'medium' | 'low';

export interface CheckFinding {
  id: string;
  checkId: string;
  severity: CheckSeverity;
  title: string;
  description: string;
  record?: { type: RecordType; id: string };
}

export interface CheckContext {
  transactions: Transaction[];
  accounts: ChartAccount[];
  invoices: Invoice[];
  bills: Bill[];
  recurring: RecurringTransaction[];
  inventory?: Array<{
    id: string;
    sku?: string;
    name?: string;
    quantityAtHand?: number;
    unitCostCents?: number;
    unitPriceCents?: number;
    itemType?: 'stock' | 'service';
    consignment?: string;
    bundleParts?: Array<{ itemId: string; quantity: number }>;
    status?: string;
  }>;
  bankLines?: BankStatementLine[];
  /** The workspace's today (YYYY-MM-DD). */
  today: string;
  /** Home currency, for documents without one. */
  baseCurrency: string;
  /** The workspace: where the business is decides whether tax on its bills is claimed back. */
  books?: PurchaseTaxBooks;
  /** Optional home country from workspace tax profiles, for filing-readiness checks (A-196). */
  workspaceCountry?: string;
  /** Customers and vendors, for filing tax-ID and address checks (A-196). */
  customers?: Array<Partial<Customer> & { id: string; name?: string; metadata?: Record<string, unknown> }>;
  vendors?: Array<Partial<Vendor> & { id: string; name?: string; is1099?: boolean; isForeign?: boolean; country?: string; metadata?: Record<string, unknown> }>;
  /** The workspace's labels, with their required-label rules (Z-12). */
  dimensions?: DimensionDefinition[];
  /** The stock-moves ledger (W-02); the nightly check reads it, the browser does not load it. */
  stockMoves?: StockMove[];
  /** EG-7: the stock closing snapshots (server-only), checked against the moves they cover */
  stockClosings?: StockClosing[];
  /** The sources read only up to a cap, by name (nightly caps; the browser's cut collections, EG-10), never an any-collection flag. */
  truncated?: string[];
  /** EG-2 payment-ledger rows (`paymentAllocations`); the nightly check reads them, the browser does not. */
  allocations?: Array<{ id: string; documentId?: string; documentType?: string; kind?: string; amountCents?: number; baseClearedCents?: number }>;
  /** Credit notes and vendor credits: what is left unapplied is already off the receivable or payable account. */
  creditNotes?: Array<{ id: string; status?: string; amountCents?: number; remainingCents?: number; currency?: string; exchangeRate?: number }>;
  vendorCredits?: CheckContext['creditNotes'];
  /** Payment records (CB-23: each has its entry in the ledger). */
  payments?: Array<Partial<Payment> & { id: string; number?: string; status?: string; amountCents?: number; exchangeRate?: number; paymentExchangeRate?: number; paymentDate?: string; currency?: string; date?: string; contactName?: string; entityName?: string }>;
}

export interface DataCheck {
  id: string;
  label: string;
  /** What to do about a finding, in one sentence. */
  remedy: string;
  run: (ctx: CheckContext) => CheckFinding[];
}

const ISSUED = new Set(['sent', 'pending', 'approved', 'paid', 'partially_paid', 'overdue']);
const label = (doc: { number?: string; id: string }) => doc.number || doc.id;
/** The one or two details a record is missing, joined as the reader's language joins them. */
const missingWords = (names: string[]) => (names.length === 2 ? booksShared.t('dataChecks.two', { first: names[0], last: names[1] }) : names.join(', '));

/** Groups by key and returns the groups with more than one member. */
function duplicates<T>(items: T[], key: (item: T) => string | null): T[][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    if (!k) continue;
    groups.set(k, [...(groups.get(k) || []), item]);
  }
  return [...groups.values()].filter(g => g.length > 1);
}

export const DATA_CHECKS: DataCheck[] = [
  {
    id: 'unbalanced',
    get label() { return booksShared.t('dataChecks.entriesWhoseDebitsCreditsDiffer'); },
    get remedy() { return booksShared.t('dataChecks.openEntryCorrectItsLines'); },
    run: ({ transactions, baseCurrency }) => transactions.filter(isPostable).flatMap(tx => {
      const lines = tx.lines || [];
      if (lines.length === 0) return [];
      // balanced in the entry's own currency (the server's rule) or after each line's own rate.
      // Only the converted sum used to count, and rounding each converted line makes balanced
      // foreign entries look a cent off (+5.5 → 6, −5.5 → −5; see L-164).
      const sum = lines.reduce((s, l) => s + (l.amountCents || 0), 0);
      if (sum === 0 || lines.reduce((s, l) => s + lineAmount(l, tx, baseCurrency), 0) === 0) return [];
      return [{
        id: `unbalanced-${tx.id}`, checkId: 'unbalanced', severity: 'high' as const,
        title: booksShared.t('dataChecks.entryDoesNotBalance', { description: tx.description || tx.id }),
        description: booksShared.t('dataChecks.itsDebitsExceedItsCredits', { amount: formatCurrency(sum, tx.currency), date: tx.date || 'no date' }),
        record: { type: 'transaction' as const, id: tx.id },
      }];
    }),
  },
  {
    id: 'missing-account',
    get label() { return booksShared.t('dataChecks.entryLinesPointingAccountNo'); },
    get remedy() { return booksShared.t('dataChecks.moveLineExistingAccount'); },
    run: ({ transactions, accounts }) => {
      const ids = new Set(accounts.map(a => a.id));
      return transactions.filter(isPostable).flatMap(tx => (tx.lines || []).flatMap((l, n) => (l.accountId && !ids.has(l.accountId) ? [{
        id: `missing-account-${tx.id}-${n}`, checkId: 'missing-account', severity: 'high' as const,
        title: booksShared.t('dataChecks.entryUsesMissingAccount', { description: tx.description || tx.id }),
        description: booksShared.t('dataChecks.linePointsWhichNotChart', { n: n + 1, accountName: l.accountName || l.accountId }),
        record: { type: 'transaction' as const, id: tx.id },
      }] : [])));
    },
  },
  {
    id: 'duplicate-invoice-number',
    get label() { return booksShared.t('dataChecks.twoInvoicesSameNumberZ'); },
    get remedy() { return booksShared.t('dataChecks.giveOneThemNewNumber'); },
    run: ({ invoices }) => duplicates(invoices.filter(i => i.status !== 'void' && i.status !== 'draft'), i => (i.number ? i.number.trim().toLowerCase() : null))
      .map(group => ({
        id: `dup-invoice-${group[0].number}`, checkId: 'duplicate-invoice-number', severity: 'medium' as const,
        title: booksShared.t('dataChecks.invoiceNumberUsedTimes', { number: String(group[0].number), count: group.length }),
        description: booksShared.t('dataChecks.customers', { group: group.map(i => i.customerName || i.customerId).join(', ') }),
        record: { type: 'invoice' as const, id: group[1].id },
      })),
  },
  {
    id: 'duplicate-bill',
    get label() { return booksShared.t('dataChecks.sameVendorBillEnteredTwice'); },
    get remedy() { return booksShared.t('dataChecks.checkBothBillsVoidOne'); },
    run: ({ bills }) => duplicates(bills.filter(b => b.status !== 'void' && b.status !== 'draft'), b => (b.number ? `${b.vendorId}|${b.number.trim().toLowerCase()}` : null))
      .map(group => ({
        id: `dup-bill-${group[0].vendorId}-${group[0].number}`, checkId: 'duplicate-bill', severity: 'high' as const,
        title: booksShared.t('dataChecks.billFromEnteredTimes', { number: String(group[0].number), vendorName: group[0].vendorName || 'the same vendor', count: group.length }),
        description: booksShared.t('dataChecks.amountsPayingBothWouldPay', { group: group.map(b => formatCurrency(b.amountCents, b.currency)).join(', ') }),
        record: { type: 'bill' as const, id: group[1].id },
      })),
  },
  {
    id: 'future-dated',
    get label() { return booksShared.t('dataChecks.entriesDatedFutureZ10'); },
    get remedy() { return booksShared.t('dataChecks.checkDateFutureDatesUsually'); },
    run: ({ transactions, today }) => {
      const limit = today;
      return transactions.filter(tx => isPostable(tx) && typeof tx.date === 'string' && tx.date.slice(0, 10) > limit && !tx.metadata?.scheduled)
        .map(tx => ({
          id: `future-${tx.id}`, checkId: 'future-dated', severity: 'low' as const,
          title: booksShared.t('dataChecks.entryDated', { date: tx.date.slice(0, 10) }),
          description: booksShared.t('dataChecks.datedAfterToday', { description: tx.description || tx.id }),
          record: { type: 'transaction' as const, id: tx.id },
        }));
    },
  },
  {
    id: 'empty-invoice',
    get label() { return booksShared.t('dataChecks.issuedInvoicesNoAmountNo'); },
    get remedy() { return booksShared.t('dataChecks.addMissingLinesAccountsVoid'); },
    run: ({ invoices }) => invoices.filter(i => ISSUED.has(i.status)).flatMap(inv => {
      const items = inv.items || [];
      const problems: string[] = [];
      if (!(inv.amountCents > 0)) problems.push('its total is zero');
      if (items.length === 0) problems.push('it has no lines');
      const noAccount = items.filter(it => (it.amountCents || 0) !== 0 && !it.accountId).length;
      if (noAccount > 0) problems.push(`${noAccount} line(s) have no income account (posted to the default one)`);
      return problems.length === 0 ? [] : [{
        id: `empty-invoice-${inv.id}`, checkId: 'empty-invoice', severity: inv.amountCents > 0 ? 'low' as const : 'medium' as const,
        title: booksShared.t('dataChecks.invoice', { label: label(inv), problems: problems[0] }),
        description: problems.join('; ') + '.',
        record: { type: 'invoice' as const, id: inv.id },
      }];
    }),
  },
  {
    id: 'overpaid',
    get label() { return booksShared.t('dataChecks.invoicesBillsPaidMoreThan'); },
    get remedy() { return booksShared.t('dataChecks.checkPaymentsRefundKeepExtra'); },
    run: ({ invoices, bills }) => [
      ...invoices.filter(d => INVOICE_IS_ISSUED.has(d.status)).map(d => ({ d, type: 'invoice' as const })),
      ...bills.filter(d => BILL_IS_ISSUED.has(d.status)).map(d => ({ d, type: 'bill' as const })),
    // BUG-28: a deposit received in advance is money paid too
    ].map(x => ({ ...x, paid: (x.d.amountPaidCents || 0) + depositAppliedCents(x.d) })).filter(({ d, paid }) => paid > (d.amountCents || 0)).map(({ d, type, paid }) => ({
      id: `overpaid-${type}-${d.id}`, checkId: 'overpaid', severity: 'medium' as const,
      title: type === 'invoice' ? booksShared.t('dataChecks.invoiceOverpaid', { label: label(d) }) : booksShared.t('dataChecks.billOverpaid', { label: label(d) }),
      description: booksShared.t('dataChecks.paidTotal', { amount: formatCurrency(paid, d.currency), amount2: formatCurrency(d.amountCents, d.currency) }),
      record: { type, id: d.id },
    })),
  },
  {
    id: 'foreign-without-rate',
    get label() { return booksShared.t('dataChecks.documentsAnotherCurrencyWithoutExchange'); },
    get remedy() { return booksShared.t('dataChecks.setExchangeRateDocumentSo'); },
    run: ({ invoices, bills, baseCurrency }) => [
      ...invoices.map(d => ({ d, type: 'invoice' as const })),
      ...bills.map(d => ({ d, type: 'bill' as const })),
    ].filter(({ d }) => d.currency && d.currency.toUpperCase() !== (baseCurrency || '').toUpperCase() && !(Number(d.exchangeRate) > 0 && d.exchangeRate !== 1) && d.status !== 'draft' && d.status !== 'void')
      .map(({ d, type }) => ({
        id: `fx-${type}-${d.id}`, checkId: 'foreign-without-rate', severity: 'high' as const,
        title: type === 'invoice' ? booksShared.t('dataChecks.invoiceRate1', { label: label(d), currency: String(d.currency) }) : booksShared.t('dataChecks.billRate1', { label: label(d), currency: String(d.currency) }),
        description: booksShared.t('dataChecks.bookedAsIf11', { currency: String(d.currency), baseCurrency }),
        record: { type, id: d.id },
      })),
  },
  {
    id: 'home-currency-rate',
    get label() { return booksShared.t('dataChecks.documentsYourOwnCurrencyCarry'); },
    get remedy() { return booksShared.t('dataChecks.setRate1SoDocument'); },
    run: ({ invoices, bills, baseCurrency }) => [
      ...invoices.map(d => ({ d, type: 'invoice' as const })),
      ...bills.map(d => ({ d, type: 'bill' as const })),
    ].filter(({ d }) => (!d.currency || d.currency === baseCurrency) && Number(d.exchangeRate) > 0 && d.exchangeRate !== 1 && d.status !== 'draft' && d.status !== 'void')
      .map(({ d, type }) => ({
        id: `home-rate-${type}-${d.id}`, checkId: 'home-currency-rate', severity: 'medium' as const,
        title: type === 'invoice' ? booksShared.t('dataChecks.invoiceRate', { label: label(d), baseCurrency, exchangeRate: String(d.exchangeRate) }) : booksShared.t('dataChecks.billRate', { label: label(d), baseCurrency, exchangeRate: String(d.exchangeRate) }),
        description: booksShared.t('dataChecks.reportsConvertRateSoCounts'),
        record: { type, id: d.id },
      })),
  },
  {
    id: 'negative-stock',
    get label() { return booksShared.t('dataChecks.itemsNegativeStockZ09'); },
    get remedy() { return booksShared.t('dataChecks.recordMissingPurchaseCorrectStock'); },
    run: ({ inventory }) => (inventory || []).filter(i => (i.quantityAtHand || 0) < 0).map(i => ({
      id: `negative-stock-${i.id}`, checkId: 'negative-stock', severity: 'medium' as const,
      title: booksShared.t('dataChecks.stock', { name: i.name || i.id, quantityAtHand: String(i.quantityAtHand) }),
      description: booksShared.t('dataChecks.moreWasSoldThanWas'),
      record: { type: 'item' as const, id: i.id },
    })),
  },
  {
    id: 'recurring-problem',
    get label() { return booksShared.t('dataChecks.recurringSchedulesCouldNotRun'); },
    get remedy() { return booksShared.t('dataChecks.openScheduleFixWhatSays'); },
    run: ({ recurring }) => recurring.filter(r => r.isActive && r.lastErrorCode).map(r => ({
      id: `recurring-${r.id}`, checkId: 'recurring-problem', severity: 'medium' as const,
      title: booksShared.t('dataChecks.recurringCouldNotRun', { description: r.description }),
      description: String(r.lastErrorCode),
      record: { type: 'recurring' as const, id: r.id },
    })),
  },
  {
    id: 'stale-receivable',
    get label() { return booksShared.t('dataChecks.invoicesUnpaidMoreThan180'); },
    get remedy() { return booksShared.t('dataChecks.chaseCustomerWriteInvoiceOff'); },
    run: ({ invoices, today }) => invoices.filter(i => ISSUED.has(i.status) && i.dueDate && calculateAmountDue(i) > 0 && openDueDay(i) && openDueDay(i) < shiftDays(today, -180))
      .map(i => ({
        id: `stale-${i.id}`, checkId: 'stale-receivable', severity: 'low' as const,
        title: booksShared.t('dataChecks.invoiceMoreThan180Days', { label: label(i) }),
        description: booksShared.t('dataChecks.dueStillDue', { dueDate: openDueDay(i), amount: formatCurrency(askableCents(i, today), i.currency) }),
        record: { type: 'invoice' as const, id: i.id },
      })),
  },
  {
    id: 'tax-posting',
    get label() { return booksShared.t('dataChecks.taxLedgerDiffersFromDocument'); },
    get remedy() { return booksShared.t('dataChecks.repostDocumentMonthEndClose'); },
    run: ({ invoices, bills, transactions, baseCurrency, books }) => findTaxDifferences({ invoices, bills, transactions, baseCurrency, books }).map(d => ({
      id: `tax-${d.id}`, checkId: 'tax-posting', severity: 'medium' as const,
      title: d.kind === 'invoice' ? booksShared.t('dataChecks.invoiceTaxLedgerDocumentSays', { number: d.number, amount: formatCurrency(d.postedTaxCents, baseCurrency), amount2: formatCurrency(d.expectedTaxCents, baseCurrency) }) : booksShared.t('dataChecks.billTaxLedgerDocumentSays', { number: d.number, amount: formatCurrency(d.postedTaxCents, baseCurrency), amount2: formatCurrency(d.expectedTaxCents, baseCurrency) }),
      description: booksShared.t('dataChecks.differenceHomeCurrency', { value: d.party ? `${d.party}. ` : '', amount: formatCurrency(d.differenceCents, baseCurrency) }),
      record: { type: d.kind, id: d.id },
    })),
  },
  {
    id: 'suspense-balance',
    get label() { return booksShared.t('dataChecks.suspenseUncategorizedClearingAccountsNot'); },
    get remedy() { return booksShared.t('dataChecks.moveEachEntryRightAccount'); },
    run: ({ accounts, transactions, baseCurrency }) => {
      const holding = accounts.filter(a => SUSPENSE.test(`${a.name || ''} ${a.category || ''} ${a.subtype || ''}`));
      if (holding.length === 0) return [];
      const balance = new Map(holding.map(a => [a.id, { cents: 0, entries: 0 }]));
      for (const tx of transactions) {
        if (!isPostable(tx)) continue;
        for (const l of tx.lines || []) {
          const b = balance.get(l.accountId);
          if (b) { b.cents += lineAmount(l, tx, baseCurrency); b.entries += 1; }
        }
      }
      return holding.flatMap(a => {
        const b = balance.get(a.id)!;
        return b.cents === 0 ? [] : [{
          id: `suspense-${a.id}`, checkId: 'suspense-balance', severity: 'medium' as const,
          title: booksShared.t('dataChecks.holds', { name: a.name, amount: formatCurrency(Math.abs(b.cents), baseCurrency) }),
          description: b.cents > 0 ? booksShared.t('dataChecks.lineSParkedThereDebit', { entries: b.entries }) : booksShared.t('dataChecks.lineSParkedThereCredit', { entries: b.entries }),
          record: { type: 'account' as const, id: a.id },
        }];
      });
    },
  },
  {
    id: 'stale-unreconciled',
    get label() { return booksShared.t('dataChecks.bankLinesWaitingMoreThan'); },
    get remedy() { return booksShared.t('dataChecks.matchEachLineItsEntry'); },
    run: ({ bankLines, accounts, today }) => {
      const cutoff = shiftDays(today, -30);
      const waiting = (bankLines || []).filter(l => l.status === 'pending' && typeof l.date === 'string' && l.date.slice(0, 10) < cutoff);
      const byAccount = new Map<string, BankStatementLine[]>();
      for (const line of waiting) byAccount.set(line.accountId || '', [...(byAccount.get(line.accountId || '') || []), line]);
      return [...byAccount.entries()].map(([accountId, lines]) => {
        const oldest = lines.reduce((a, b) => (a.date <= b.date ? a : b), lines[0]);
        const name = accounts.find(a => a.id === accountId)?.name || booksShared.t('dataChecks.bankAccount');
        return {
          id: `stale-bank-${accountId || 'none'}`, checkId: 'stale-unreconciled', severity: 'low' as const,
          title: booksShared.t('dataChecks.bankLineSNotMatched', { count: lines.length, name }),
          description: booksShared.t('dataChecks.oldestFromBankBalanceBooks', { date: oldest.date.slice(0, 10), description: oldest.description || 'no description' }),
          record: { type: 'bankLine' as const, id: oldest.id },
        };
      });
    },
  },
  {
    id: 'cleared-before-issued',
    get label() { return booksShared.t('dataChecks.entriesBankClearedBeforeThey'); },
    get remedy() { return booksShared.t('dataChecks.checkEntrysDateWhetherIts'); },
    run: ({ bankLines, transactions }) => {
      const byId = new Map(transactions.filter(isPostable).map(t => [t.id, t]));
      return (bankLines || []).flatMap(line => {
        const tx = line.status === 'matched' && line.matchedTransactionId ? byId.get(line.matchedTransactionId) : undefined;
        const cleared = String(line.date || '').slice(0, 10);
        const made = String(tx?.date || '').slice(0, 10);
        // a few days' difference is how banks and books date the same payment
        if (!tx || !cleared || !made || shiftDays(made, -3) <= cleared) return [];
        return [{
          id: `cleared-early-${line.id}`, checkId: 'cleared-before-issued', severity: 'medium' as const,
          title: booksShared.t('dataChecks.wasClearedStatementLine', { description: tx.description || 'An entry', made, cleared }),
          description: booksShared.t('dataChecks.chequePaymentCantClearBefore'),
          record: { type: 'transaction' as const, id: tx.id },
        }];
      });
    },
  },
  {
    id: 'payment-ledger',
    get label() { return booksShared.t('dataChecks.paymentsWithoutTheirEntryAnother'); },
    get remedy() { return booksShared.t('dataChecks.openPaymentVoidRecordAgain'); },
    run: ({ payments, transactions, baseCurrency, truncated }) => {
      if (!payments) return [];
      const byId = new Map(transactions.map(t => [t.id, t]));
      const reversed = new Set(transactions.filter(t => t.metadata?.isReversal || t.metadata?.reversesTxId).map(t => String(t.metadata?.reversesTxId || t.metadata?.reversedTransactionId || '')));
      const posting = new Map<string, Transaction>();
      const postedTwice = new Map<string, number>();
      const live = (t: Transaction) => isPostable(t) && !t.reversalEventId && !reversed.has(t.id);
      for (const t of transactions) {
        // older postings carry the payment id without a type; a later application of it is not its posting
        if (t.metadata?.paymentId && t.metadata?.type !== 'payment-application' && live(t)) {
          const paymentId = String(t.metadata.paymentId);
          posting.set(paymentId, t);
          if (t.metadata.type === 'payment-posting') postedTwice.set(paymentId, (postedTwice.get(paymentId) || 0) + 1);
        }
      }
      // imported and older records point at their entry from the payment's side instead
      const linked = (p: { id: string; ledgerTransactionId?: unknown; transactionId?: unknown }) => {
        const entry = byId.get(String(p.ledgerTransactionId || p.transactionId || ''));
        return entry && live(entry) && entry.metadata?.type !== 'payment-application' && (!entry.metadata?.paymentId || entry.metadata.paymentId === p.id) ? entry : undefined;
      };
      const cutEntries = (truncated || []).includes('transactions');
      // only payments inside the entries read (the browser reads the newest ones), so none looks missing for that
      const oldest = transactions.reduce((min, t) => (t.date && String(t.date).slice(0, 10) < min ? String(t.date).slice(0, 10) : min), '9999-12-31');
      return payments.filter(p => p.status !== 'void' && (p.amountCents || 0) > 0 && String(p.paymentDate || p.date || '').slice(0, 10) >= oldest).flatMap(p => {
        const name = p.number || p.id;
        const who = p.contactName || p.entityName || '';
        const entry = posting.get(p.id) || linked(p as never);
        if ((postedTwice.get(p.id) || 0) > 1 && !cutEntries) {
          return [{ id: `payment-ledger-${p.id}`, checkId: 'payment-ledger', severity: 'high' as const,
            title: booksShared.t('dataChecks.paymentLedgerMoreThanOnce', { name, value: who ? ` (${who})` : '' }),
            description: booksShared.t('dataChecks.itsMoneyCountedTwiceReverse'),
            record: { type: 'transaction' as const, id: entry!.id } }];
        }
        if (!entry) {
          return [{ id: `payment-ledger-${p.id}`, checkId: 'payment-ledger', severity: 'high' as const,
            title: booksShared.t('dataChecks.paymentHasNoEntryLedger', { name, value: who ? ` (${who})` : '' }),
            description: booksShared.t('dataChecks.paymentRecordedButItsMoney') }];
        }
        // a payment at another day's rate books the difference as exchange gain or loss: not compared
        if (p.paymentExchangeRate) return [];
        const expected = convertMinorUnits(p.amountCents || 0, p.exchangeRate && p.exchangeRate > 0 ? p.exchangeRate : 1, p.currency || baseCurrency, baseCurrency);
        const booked = Math.round(amountMoved(entry));
        if (booked === expected) return [];
        return [{ id: `payment-ledger-${p.id}`, checkId: 'payment-ledger', severity: 'high' as const,
          title: booksShared.t('dataChecks.paymentItsEntry', { name, value: who ? ` (${who})` : '', amount: formatCurrency(expected, baseCurrency), amount2: formatCurrency(booked, baseCurrency) }),
          description: booksShared.t('dataChecks.paymentRecordItsEntryLedger'),
          record: { type: 'transaction' as const, id: entry.id } }];
      });
    },
  },
  {
    id: 'missing-label',
    get label() { return booksShared.t('dataChecks.entriesMissingRequiredLabelZ'); },
    get remedy() { return booksShared.t('dataChecks.openEntryFillLabelRules'); },
    run: ({ transactions, accounts, dimensions }) => {
      // an entry that was corrected and its reversal cancel out: only the entry that replaced them counts
      const reversed = new Set(transactions.map(t => t.metadata?.reversesTxId || t.metadata?.reversedTransactionId).filter(Boolean));
      return transactions.flatMap(tx => {
      if (tx.reversalEventId || tx.metadata?.isReversal || tx.metadata?.reversesTxId || reversed.has(tx.id)) return [];
      const missing = missingLabels(tx, dimensions, accounts);
      if (missing.length === 0) return [];
      return [{
        id: `missing-label-${tx.id}`, checkId: 'missing-label', severity: 'low' as const,
        title: `${tx.description || 'Entry'} (${missing[0].date}): ${missing.map(m => booksShared.t('dataChecks.no', { dimensionName: m.dimensionName, accountName: m.accountName })).join('; ')}`,
        description: booksShared.t('dataChecks.reportsLabelShowEntryUnder'),
        record: { type: 'transaction' as const, id: tx.id },
      }];
      });
    },
  },
  {
    id: 'label-role',
    get label() { return booksShared.t('dataChecks.entriesDoNotMeetLabels'); },
    get remedy() { return booksShared.t('dataChecks.openEntryGiveEveryLine'); },
    run: ({ transactions, accounts, dimensions, baseCurrency }) => {
      const byEntry = new Map<string, ReturnType<typeof labelRoleFindings>>();
      for (const p of labelRoleFindings(transactions, dimensions, accounts)) byEntry.set(p.transactionId, [...(byEntry.get(p.transactionId) || []), p]);
      return [...byEntry.values()].map(problems => {
        const first = problems[0];
        const unbalanced = problems.some(p => p.kind === 'unbalanced');
        return {
          id: `label-role-${first.transactionId}`, checkId: 'label-role', severity: unbalanced ? 'medium' as const : 'low' as const,
          title: `${first.description} (${first.date}): ${problems.map(p => (p.kind === 'unbalanced'
            // the difference is already in base minor units: state it in the book's decimals
            ? booksShared.t('dataChecks.off', { dimensionName: p.dimensionName, value: String(p.value), amount: formatCurrency(p.cents || 0, baseCurrency) })
            : booksShared.t('dataChecks.no', { dimensionName: p.dimensionName, accountName: String(p.accountName) }))).join('; ')}`,
          description: unbalanced
            ? booksShared.t('dataChecks.labelSelfBalancingItsValues')
            : booksShared.t('dataChecks.labelFullyAttributedReportsShow'),
          record: { type: 'transaction' as const, id: first.transactionId },
        };
      });
    },
  },
  {
    id: 'stock-history',
    get label() { return booksShared.t('dataChecks.stockHandItsHistoryDoes'); },
    get remedy() { return booksShared.t('dataChecks.openItemsStockHistoryInventory'); },
    run: ({ inventory, stockMoves }) => {
      if (!stockMoves?.length) return [];
      const byItem = new Map<string, StockMove[]>();
      for (const m of stockMoves) byItem.set(m.itemId, [...(byItem.get(m.itemId) || []), m]);
      return (inventory || []).flatMap(item => {
        const problem = stockHistoryProblem(item, byItem.get(item.id) || []);
        return problem ? [{ id: `stock-history-${item.id}`, checkId: 'stock-history', severity: 'medium' as const, title: problem, description: booksShared.t('dataChecks.quantityChangedWithoutRecordedReason'), record: { type: 'item' as const, id: item.id } }] : [];
      });
    },
  },
  {
    id: 'filing-party-details',
    get label() { return booksShared.t('dataChecks.customersVendorsMissingTaxIds'); },
    get remedy() { return booksShared.t('dataChecks.addContactsTaxVatId'); },
    run: ({ customers, vendors, invoices, bills, payments, today, baseCurrency, workspaceCountry }) => {
      const taxYear = Number(today.slice(0, 4)) || 2026;
      const findings: CheckFinding[] = contactsMissingFilingDetails({
        customers,
        vendors,
        invoices,
        bills,
        payments: (payments || []) as Payment[],
        taxYear,
        homeCurrency: baseCurrency,
        workspaceCountry,
      }).map(row => ({
        id: `filing-party-details-${row.kind}-${row.contactId}`,
        checkId: 'filing-party-details',
        severity: 'low' as const,
        title: booksShared.t('dataChecks.missing', { name: row.name, missingFields: missingWords(row.missingFields.map(f => booksShared.t(f === 'taxId' ? 'dataChecks.field.taxId' : 'dataChecks.field.address'))) }),
        description: booksShared.t('dataChecks.taxIdStatus', { filingReasons: row.filingReasons.join('; '), maskedTaxId: row.maskedTaxId }),
        record: row.record,
      }));
      return [...filingDetailsSkippedChecks(taxYear, baseCurrency).map(row => ({
        id: 'filing-party-details-1099-threshold-unavailable',
        checkId: 'filing-party-details',
        severity: 'low' as const,
        title: booksShared.t('dataChecks.notChecked', { check: row.check }),
        description: row.reason,
      })), ...findings];
    },
  },
  {
    id: 'item-missing-pricing',
    get label() { return booksShared.t('dataChecks.itemsWithoutCostSellingPrice'); },
    get remedy() { return booksShared.t('dataChecks.openItemInventoryFillIts'); },
    run: ({ inventory }) => {
      const fullItems = (inventory || []).filter(i => typeof i.unitCostCents === 'number' || typeof i.unitPriceCents === 'number');
      return itemsMissingPricing(fullItems).map(row => ({
        id: `item-missing-pricing-${row.itemId}`,
        checkId: 'item-missing-pricing',
        severity: 'low' as const,
        title: booksShared.t('dataChecks.missing', { name: row.name, missingFields: missingWords(row.missingFields.map(f => booksShared.t(f === 'cost' ? 'dataChecks.field.unitCost' : 'dataChecks.field.sellingPrice'))) }),
        description: row.reason,
        record: row.record,
      }));
    },
  },
  // EG-7: stock against the books, stock below zero on a day, stale stock closings (src/lib/stockInvariants.ts)
  ...STOCK_INVARIANT_CHECKS,
  {
    id: 'settlement-ledger',
    get label() { return booksShared.t('dataChecks.amountPaidInvoicesBillsTheir'); },
    get remedy() { return booksShared.t('dataChecks.openDocumentCompareItsPayments'); },
    run: ({ invoices, bills, allocations, truncated }) => {
      if (!allocations) return [];
      // with rows missing, a document's rows add up to less than it paid: not a mismatch to report
      const cut = (truncated || []).filter(k => k === 'allocations');
      if (cut.length) return [incompleteFinding('settlement-ledger', cut)];
      // signed sum per document (an invoice and a bill may share an id): a reversal row is negative,
      // so originals + reversals = the live total
      const sums = new Map<string, number>();
      for (const r of allocations) {
        // a document's own `manual` / `deposit` row is the cash posted with it, counted below from the document
        if (!r.documentId || r.kind === 'manual' || r.kind === 'deposit') continue;
        const key = `${r.documentType}|${r.documentId}`;
        sums.set(key, (sums.get(key) || 0) + (Number(r.amountCents) || 0));
      }
      const findings: CheckFinding[] = [];
      const withoutRows: Record<'invoice' | 'bill', string[]> = { invoice: [], bill: [] };
      for (const { d, type } of openDocuments(invoices, bills)) {
        const paid = Math.round(paidCents(d));
        // what was paid with the document has no payment record and so no row: the rows cover the rest
        const withDocument = Math.round(cashPostedWithDocumentCents(d));
        const rowsOnly = sums.get(`${type}|${d.id}`);
        if (rowsOnly === undefined) { if (paid - withDocument !== 0) withoutRows[type].push(label(d)); continue; }
        const rows = withDocument + rowsOnly;
        if (rows === paid) continue;
        findings.push({
          id: `settlement-ledger-${type}-${d.id}`, checkId: 'settlement-ledger', severity: 'medium',
          title: type === 'invoice' ? withDocument ? booksShared.t('dataChecks.invoiceSaysPaidItsPayment', { label: label(d), amount: formatCurrency(paid, d.currency), amount2: formatCurrency(rows, d.currency) }) : booksShared.t('dataChecks.invoiceSaysPaidItsPayment2', { label: label(d), amount: formatCurrency(paid, d.currency), amount2: formatCurrency(rows, d.currency) }) : withDocument ? booksShared.t('dataChecks.billSaysPaidItsPayment', { label: label(d), amount: formatCurrency(paid, d.currency), amount2: formatCurrency(rows, d.currency) }) : booksShared.t('dataChecks.billSaysPaidItsPayment2', { label: label(d), amount: formatCurrency(paid, d.currency), amount2: formatCurrency(rows, d.currency) }),
          description: booksShared.t('dataChecks.difference', { amount: formatCurrency(paid - rows, d.currency) }),
          record: { type, id: d.id },
        });
      }
      for (const type of ['invoice', 'bill'] as const) {
        const docs = withoutRows[type];
        if (docs.length === 0) continue;
        findings.push({
          id: `settlement-ledger-no-rows-${type}`, checkId: 'settlement-ledger', severity: 'low',
          title: `${docs.length} open ${type}(s) with an amount paid have no ledger rows yet, migration may not be applied`,
          description: booksShared.t('dataChecks.notCountedAsMismatchPayments', { docs: docs.slice(0, 5).join(', '), value: docs.length > 5 ? ', …' : '' }),
        });
      }
      return findings;
    },
  },
  {
    id: 'control-balance',
    get label() { return booksShared.t('dataChecks.receivablePayableAccountBalanceDiffers'); },
    get remedy() { return booksShared.t('dataChecks.lookEntriesPostedReceivablePayable'); },
    run: ({ invoices, bills, accounts, transactions, allocations, creditNotes, vendorCredits, baseCurrency, truncated }) => {
      // a balance over part of the entries or documents is not a difference to report
      const cut = (truncated || []).filter(k => ['transactions', 'accounts', 'chartAccounts', 'invoices', 'bills', 'creditNotes', 'vendorCredits'].includes(k));
      const open = openDocuments(invoices, bills);
      return (['ar', 'ap'] as const).flatMap(role => {
        const controls = accounts.filter(a => resolveAccountRole(a) === role);
        if (controls.length === 0) return [];
        if (cut.length) return role === 'ar' ? [incompleteFinding('control-balance', cut)] : [];
        const control = new Set(controls.map(a => a.id));
        // the opening balances (debit-positive), then the entries
        let ledger = controls.reduce((s, a) => s + openingDebitCents(a), 0);
        for (const tx of transactions) if (isPostable(tx)) for (const l of tx.lines || []) if (control.has(l.accountId)) ledger += lineAmount(l, tx, baseCurrency);
        if (role === 'ap') ledger = 0 - ledger; // payables carry a credit balance
        const type = role === 'ar' ? 'invoice' : 'bill';
        const docs = open.filter(o => o.type === type);
        // as posting books it: the original at the document's rate, less each settlement converted and rounded on
        // its own (a ledger row's baseClearedCents; without rows, the amount paid in one conversion), less the deposit
        const cleared = new Map<string, number>();
        for (const r of allocations || []) if (r.documentType === type && r.documentId && Number.isFinite(Number(r.baseClearedCents))) cleared.set(r.documentId, (cleared.get(r.documentId) || 0) + Number(r.baseClearedCents));
        const expected = docs.reduce((s, { d }) => {
          const rate = Number(d.exchangeRate) > 0 ? Number(d.exchangeRate) : 1;
          const home = (cents: number) => convertMinorUnits(cents, rate, d.currency || baseCurrency, baseCurrency);
          const paid = paidCents(d);
          if (calculateAmountDue({ ...d, amountPaidCents: paid }) === 0) return s;
          // the part paid with the document is posted by the document itself (invoicePosting/billPosting), converted
          // on its own; the payment records' part is the rows' cleared amounts, or what is left of the amount paid
          const withDocument = cashPostedWithDocumentCents(d);
          const records = cleared.has(d.id) && cleared.get(d.id) !== 0 ? cleared.get(d.id)! : home(Math.max(0, paid - withDocument));
          const settled = home(withDocument) + records;
          return s + home(Math.max(0, d.amountCents || 0)) - home(depositAppliedCents(d)) - settled;
        }, 0) - unappliedCents(role === 'ar' ? creditNotes : vendorCredits, baseCurrency);
        if (ledger === expected) return [];
        return [{
          id: `control-balance-${role}`, checkId: 'control-balance', severity: 'medium' as const,
          title: role === 'ar' ? booksShared.t('dataChecks.accountsReceivableOpenInvoicesAdd', { amount: formatCurrency(ledger, baseCurrency), amount2: formatCurrency(expected, baseCurrency) }) : booksShared.t('dataChecks.accountsPayableOpenBillsAdd', { amount: formatCurrency(ledger, baseCurrency), amount2: formatCurrency(expected, baseCurrency) }),
          description: role === 'ar' ? booksShared.t('dataChecks.differenceOverOpenInvoiceS', { amount: formatCurrency(ledger - expected, baseCurrency), count: docs.length }) : booksShared.t('dataChecks.differenceOverOpenBillS', { amount: formatCurrency(ledger - expected, baseCurrency), count: docs.length }),
        }];
      });
    },
  },
  {
    id: 'company-out-of-balance',
    get label() { return booksShared.t('dataChecks.companyBooksOutOfBalance'); },
    get remedy() { return booksShared.t('dataChecks.openCompanyBalanceSheetCorrectEntries'); },
    run: ({ transactions, dimensions, baseCurrency }) => companyOutOfBalanceProblems(transactions, dimensions, baseCurrency).map(problem => {
      const amount = formatCurrency(Math.abs(problem.cents), baseCurrency);
      return {
        id: problem.id, checkId: 'company-out-of-balance', severity: 'high' as const,
        title: booksShared.t('dataChecks.companyOutOfBalance', { company: problem.company, amount }),
        description: booksShared.t('dataChecks.companyDebitsCreditsDifferBy', { amount }),
        record: problem.transactionId ? { type: 'transaction' as const, id: problem.transactionId } : undefined,
      };
    }),
  },
  {
    id: 'duplicate-entry',
    get label() { return booksShared.t('dataChecks.sameDateAmountAccountsEntries'); },
    get remedy() { return booksShared.t('dataChecks.checkOneDeleteVoidOther'); },
    run: ({ transactions, accounts, baseCurrency }) => duplicateEntryProblems(transactions, accounts, baseCurrency).map(problem => ({
      id: problem.id, checkId: 'duplicate-entry', severity: 'high' as const,
      title: booksShared.t('dataChecks.identicalEntriesSameDateAmountAccounts', {
        date: problem.date, amount: formatCurrency(problem.amountCents, baseCurrency), accounts: problem.accountNames.join(', '),
      }),
      description: booksShared.t('dataChecks.entriesSameDateAmountAccounts', {
        first: problem.firstDescription, second: problem.secondDescription,
      }),
      record: { type: 'transaction' as const, id: problem.transactionIds[1] || problem.transactionIds[0] },
    })),
  },
  {
    id: 'negative-savings',
    get label() { return booksShared.t('dataChecks.savingsAccountsNegativeBalance'); },
    get remedy() { return booksShared.t('dataChecks.findEntriesOpeningMakeSavingsNegative'); },
    run: ({ accounts, transactions, baseCurrency }) => negativeSavingsProblems(accounts, transactions, baseCurrency).map(problem => {
      const amount = formatCurrency(Math.abs(problem.cents), baseCurrency);
      return {
        id: problem.id, checkId: 'negative-savings', severity: 'high' as const,
        title: booksShared.t('dataChecks.savingsAccountHasNegativeBalance', { account: problem.accountName, amount }),
        description: booksShared.t('dataChecks.balanceBelowZeroCheckEntries', { amount }),
        record: problem.transactionId ? { type: 'transaction' as const, id: problem.transactionId } : undefined,
      };
    }),
  },
  {
    id: 'personal-cost',
    get label() { return booksShared.t('dataChecks.personalCostsPaidBusinessAccounts'); },
    get remedy() { return booksShared.t('dataChecks.movePersonalCostsOwnerDrawings'); },
    run: ({ accounts, transactions, baseCurrency }) => personalCostProblems(transactions, accounts, baseCurrency).map(problem => ({
      id: problem.id, checkId: 'personal-cost', severity: 'high' as const,
      title: booksShared.t('dataChecks.personalExpensePaidFromBusinessAccount', {
        account: problem.accountName, amount: formatCurrency(problem.amountCents, baseCurrency), source: problem.sourceAccountName,
      }),
      description: booksShared.t('dataChecks.personalCostCompanyMoneyCheckOwner', {
        description: problem.description, date: problem.date,
      }),
      record: { type: 'transaction' as const, id: problem.transactionId },
    })),
  },
  {
    id: 'missing-company',
    get label() { return booksShared.t('dataChecks.entryLinesWithoutCompany'); },
    get remedy() { return booksShared.t('dataChecks.giveEveryLineCompany'); },
    run: ({ transactions, dimensions, accounts, baseCurrency }) => missingCompanyProblems(transactions, dimensions, accounts, baseCurrency).map(problem => ({
      id: problem.id, checkId: 'missing-company', severity: 'high' as const,
      title: booksShared.t('dataChecks.entryLineHasNoCompany', {
        description: problem.description, axis: problem.axisName, account: problem.accountName,
        amount: formatCurrency(problem.amountCents, baseCurrency),
      }),
      description: booksShared.t('dataChecks.lineWithoutCompanyUnassigned', {
        line: problem.lineIndex + 1, axis: problem.axisName, date: problem.date,
      }),
      record: { type: 'transaction' as const, id: problem.transactionId },
    })),
  },
];

/** What is left of the issued credits, in the home currency: posted against the account, not yet against a document. */
function unappliedCents(credits: CheckContext['creditNotes'], baseCurrency: string): number {
  return (credits || []).filter(c => !['draft', 'void', 'voided', 'cancelled'].includes(String(c.status || ''))).reduce((sum, c) => {
    const left = typeof c.remainingCents === 'number' ? c.remainingCents : c.status === 'applied' ? 0 : c.amountCents || 0;
    return sum + convertMinorUnits(Math.max(0, left), Number(c.exchangeRate) > 0 ? Number(c.exchangeRate) : 1, c.currency || baseCurrency, baseCurrency);
  }, 0);
}

/** Issued, not void or draft, invoices and bills (what the receivable and payable accounts hold), by the reports' rule. */
function openDocuments(invoices: Invoice[], bills: Bill[]) {
  return [
    ...invoices.filter(d => INVOICE_IS_ISSUED.has(d.status)).map(d => ({ d, type: 'invoice' as const })),
    ...bills.filter(d => BILL_IS_ISSUED.has(d.status)).map(d => ({ d, type: 'bill' as const })),
  ];
}

/** What a document has paid, as posting counts it: "Mark as paid" without an amount settles what the deposit left. */
function paidCents(d: Invoice | Bill): number {
  if (d.status !== 'paid' && d.status !== 'partially_paid') return d.amountPaidCents || 0;
  return cashPostedWithDocumentCents({ ...d, settledByRecordsCents: 0 });
}

/**
 * The browser's cut collections as store keys (DataHealthView); the store's any-collection flag is not used.
 *
 * The map arrives keyed by **database collection name** (`setCollectionTruncated(spec.collection, …)`),
 * which differs from the store key for the chart of accounts (`chartAccounts` → `accounts`). The checks
 * below name store keys, so the names are converted here; before this, a chart of accounts cut at its cap
 * never reached `control-balance` and the screen compared A/R and A/P over a partial chart while saying
 * nothing. (AF-013.)
 */
export function truncatedInputs(truncatedCollections: Record<string, boolean> | undefined): string[] {
  return Object.keys(truncatedCollections || {})
    .filter(k => truncatedCollections?.[k])
    .map(ledgerKeyOfCollection);
}

function incompleteFinding(checkId: string, cut: string[]): CheckFinding {
  return {
    id: `${checkId}-incomplete`, checkId, severity: 'low',
    title: booksShared.t('dataChecks.notCheckedDataReadIncomplete'),
    description: booksShared.t('dataChecks.onlyPartWasReadLimit', { cut: cut.join(', ') }),
  };
}

const SUSPENSE = /suspense|uncategori[sz]ed|ask my accountant|clearing/i;

function shiftDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const date = new Date(y, m - 1, d + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function runDataChecks(ctx: CheckContext, checks: DataCheck[] = DATA_CHECKS): CheckFinding[] {
  const order: Record<CheckSeverity, number> = { high: 0, medium: 1, low: 2 };
  return checks.flatMap(check => {
    try {
      return check.run(ctx);
    } catch {
      // A broken check is an unavailable result, not an all-clear or a blank
      // dashboard. Do not expose exception text that could contain record data.
      return [{
        id: `check-error-${check.id}`, checkId: check.id, severity: 'medium' as const,
        title: booksShared.t('dataChecks.unavailable', { label: check.label }),
        description: booksShared.t('dataChecks.checkCouldNotFinishIts'),
      }];
    }
  }).sort((a, b) => order[a.severity] - order[b.severity]);
}
