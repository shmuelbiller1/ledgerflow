import { booksCurrency } from './bookCurrency';
import type { Bill, ChartAccount, Invoice, Payment, ReconciliationSession, Transaction } from '../types';
import type { EvidenceFile, EvidencePeriod, EvidenceWorkspace } from './auditEvidencePack';
import {
  computeLedgerCloseAnchor,
  sha256Hex,
  describeAuditChain,
  verifyAuditHashChain,
  type AuditChainSummary,
  type AuditChainVerification,
  type HashChainableAuditEntry,
} from './auditHashChain';
import { isIncomeAccount, openingDebitCents, resolveAccountRole } from './accountUtils';
import { csvMoneyForBook, csvMoneyIn, toCsv } from './csvExport';
import { openBaseCents, toBaseCents } from '../server/reports/partyReports';
import { calculateAmountDue, depositAppliedCents } from './documentMath';
import { isPostable, lineAmount } from './txFilters';
import { trimChar } from './textShape';
import { BRAND_NAME } from '../config/brand';

/**
 * Strategy 5 — One-Click Lender-Ready Underwriting & Diligence Package.
 *
 * Bundles the six schedules commercial lenders, SBA underwriters, and investors ask for:
 *  - 00-INTEGRITY-CERTIFICATE.txt (SHA-256 per-file manifest + Ledger Close Anchor + audit hash-chain check: tamper evidence, not completeness)
 *  - 01-trial-balance.csv
 *  - 02-income-statement.csv
 *  - 03-balance-sheet.csv
 *  - 04-ar-ap-aging.csv
 *  - 05-reconciliations-and-controls.csv
 *  - 06-audit-hash-chain.csv
 */

export interface LenderReadyPackageInput {
  workspace: EvidenceWorkspace;
  period: EvidencePeriod;
  generatedAt: string;
  accounts: readonly ChartAccount[];
  transactions: readonly Transaction[];
  invoices: readonly Invoice[];
  bills: readonly Bill[];
  payments?: readonly Payment[];
  /** Immutable dated settlements (credits and write-offs as well as cash), in document minor units. */
  settlementAllocations?: ReadonlyArray<{ documentId: string; documentType: 'invoice' | 'bill'; date: string; amountCents: number; baseClearedCents?: number; kind?: string; sourceType?: string; sourceId?: string; reversedBy?: string }>;
  reconciliations?: ReadonlyArray<ReconciliationSession | {
    accountId?: string;
    bankAccountId?: string;
    statementDate?: string;
    statementBalanceCents?: number;
    ledgerBalanceCents?: number;
    reconciledTransactions?: string[];
    reconciledTransactionIds?: string[];
    differenceCents?: number;
  }>;
  auditLogs: readonly HashChainableAuditEntry[];
}

export interface LenderPackageSummary {
  balancedTrialBalance: boolean;
  balancedBalanceSheet: boolean;
  totalDebitsCents: number;
  totalCreditsCents: number;
  revenueCents: number;
  expenseCents: number;
  netIncomeCents: number;
  totalAssetsCents: number;
  totalLiabilitiesCents: number;
  totalEquityWithRetainedCents: number;
  openReceivablesCents: number;
  openPayablesCents: number;
  ledgerAnchorSha256: string;
  auditChainValid: boolean;
  auditChainHeadHash: string;
}

function csvFile(name: string, headers: readonly string[], rows: readonly string[][]): EvidenceFile {
  return {
    name,
    headers: [...headers],
    rows: rows.map(r => [...r]),
    text: '\uFEFF' + toCsv([...headers], rows.map(r => [...r])),
  };
}

function dayDiff(fromIso: string, toIso: string): number {
  const a = Date.parse(`${fromIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${toIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.floor((b - a) / 86_400_000);
}

function agingBucket(daysPastDue: number): 'Current' | '1-30 Days' | '31-60 Days' | '61-90 Days' | '90+ Days' {
  if (daysPastDue <= 0) return 'Current';
  if (daysPastDue <= 30) return '1-30 Days';
  if (daysPastDue <= 60) return '31-60 Days';
  if (daysPastDue <= 90) return '61-90 Days';
  return '90+ Days';
}

function classifyStatementSection(
  acc: ChartAccount | undefined,
  fallbackSignedAmt = 0,
): 'revenue' | 'cogs' | 'expense' | 'asset' | 'liability' | 'equity' {
  if (!acc) return fallbackSignedAmt < 0 ? 'revenue' : 'expense';
  if (isIncomeAccount(acc)) return 'revenue';
  const role = resolveAccountRole(acc);
  if (role === 'revenue') return 'revenue';
  if (role === 'cogs') return 'cogs';
  if (role === 'expense') return 'expense';
  if (role === 'liability' || role === 'ap') return 'liability';
  if (role === 'equity') return 'equity';
  if (role === 'asset' || role === 'cash' || role === 'ar' || role === 'inventory') {
    return 'asset';
  }
  const rawType = String(acc.type || '').toLowerCase();
  if (rawType === 'cost_of_goods' || rawType === 'cogs') return 'cogs';
  if (rawType === 'expense') return 'expense';
  if (rawType === 'liability') return 'liability';
  if (rawType === 'equity') return 'equity';
  if (rawType === 'asset') return 'asset';
  if (role === 'fx_rounding') return 'expense';
  return 'asset';
}

function reconstructDocumentOpenAsOf(
  doc: Invoice | Bill,
  side: 'invoice' | 'bill',
  cutoffDate: string,
  generatedDay: string,
  payments: readonly Payment[] | undefined,
  allocations: LenderReadyPackageInput['settlementAllocations'],
  baseCurrency: string,
): { cents: number; clearedBaseCents?: number } {
  if (doc.status === 'draft' || doc.status === 'void' || (doc.status as string) === 'cancelled') return { cents: 0 };
  const docDate = String(doc.date || '').slice(0, 10);
  if (docDate && docDate > cutoffDate) return { cents: 0 };

  const netObligationCents = Math.max(0, Math.trunc(doc.amountCents || 0) - depositAppliedCents(doc));
  if (netObligationCents <= 0) return { cents: 0 };
  const inBooks = (cents: number) => toBaseCents(cents, doc.exchangeRate, doc.currency, baseCurrency);

  const currentPaidCents = Math.max(0, Math.trunc(doc.amountPaidCents || 0));
  const paidAtDay = String(
    (doc as { paidAt?: string; paidDate?: string }).paidAt ||
      (doc as { paidDate?: string }).paidDate ||
      '',
  ).slice(0, 10);

  if (payments === undefined && !allocations?.length) {
    if (cutoffDate >= generatedDay || (currentPaidCents === 0 && doc.status !== 'paid')) {
      return { cents: calculateAmountDue(doc) };
    }
    if (paidAtDay) {
      const settled = paidAtDay <= cutoffDate ? (doc.status === 'paid' ? Math.max(currentPaidCents, netObligationCents) : currentPaidCents) : 0;
      return { cents: Math.max(0, netObligationCents - settled) };
    }
    throw new Error(
      `Historical ${side} aging as of ${cutoffDate} requires payment settlement history for ${doc.number || doc.id}.`,
    );
  }

  let settledThroughCutoff = 0;
  let clearedBaseThroughCutoff = 0;
  let settledAllTime = 0;
  const coveredPayments = new Map<string, number>();
  for (const row of allocations || []) {
    if (row.documentId !== doc.id || row.documentType !== side || !row.date) continue;
    // Deposit applications already reduce netObligationCents above; other allocation events are additive.
    if (row.kind === 'deposit') continue;
    const cents = Math.trunc(Number(row.amountCents) || 0);
    if (!cents) continue;
    if (row.sourceType === 'payment' && row.sourceId && ['payment', 'advance_application'].includes(String(row.kind || ''))) {
      const key = `${row.sourceId}|${doc.id}`;
      coveredPayments.set(key, (coveredPayments.get(key) || 0) + Math.max(0, cents));
    }
    settledAllTime += cents;
    if (row.date.slice(0, 10) <= cutoffDate) {
      settledThroughCutoff += cents;
      clearedBaseThroughCutoff += typeof row.baseClearedCents === 'number' && Number.isFinite(row.baseClearedCents)
        ? Math.round(row.baseClearedCents) : inBooks(cents);
    }
  }
  for (const p of payments || []) {
    const pStatus = String((p as { status?: string }).status || 'completed');
    if (pStatus === 'void' || pStatus === 'reversed' || pStatus === 'failed' || pStatus === 'draft') continue;
    const pDay = String((p as { paymentDate?: string }).paymentDate || p.date || '').slice(0, 10);
    let matchedCents = 0;
    if (Array.isArray(p.allocations) && p.allocations.length > 0) {
      for (const alloc of p.allocations) {
        if (alloc.documentId === doc.id && (!alloc.documentType || alloc.documentType === side)) {
          matchedCents += Math.max(0, Math.trunc(alloc.amountCents || 0));
        }
      }
    } else {
      const directId = side === 'invoice'
        ? (p as { invoiceId?: string }).invoiceId
        : (p as { billId?: string }).billId;
      if (directId === doc.id) {
        matchedCents += Math.max(0, Math.trunc(p.amountCents || 0));
      }
    }
    matchedCents = Math.max(0, matchedCents - (coveredPayments.get(`${p.id}|${doc.id}`) || 0));
    if (matchedCents <= 0) continue;
    settledAllTime += matchedCents;
    if (pDay && pDay <= cutoffDate) {
      settledThroughCutoff += matchedCents;
      clearedBaseThroughCutoff += inBooks(matchedCents);
    }
  }

  const effectiveTotalSettled = doc.status === 'paid' ? Math.max(currentPaidCents, netObligationCents) : currentPaidCents;
  const unattributedSettled = Math.max(0, effectiveTotalSettled - settledAllTime);
  if (unattributedSettled > 0) {
    if (cutoffDate >= generatedDay) {
      settledThroughCutoff += unattributedSettled;
      clearedBaseThroughCutoff += inBooks(unattributedSettled);
    } else if (paidAtDay) {
      if (paidAtDay <= cutoffDate) {
        settledThroughCutoff += unattributedSettled;
        clearedBaseThroughCutoff += inBooks(unattributedSettled);
      }
    } else {
      throw new Error(
        `Historical ${side} aging as of ${cutoffDate} cannot date ${unattributedSettled} settled cents on ${doc.number || doc.id} without payment records.`,
      );
    }
  }

  // below nothing when more was settled by that day than was owed (paid again before the first payment was taken back):
  // the books hold it as a credit of the party, and so does every aging report
  return { cents: netObligationCents - settledThroughCutoff, clearedBaseCents: inBooks(depositAppliedCents(doc)) + clearedBaseThroughCutoff };
}

function certificateChainStatus(summary: AuditChainSummary, verification: AuditChainVerification): string {
  if (summary.state === 'broken') return `BROKEN (${summary.reason})`;
  if (summary.state === 'no-chained-records') return 'NOT CHECKED (no hash-chained records in this package)';
  return `NO TAMPERING FOUND IN THE ${verification.chainedCount} CHAINED RECORDS PRESENT`;
}

/** The head is given only for a chain that verifies; where a broken chain stopped is not the newest record. */
function certificateHead(summary: AuditChainSummary): string {
  if (summary.head) return `${summary.head.hash}${summary.head.seq === null ? '' : ` (record ${summary.head.seq})`}`;
  return summary.state === 'broken' ? '(not given: the chain does not verify)' : '(none: no chained records)';
}

export function buildLenderReadyPackage(
  input: LenderReadyPackageInput,
): { files: EvidenceFile[]; summary: LenderPackageSummary } {
  const currency = booksCurrency(input.workspace);
  // Every book-currency figure is written in the workspace currency's own minor units.
  const bookMoney = csvMoneyForBook(currency);
  const accountById = new Map<string, ChartAccount>();
  for (const acc of input.accounts) {
    accountById.set(acc.id, acc);
  }

  // Cumulative balances up to period.to (for Trial Balance & Balance Sheet)
  // and period movement within [period.from, period.to] (for Income Statement)
  const cumulativeByAccount = new Map<string, { debits: number; credits: number; net: number }>();
  const periodByAccount = new Map<string, { debits: number; credits: number; net: number }>();
  const priorIncomeAndExpenseNetCents = { value: 0 };

  const isProfitSection = (section: ReturnType<typeof classifyStatementSection>) => section === 'revenue' || section === 'cogs' || section === 'expense';
  // an opening balance kept on the account itself counts before every entry, as in every other report
  for (const acc of input.accounts) {
    const opening = openingDebitCents(acc);
    if (opening === 0) continue;
    cumulativeByAccount.set(acc.id, { debits: Math.max(0, opening), credits: Math.max(0, -opening), net: opening });
    if (isProfitSection(classifyStatementSection(acc, opening))) priorIncomeAndExpenseNetCents.value -= opening;
  }

  for (const tx of input.transactions) {
    if (!isPostable(tx)) continue;
    const txDay = String(tx.date || '').slice(0, 10);
    if (!txDay || txDay > input.period.to) continue;
    const inPeriod = txDay >= input.period.from && txDay <= input.period.to;

    for (const line of tx.lines || []) {
      const accId = String(line.accountId || 'unassigned');
      const amt = Math.trunc(lineAmount(line, tx, currency));
      if (amt === 0) continue;

      const cum = cumulativeByAccount.get(accId) || { debits: 0, credits: 0, net: 0 };
      if (amt > 0) cum.debits += amt;
      else cum.credits += Math.abs(amt);
      cum.net += amt;
      cumulativeByAccount.set(accId, cum);

      const acc = accountById.get(accId);
      const isPnl = isProfitSection(classifyStatementSection(acc, amt));

      if (inPeriod) {
        const per = periodByAccount.get(accId) || { debits: 0, credits: 0, net: 0 };
        if (amt > 0) per.debits += amt;
        else per.credits += Math.abs(amt);
        per.net += amt;
        periodByAccount.set(accId, per);
      } else if (isPnl) {
        // Prior-period P&L rolls into Retained Earnings on the Balance Sheet
        // Signed convention: debit > 0, credit < 0 => credit net (-amt) increases retained earnings
        priorIncomeAndExpenseNetCents.value += -amt;
      }
    }
  }

  // 01 — Trial Balance as of period.to
  const sortedAccountIds = [...cumulativeByAccount.keys()].sort((a, b) => {
    const accA = accountById.get(a);
    const accB = accountById.get(b);
    return String(accA?.code || a).localeCompare(String(accB?.code || b));
  });

  let totalDebitsCents = 0;
  let totalCreditsCents = 0;
  const tbRows: string[][] = [];

  for (const accId of sortedAccountIds) {
    const bal = cumulativeByAccount.get(accId)!;
    const acc = accountById.get(accId);
    totalDebitsCents += bal.debits;
    totalCreditsCents += bal.credits;
    tbRows.push([
      acc?.code || '',
      acc?.name || accId,
      acc?.type || 'unclassified',
      bookMoney(bal.debits),
      bookMoney(bal.credits),
      bookMoney(bal.net),
      currency,
    ]);
  }
  tbRows.push([
    '',
    'TOTAL TRIAL BALANCE',
    '',
    bookMoney(totalDebitsCents),
    bookMoney(totalCreditsCents),
    bookMoney(totalDebitsCents - totalCreditsCents),
    currency,
  ]);

  // 02 — Income Statement for [period.from, period.to]
  let revenueCents = 0;
  let expenseCents = 0;
  const isRows: string[][] = [];

  const periodAccountIds = [...periodByAccount.keys()].sort((a, b) => {
    const accA = accountById.get(a);
    const accB = accountById.get(b);
    return String(accA?.code || a).localeCompare(String(accB?.code || b));
  });

  for (const accId of periodAccountIds) {
    const acc = accountById.get(accId);
    const per = periodByAccount.get(accId)!;
    const section = classifyStatementSection(acc, per.net);
    if (section !== 'revenue' && section !== 'cogs' && section !== 'expense') continue;
    if (section === 'revenue') {
      // Revenue / income is credit-normal (-net)
      const rev = -per.net;
      revenueCents += rev;
      isRows.push(['Revenue', acc?.code || '', acc?.name || accId, bookMoney(rev), currency]);
    } else {
      // Cost of Goods Sold and Expense are debit-normal (+net)
      const exp = per.net;
      expenseCents += exp;
      const label = section === 'cogs' ? 'Cost of Goods Sold' : 'Expense';
      isRows.push([label, acc?.code || '', acc?.name || accId, bookMoney(exp), currency]);
    }
  }
  const netIncomeCents = revenueCents - expenseCents;
  isRows.push(['Summary', '', 'Total Revenue', bookMoney(revenueCents), currency]);
  isRows.push(['Summary', '', 'Total Expenses', bookMoney(expenseCents), currency]);
  isRows.push(['Summary', '', 'Net Income', bookMoney(netIncomeCents), currency]);

  // 03 — Balance Sheet as of period.to
  let totalAssetsCents = 0;
  let totalLiabilitiesCents = 0;
  let statedEquityCents = 0;
  const bsRows: string[][] = [];

  for (const accId of sortedAccountIds) {
    const acc = accountById.get(accId);
    const bal = cumulativeByAccount.get(accId)!;
    const section = classifyStatementSection(acc, bal.net);
    if (section === 'revenue' || section === 'cogs' || section === 'expense') continue;
    if (section === 'liability') {
      const liab = -bal.net;
      totalLiabilitiesCents += liab;
      bsRows.push(['Liability', acc?.code || '', acc?.name || accId, bookMoney(liab), currency]);
    } else if (section === 'equity') {
      const eq = -bal.net;
      statedEquityCents += eq;
      bsRows.push(['Equity', acc?.code || '', acc?.name || accId, bookMoney(eq), currency]);
    } else {
      // Asset (or unclassified balance-sheet account): debit-normal (+net)
      totalAssetsCents += bal.net;
      bsRows.push(['Asset', acc?.code || '', acc?.name || accId, bookMoney(bal.net), currency]);
    }
  }

  const retainedEarningsTotalCents = priorIncomeAndExpenseNetCents.value + netIncomeCents;
  if (retainedEarningsTotalCents !== 0 || bsRows.length > 0) {
    bsRows.push(['Equity', 'RE-CURR', 'Retained Earnings & Current Period Net Income', bookMoney(retainedEarningsTotalCents), currency]);
  }
  const totalEquityWithRetainedCents = statedEquityCents + retainedEarningsTotalCents;
  const bsDifferenceCents = totalAssetsCents - (totalLiabilitiesCents + totalEquityWithRetainedCents);
  bsRows.push(['Summary', '', 'Total Assets', bookMoney(totalAssetsCents), currency]);
  bsRows.push(['Summary', '', 'Total Liabilities', bookMoney(totalLiabilitiesCents), currency]);
  bsRows.push(['Summary', '', 'Total Equity (incl. Retained Earnings)', bookMoney(totalEquityWithRetainedCents), currency]);
  bsRows.push(['Summary', '', 'Balance Check (Assets - Liabilities - Equity)', bookMoney(bsDifferenceCents), currency]);

  // 04 — AR & AP Aging reconstructed as of period.to
  const agingRows: string[][] = [];
  let openReceivablesCents = 0;
  let openPayablesCents = 0;
  const generatedDay = String(input.generatedAt || '').slice(0, 10) || input.period.to;

  for (const inv of input.invoices) {
    const open = reconstructDocumentOpenAsOf(inv, 'invoice', input.period.to, generatedDay, input.payments, input.settlementAllocations, currency);
    const dueCents = open.cents;
    if (dueCents === 0) continue;
    const invDate = String(inv.date || '').slice(0, 10);
    // The row keeps the document's own figure in its own currency; the total is converted to home.
    openReceivablesCents += openBaseCents(inv, currency, dueCents, open.clearedBaseCents);
    const dueDay = String(inv.dueDate || inv.date || input.period.to).slice(0, 10);
    const pastDue = dueCents < 0 ? 0 : dayDiff(dueDay, input.period.to);
    agingRows.push([
      'Accounts Receivable',
      inv.number || inv.id,
      inv.customerName || inv.customerId || '',
      invDate,
      dueDay,
      String(Math.max(0, pastDue)),
      agingBucket(pastDue),
      csvMoneyIn(inv.currency || currency)(dueCents),
      inv.currency || currency,
    ]);
  }

  for (const bill of input.bills) {
    const open = reconstructDocumentOpenAsOf(bill, 'bill', input.period.to, generatedDay, input.payments, input.settlementAllocations, currency);
    const dueCents = open.cents;
    if (dueCents === 0) continue;
    const billDate = String(bill.date || '').slice(0, 10);
    openPayablesCents += openBaseCents(bill, currency, dueCents, open.clearedBaseCents);
    const dueDay = String(bill.dueDate || bill.date || input.period.to).slice(0, 10);
    const pastDue = dueCents < 0 ? 0 : dayDiff(dueDay, input.period.to);
    agingRows.push([
      'Accounts Payable',
      bill.number || bill.id,
      bill.vendorName || bill.vendorId || '',
      billDate,
      dueDay,
      String(Math.max(0, pastDue)),
      agingBucket(pastDue),
      csvMoneyIn(bill.currency || currency)(dueCents),
      bill.currency || currency,
    ]);
  }

  // 05 — Bank Reconciliations & Internal Controls
  const controlRows: string[][] = [
    ['Control', 'Hard Period Lock Date', input.workspace.lockDate || 'None', 'Entries on or before this date cannot be altered without lock override'],
    ['Control', 'Soft Period Lock Date', input.workspace.softLockDate || 'None', 'Bookkeepers cannot post on or before this date'],
    ['Control', 'Two-Person Approval Rule', input.workspace.twoPersonRule ? 'Enabled' : 'Disabled', 'Prevents self-approval of documents'],
    ['Control', 'Pay Run Approval', input.workspace.payrollApproval ? 'Enabled' : 'Disabled', 'Requires owner/accountant approval on payroll'],
    ['Control', 'Payroll Posting', input.workspace.payrollPosting === true ? 'Enabled' : 'Disabled', input.workspace.payrollPosting === true ? 'An owner opted in: pay runs post to the ledger' : 'Estimated pay runs are forecasts only and do not post; payroll imported from a provider still posts'],
  ];
  for (const rec of input.reconciliations || []) {
    const r = rec as {
      accountId?: string;
      bankAccountId?: string;
      statementDate?: string;
      statementBalanceCents?: number;
      ledgerBalanceCents?: number;
      reconciledTransactions?: string[];
      reconciledTransactionIds?: string[];
      differenceCents?: number;
    };
    const accId = r.bankAccountId || r.accountId || '';
    const acc = accountById.get(accId);
    const clearedIds = r.reconciledTransactions || r.reconciledTransactionIds || [];
    const stmtBal = Math.trunc(r.statementBalanceCents || 0);
    const diff = r.differenceCents !== undefined
      ? Math.trunc(r.differenceCents)
      : stmtBal - Math.trunc(r.ledgerBalanceCents ?? stmtBal);
    controlRows.push([
      'Bank Reconciliation',
      acc?.name || accId,
      String(r.statementDate || '').slice(0, 10),
      `Statement balance ${bookMoney(stmtBal)} ${currency} · ${clearedIds.length} cleared · diff ${bookMoney(diff)}`,
    ]);
  }

  // 06 — Cryptographic Audit Hash Chain
  const chainVerification = verifyAuditHashChain(input.auditLogs);
  const ledgerAnchor = computeLedgerCloseAnchor(input.transactions, input.period.to, currency);
  // #1319 line 89: the chain is tamper evidence for the records in this package, not proof the trail is complete
  const chainSummary = describeAuditChain(chainVerification, 'all-records', 'en');
  const chainCertificateStatus = certificateChainStatus(chainSummary, chainVerification);

  const sortedAudit = [...input.auditLogs].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  const chainRows = sortedAudit.map(entry => [
    entry.seq !== undefined ? String(entry.seq) : '',
    typeof entry.timestamp === 'string' ? entry.timestamp : '',
    String(entry.uid || ''),
    String(entry.action || ''),
    String(entry.entityType || ''),
    String(entry.entityId || ''),
    String(entry.prevHash || ''),
    String(entry.entryHash || ''),
  ]);

  const scheduleFiles: EvidenceFile[] = [
    csvFile('01-trial-balance.csv', ['Code', 'Account', 'Type', 'Debits', 'Credits', 'Net', 'Currency'], tbRows),
    csvFile('02-income-statement.csv', ['Section', 'Code', 'Account', 'Amount', 'Currency'], isRows),
    csvFile('03-balance-sheet.csv', ['Section', 'Code', 'Account', 'Amount', 'Currency'], bsRows),
    csvFile('04-ar-ap-aging.csv', ['Ledger', 'Document', 'Counterparty', 'Date', 'Due Date', 'Days Past Due', 'Bucket', 'Open Balance', 'Currency'], agingRows),
    csvFile('05-reconciliations-and-controls.csv', ['Category', 'Subject', 'Date or Status', 'Detail'], controlRows),
    csvFile('06-audit-hash-chain.csv', ['Seq', 'Timestamp', 'Actor', 'Action', 'Entity Type', 'Entity Id', 'Prev Hash', 'Entry Hash'], chainRows),
  ];

  const manifestLines = scheduleFiles.map(f => `  ${sha256Hex(f.text)}  ${f.name}`);
  const certificateText = [
    `LENDER-READY FINANCIAL & INTEGRITY PACKAGE — ${input.workspace.name || input.workspace.id}`,
    '================================================================================',
    `Workspace:           ${input.workspace.name || '(unnamed)'} (${input.workspace.id})`,
    `Reporting Period:    ${input.period.from} to ${input.period.to}`,
    `Reporting Currency:  ${currency}`,
    `Generated At:        ${input.generatedAt}`,
    `Prepared By System:  ${BRAND_NAME} Double-Entry Ledger Engine`,
    '',
    'CRYPTOGRAPHIC INTEGRITY ANCHORS (FIPS 180-4 SHA-256)',
    `  Ledger Close Anchor (as of ${input.period.to}): ${ledgerAnchor.sha256}`,
    `  Posted Entries Anchored:                       ${ledgerAnchor.postedEntryCount}`,
    `  Trial Balance Equality:                        ${totalDebitsCents === totalCreditsCents ? 'VERIFIED (Debits == Credits)' : 'OUT OF BALANCE'}`,
    `  Balance Sheet Equality:                        ${bsDifferenceCents === 0 ? 'VERIFIED (Assets == Liabilities + Equity)' : 'OUT OF BALANCE'}`,
    `  Audit Trail Hash-Chain Status:                 ${chainCertificateStatus}`,
    `  Audit Trail Head Hash:                         ${certificateHead(chainSummary)}`,
    `  Chained Audit Entries Checked:                 ${chainVerification.chainedCount} (legacy pre-chain: ${chainVerification.legacyUnchainedCount})`,
    `  Hash-Chain Scope:                              ${chainSummary.limits}`,
    '',
    'KEY FINANCIAL FIGURES',
    `  Period Revenue:                                ${bookMoney(revenueCents)} ${currency}`,
    `  Period Operating Expenses:                     ${bookMoney(expenseCents)} ${currency}`,
    `  Period Net Income:                             ${bookMoney(netIncomeCents)} ${currency}`,
    `  Ending Total Assets:                           ${bookMoney(totalAssetsCents)} ${currency}`,
    `  Ending Total Liabilities:                      ${bookMoney(totalLiabilitiesCents)} ${currency}`,
    `  Ending Total Equity (incl. Retained):          ${bookMoney(totalEquityWithRetainedCents)} ${currency}`,
    `  Open Accounts Receivable:                      ${bookMoney(openReceivablesCents)} ${currency}`,
    `  Open Accounts Payable:                         ${bookMoney(openPayablesCents)} ${currency}`,
    '',
    'SCHEDULE SHA-256 CHECKSUM MANIFEST (verify with `shasum -a 256 -c`)',
    ...manifestLines,
    '',
  ].join('\n');

  const certFile: EvidenceFile = {
    name: '00-INTEGRITY-CERTIFICATE.txt',
    headers: [],
    rows: [],
    text: certificateText,
  };

  return {
    files: [certFile, ...scheduleFiles],
    summary: {
      balancedTrialBalance: totalDebitsCents === totalCreditsCents,
      balancedBalanceSheet: bsDifferenceCents === 0,
      totalDebitsCents,
      totalCreditsCents,
      revenueCents,
      expenseCents,
      netIncomeCents,
      totalAssetsCents,
      totalLiabilitiesCents,
      totalEquityWithRetainedCents,
      openReceivablesCents,
      openPayablesCents,
      ledgerAnchorSha256: ledgerAnchor.sha256,
      auditChainValid: chainVerification.valid,
      auditChainHeadHash: chainVerification.headHash,
    },
  };
}

export function lenderPackageFileName(workspace: Pick<EvidenceWorkspace, 'name' | 'id'>, period: EvidencePeriod): string {
  const clean = (value: string | undefined) => trimChar((value || '')
    .normalize('NFKD').replace(/[^\p{L}\p{N}_-]+/gu, '-'), '-').slice(0, 60);
  const base = clean(workspace.name) || clean(workspace.id) || 'workspace';
  return `${base}-lender-ready-package-${period.from}-to-${period.to}.zip`;
}
