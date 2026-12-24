import { resolveAccountRole } from './accountUtils';
import type { BankStatementLine, ChartAccount, Customer, Invoice, Payment } from '../types';
import { appHelpWords } from '../locales/areas/app-help';

export type FirstWeekStepId = 'bank' | 'bank-line' | 'customer' | 'invoice' | 'payment' | 'profit-and-loss';

export interface FirstWeekSignals {
  workspaceId: string;
  accounts: readonly ChartAccount[];
  customers: readonly Customer[];
  invoices: readonly Invoice[];
  payments: readonly Payment[];
  /** EU-A3 (§A-3): a bank line imported from a statement is its own tick, not the account's. */
  bankLines: readonly BankStatementLine[];
  profitAndLossVisited: boolean;
}

export interface FirstWeekStep {
  id: FirstWeekStepId;
  title: string;
  description: string;
  action: string;
  page: { tab: string; sub?: string };
  done: boolean;
}

/**
 * Progress for the Overview's first-week checklist. Records must belong to the current workspace;
 * draft/void invoices and draft/void payments are not evidence that the corresponding workflow
 * completed. The report step is an explicit navigation action rather than a ledger record.
 */
export function evaluateFirstWeekChecklist(input: FirstWeekSignals): FirstWeekStep[] {
  const inWorkspace = <T extends { workspaceId?: string }>(rows: readonly T[]) =>
    rows.filter(row => row.workspaceId === input.workspaceId);
  const bankAdded = inWorkspace(input.accounts).some(account => {
    if (account.isArchived || account.archived || account.isActive === false || resolveAccountRole(account) !== 'cash') return false;
    const subtype = String(account.subtype || '').toLowerCase();
    const category = String(account.category || '').toLowerCase();
    const name = String(account.name || '').toLowerCase();
    return Boolean(account.bankId)
      || ['bank', 'checking', 'savings', 'money market', 'moneymrkt'].includes(subtype)
      || category.includes('bank')
      || name.includes('bank')
      || name.includes('checking')
      || name.includes('savings');
  });
  const customerAdded = inWorkspace(input.customers).some(customer => customer.status !== 'inactive' && customer.status !== 'blocked');
  const invoiceIssued = inWorkspace(input.invoices).some(invoice =>
    ['pending', 'approved', 'sent', 'paid', 'partially_paid', 'overdue', 'invoiced'].includes(invoice.status),
  );
  const paymentRecorded = inWorkspace(input.payments).some(payment =>
    payment.direction === 'received' && payment.status === 'posted',
  );
  const bankLineImported = inWorkspace(input.bankLines).length > 0;

  return [
    {
      id: 'bank',
      title: appHelpWords.t('firstWeekChecklist.addBankAccount'),
      description: appHelpWords.t('firstWeekChecklist.setUpBankAccountYour'),
      action: appHelpWords.t('firstWeekChecklist.openBanking'),
      page: { tab: 'banking' },
      done: bankAdded,
    },
    {
      id: 'bank-line',
      title: appHelpWords.t('firstWeekChecklist.importBankStatement'),
      description: appHelpWords.t('firstWeekChecklist.lineImportedFromStatementCounts'),
      action: appHelpWords.t('firstWeekChecklist.openBankImport'),
      page: { tab: 'banking' },
      done: bankLineImported,
    },
    {
      id: 'customer',
      title: appHelpWords.t('firstWeekChecklist.addCustomer'),
      description: appHelpWords.t('firstWeekChecklist.saveCustomerRecordWorkspace'),
      action: appHelpWords.t('firstWeekChecklist.openCustomers'),
      page: { tab: 'sales' },
      done: customerAdded,
    },
    {
      id: 'invoice',
      title: appHelpWords.t('firstWeekChecklist.sendYourFirstInvoice'),
      description: appHelpWords.t('firstWeekChecklist.sentPostedInvoiceCountsDraft'),
      action: appHelpWords.t('firstWeekChecklist.openSales'),
      page: { tab: 'sales' },
      done: invoiceIssued,
    },
    {
      id: 'payment',
      title: appHelpWords.t('firstWeekChecklist.recordCustomerPayment'),
      description: appHelpWords.t('firstWeekChecklist.postedPaymentReceivedFromCustomer'),
      action: appHelpWords.t('firstWeekChecklist.openPayments'),
      page: { tab: 'payments' },
      done: paymentRecorded,
    },
    {
      id: 'profit-and-loss',
      title: appHelpWords.t('firstWeekChecklist.seeProfitLossReport'),
      description: appHelpWords.t('firstWeekChecklist.openReportReviewActivityYour'),
      action: appHelpWords.t('firstWeekChecklist.openProfitLoss'),
      page: { tab: 'reports', sub: 'pnl' },
      done: input.profitAndLossVisited,
    },
  ];
}

export function firstWeekStorageKey(userId: string | null | undefined, workspaceId: string | null | undefined): string {
  return `lf_first_week_v1:${userId || 'guest'}:${workspaceId || 'default'}`;
}

export function loadFirstWeekDismissed(userId: string | null | undefined, workspaceId: string | null | undefined): boolean {
  try {
    return localStorage.getItem(firstWeekStorageKey(userId, workspaceId)) === 'dismissed';
  } catch {
    return false;
  }
}

export function saveFirstWeekDismissed(userId: string | null | undefined, workspaceId: string | null | undefined): void {
  try {
    localStorage.setItem(firstWeekStorageKey(userId, workspaceId), 'dismissed');
  } catch {
    // The checklist remains dismissible for this render even if browser storage is unavailable.
  }
}

export function clearFirstWeekDismissed(userId: string | null | undefined, workspaceId: string | null | undefined): void {
  try {
    localStorage.removeItem(firstWeekStorageKey(userId, workspaceId));
  } catch {
    // The reopened checklist still works for this render if storage is unavailable.
  }
}

export function loadProfitAndLossVisited(userId: string | null | undefined, workspaceId: string | null | undefined): boolean {
  try {
    return localStorage.getItem(`${firstWeekStorageKey(userId, workspaceId)}:pnl`) === 'visited';
  } catch {
    return false;
  }
}

export function saveProfitAndLossVisited(userId: string | null | undefined, workspaceId: string | null | undefined): void {
  try {
    localStorage.setItem(`${firstWeekStorageKey(userId, workspaceId)}:pnl`, 'visited');
  } catch {
    // The click still marks the step for the current component instance.
  }
}
