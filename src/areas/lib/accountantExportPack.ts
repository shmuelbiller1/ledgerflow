/**
 * E-58: the accountant export pack — trial balance, general ledger, A/R, A/P and tax liability by
 * period, built from the same figures the screens show and written as spreadsheet-safe CSV files
 * (UTF-8 byte-order mark) in one ZIP.
 *
 * Read-only presentation: the arithmetic is the existing pure report code (`computeTrialBalance`,
 * `computeGeneralLedger`, `computePartyAging`, `buildTaxReturn`), so the pack can never disagree
 * with the screens by using a second formula. Nothing here posts, files, or changes a record.
 *
 * Limits, stated on the screen and in the pack's README:
 * - the browser holds a capped copy of each list (src/lib/ledgerCollections.ts); a list that hit
 *   its limit blocks the download instead of shipping an incomplete pack;
 * - A/R and A/P show what is still open on the export day, not the balance at the period end
 *   (open documents are current state, not a dated snapshot);
 * - tax liability is grouped by calendar month inside the chosen period, using the Tax return
 *   screen's rules (draft and voided documents left out, home currency).
 */
import { computeGeneralLedger, computeTrialBalance } from '../server/reports/computeReports';
import { computePartyAging } from './aging';
import type { PartyAgingRow } from './aging';
import { csvMoneyForBook, toCsv } from './csvExport';
import type { CsvValue } from './csvExport';
import { buildTaxReturn } from './taxReturnDocs';
import type { TaxableDocument } from './taxReturnDocs';
import { purchaseTaxClaimable, type PurchaseTaxBooks } from './tax/purchaseTax';
import { makeStoredZip } from './workspaceArchive';
import type { Bill, ChartAccount, CreditNote, Customer, Invoice, Transaction, Vendor, VendorCredit } from '../types';
import { customFieldColumns, customFieldCsvRow, type CustomFieldDef } from './customFields';
import { trimChar } from './textShape';
import { reportWords } from '../locales/areas/report-words';

export const ACCOUNTANT_PACK_FORMAT = 'ledgerflow-accountant-pack-v1';
/** More general-ledger lines than this in one pack is refused: narrow the period instead. */
export const ACCOUNTANT_PACK_MAX_LEDGER_ROWS = 100000;

export type AccountantSectionKey = 'trial-balance' | 'general-ledger' | 'receivables' | 'payables' | 'tax-by-period';

export interface AccountantPackSection {
  key: AccountantSectionKey;
  title: string;
  /** file inside the ZIP (no folder) */
  fileName: string;
  headers: string[];
  rows: CsvValue[][];
  /** what the section does not show */
  notes: string[];
}

export interface AccountantPackTotals {
  debitCents: number;
  creditCents: number;
  /** what is still open on the aging day */
  receivableCents: number;
  payableCents: number;
  /** collected minus reclaimable over the whole period (negative: to reclaim) */
  taxDueCents: number;
}

export interface AccountantPack {
  format: typeof ACCOUNTANT_PACK_FORMAT;
  workspaceName: string;
  currency: string;
  startDate: string;
  endDate: string;
  /** day the A/R and A/P open balances were read (YYYY-MM-DD) */
  asOfDate: string;
  generatedAt: string;
  sections: AccountantPackSection[];
  warnings: string[];
  totals: AccountantPackTotals;
}

export interface AccountantPackInput {
  /** where the business is, to know whether the tax on its bills can be claimed back */
  books: PurchaseTaxBooks | null | undefined;
  workspaceName: string;
  currency: string;
  startDate: string;
  endDate: string;
  asOfDate: string;
  generatedAt: string;
  accounts: ChartAccount[];
  transactions: Transaction[];
  invoices: Invoice[];
  bills: Bill[];
  customers: Customer[];
  vendors: Vendor[];
  creditNotes?: CreditNote[];
  vendorCredits?: VendorCredit[];
  /** the owner's own fields; those of entries are the last columns of the ledger */
  customFields?: CustomFieldDef[];
  /** show chart-of-accounts rows with no opening balance and no movement (default: leave them out) */
  includeEmptyAccounts?: boolean;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;

/** `2026-01-31` → `2026-01`. */
function monthOf(iso: string): string {
  return iso.slice(0, 7);
}

/** Last day of a `YYYY-MM` month, without a Date object (no time zone can move it). */
export function monthEndISO(month: string): string {
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));
  const lengths = [31, (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return `${month}-${String(lengths[monthNumber - 1] ?? 30).padStart(2, '0')}`;
}

/** The calendar months that overlap [startDate, endDate], clipped to it. */
export function packMonths(startDate: string, endDate: string): Array<{ month: string; from: string; to: string }> {
  if (!DAY.test(startDate) || !DAY.test(endDate) || startDate > endDate) throw new Error(reportWords.t('accountantExportPack.chooseValidPeriodStartDate'));
  const months: Array<{ month: string; from: string; to: string }> = [];
  let month = monthOf(startDate);
  while (month <= monthOf(endDate)) {
    if (!MONTH.test(month)) throw new Error(reportWords.t('accountantExportPack.chooseValidPeriod'));
    const from = `${month}-01`;
    const to = monthEndISO(month);
    months.push({
      month,
      from: from < startDate ? startDate : from,
      to: to > endDate ? endDate : to,
    });
    const year = Number(month.slice(0, 4));
    const next = Number(month.slice(5, 7)) + 1;
    month = next > 12 ? `${year + 1}-01` : `${month.slice(0, 4)}-${String(next).padStart(2, '0')}`;
    if (months.length > 600) throw new Error(reportWords.t('accountantExportPack.periodLongerThan50Years'));
  }
  return months;
}

/** A file-name-safe workspace name: `Galil Design` → `galil-design`. */
export function packSlug(name: string): string {
  const slug = trimChar((name || '').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-'), '-').toLowerCase().slice(0, 40);
  return slug || 'workspace';
}

export function accountantPackFileName(pack: Pick<AccountantPack, 'workspaceName' | 'startDate' | 'endDate'>): string {
  return `accountant-pack-${packSlug(pack.workspaceName)}-${pack.startDate}-to-${pack.endDate}.zip`;
}

function moneyHeader(currency: string): string {
  return currency || reportWords.t('accountantExportPack.baseCurrency');
}

function trialBalanceSection(input: AccountantPackInput): { section: AccountantPackSection; totalDebit: number; totalCredit: number; isBalanced: boolean } {
  const money = csvMoneyForBook(input.currency);
  const currency = moneyHeader(input.currency);
  const balance = computeTrialBalance(input.accounts, input.transactions, input.endDate, undefined, input.currency);
  const keep = (row: { debit: number; credit: number; netSigned: number }) =>
    input.includeEmptyAccounts || row.debit !== 0 || row.credit !== 0 || row.netSigned !== 0;
  const rows = balance.accounts
    .filter(keep)
    .sort((a, b) => (a.code || a.name).localeCompare(b.code || b.name) || a.name.localeCompare(b.name));
  const totalDebit = rows.reduce((sum, row) => sum + row.debit, 0);
  const totalCredit = rows.reduce((sum, row) => sum + row.credit, 0);
  return {
    totalDebit,
    totalCredit,
    isBalanced: balance.isBalanced,
    section: {
      key: 'trial-balance',
      title: reportWords.t('accountantExportPack.trialBalance'),
      fileName: 'trial-balance.csv',
      headers: ['Account code', 'Account name', 'Type', `Debit (${currency})`, `Credit (${currency})`, `Balance in account direction (${currency})`],
      rows: [
        ...rows.map(row => [row.code || '', row.name, row.type, money(row.debit), money(row.credit), money(row.netSigned)]),
        ['', 'Total', '', money(totalDebit), money(totalCredit), ''],
      ],
      notes: [
        reportWords.t('accountantExportPack.asPostedEntriesOnlyDraft', { endDate: input.endDate }),
        input.includeEmptyAccounts ? reportWords.t('accountantExportPack.everyAccountChartListed') : reportWords.t('accountantExportPack.accountsNoOpeningBalanceNo'),
        reportWords.t('accountantExportPack.openingBalancesUseAccountsOwn'),
      ],
    },
  };
}

function generalLedgerSection(input: AccountantPackInput): { section: AccountantPackSection; rows: number } {
  const money = csvMoneyForBook(input.currency);
  const currency = moneyHeader(input.currency);
  const ledger = computeGeneralLedger(input.accounts, input.transactions, input.startDate, input.endDate, undefined, undefined, input.currency);
  const fields = input.customFields || [];
  const blank = customFieldColumns(fields, 'journal').map(() => '');
  const rows: CsvValue[][] = [];
  for (const account of ledger.accounts) {
    const code = account.accountCode || '';
    const name = account.accountName;
    const moved = account.openingBalanceCents !== 0 || account.entries.length > 0 || account.periodDebitsCents !== 0 || account.periodCreditsCents !== 0;
    if (!moved) continue;
    rows.push([code, name, '', 'Opening balance', '', '', '', '', '', money(account.openingBalanceCents), ...blank]);
    for (const entry of account.entries) {
      rows.push([
        code, name, entry.date, 'Entry', entry.transactionId || '', entry.description || '', entry.reference || '',
        entry.debitCents ? money(entry.debitCents) : '', entry.creditCents ? money(entry.creditCents) : '',
        money(entry.runningBalanceCents), ...customFieldCsvRow(fields, 'journal', entry.own),
      ]);
    }
    rows.push([
      code, name, '', `Account total ${input.startDate} to ${input.endDate}`, '', '', '', '', '',
      money(account.endingBalanceCents), ...blank,
    ]);
    if (rows.length > ACCOUNTANT_PACK_MAX_LEDGER_ROWS) {
      throw new Error(reportWords.t('accountantExportPack.periodHasMoreThanLedger', { accountantPackMaxLedgerRows: ACCOUNTANT_PACK_MAX_LEDGER_ROWS.toLocaleString('en-US') }));
    }
  }
  return {
    rows: rows.length,
    section: {
      key: 'general-ledger',
      title: reportWords.t('accountantExportPack.generalLedger'),
      fileName: 'general-ledger.csv',
      headers: ['Account code', 'Account name', 'Date', 'Row type', 'Transaction', 'Description', 'Reference', `Debit (${currency})`, `Credit (${currency})`, `Running balance (${currency})`, ...customFieldColumns(fields, 'journal').map(field => field.label)],
      rows,
      notes: [
        reportWords.t('accountantExportPack.postedEntriesFromOneBlock', { startDate: input.startDate, endDate: input.endDate }),
        reportWords.t('accountantExportPack.accountTotalRowCarriesClosing'),
        reportWords.t('accountantExportPack.rowsFollowGeneralLedgerScreen'),
      ],
    },
  };
}

function agingRows(rows: PartyAgingRow[], money: (cents: number) => string): CsvValue[][] {
  return rows.map(row => [
    row.partyName,
    money(row.buckets.current), money(row.buckets.d1_30), money(row.buckets.d31_60),
    money(row.buckets.d61_90), money(row.buckets.d90plus), money(row.total),
  ]);
}

function agingSection(
  key: 'receivables' | 'payables',
  input: AccountantPackInput,
): { section: AccountantPackSection; total: number } {
  const currency = moneyHeader(input.currency);
  const money = csvMoneyForBook(input.currency);
  const side = key === 'receivables' ? 'customer' : 'vendor';
  const parties = side === 'customer' ? input.customers : input.vendors;
  const documents = side === 'customer' ? input.invoices : input.bills;
  const rows = computePartyAging(
    parties.map(party => ({ id: party.id, name: party.name })),
    documents as Array<Invoice | Bill>,
    side,
    input.asOfDate,
    input.currency,
  );
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const buckets = rows.reduce(
    (sum, row) => sum + row.buckets.current + row.buckets.d1_30 + row.buckets.d31_60 + row.buckets.d61_90 + row.buckets.d90plus,
    0,
  );
  return {
    total,
    section: {
      key,
      title: key === 'receivables' ? reportWords.t('accountantExportPack.accountsReceivable') : reportWords.t('accountantExportPack.accountsPayable'),
      fileName: key === 'receivables' ? 'accounts-receivable.csv' : 'accounts-payable.csv',
      headers: [
        side === 'customer' ? 'Customer' : 'Vendor',
        `Not yet due (${currency})`, `1–30 days (${currency})`, `31–60 days (${currency})`,
        `61–90 days (${currency})`, `Over 90 days (${currency})`, `Total (${currency})`,
      ],
      rows: [...agingRows(rows, money), [
        'Total',
        money(rows.reduce((sum, row) => sum + row.buckets.current, 0)),
        money(rows.reduce((sum, row) => sum + row.buckets.d1_30, 0)),
        money(rows.reduce((sum, row) => sum + row.buckets.d31_60, 0)),
        money(rows.reduce((sum, row) => sum + row.buckets.d61_90, 0)),
        money(rows.reduce((sum, row) => sum + row.buckets.d90plus, 0)),
        money(buckets),
      ]],
      notes: [
        reportWords.t('accountantExportPack.whatStillOpenHomeCurrency', { asOfDate: input.asOfDate, endDate: input.endDate }),
        reportWords.t('accountantExportPack.openDocumentsOnlyAfterDeposits'),
        key === 'receivables' ? reportWords.t('accountantExportPack.customersNothingOpenLeftOut') : reportWords.t('accountantExportPack.vendorsNothingOpenLeftOut'),
      ],
    },
  };
}

function taxSection(input: AccountantPackInput): { section: AccountantPackSection; total: number } {
  const money = csvMoneyForBook(input.currency);
  const currency = moneyHeader(input.currency);
  const months = packMonths(input.startDate, input.endDate);
  const rows: CsvValue[][] = [];
  const totals = { documents: 0, output: 0, reverse: 0, due: 0, reclaimable: 0, net: 0, sales: 0, purchases: 0 };
  for (const month of months) {
    const taxReturn = buildTaxReturn({
      invoices: input.invoices as unknown as TaxableDocument[],
      bills: input.bills as unknown as TaxableDocument[],
      creditNotes: (input.creditNotes || []) as unknown as TaxableDocument[],
      vendorCredits: (input.vendorCredits || []) as unknown as TaxableDocument[],
      startDate: month.from,
      endDate: month.to,
      baseCurrency: input.currency || undefined,
      claimable: doc => purchaseTaxClaimable(input.books, doc),
    });
    const box = (key: string) => taxReturn.boxes.find(b => b.key === key)?.cents ?? 0;
    const values = {
      documents: taxReturn.documentCount,
      output: box('1'), reverse: box('2'), due: box('3'), reclaimable: box('4'), net: box('5'), sales: box('6'), purchases: box('7'),
    };
    totals.documents += values.documents;
    totals.output += values.output;
    totals.reverse += values.reverse;
    totals.due += values.due;
    totals.reclaimable += values.reclaimable;
    totals.net += values.net;
    totals.sales += values.sales;
    totals.purchases += values.purchases;
    rows.push([
      month.month, month.from, month.to, String(values.documents),
      money(values.output), money(values.reverse), money(values.due), money(values.reclaimable), money(values.net),
      money(values.sales), money(values.purchases),
    ]);
  }
  rows.push([
    'Total', input.startDate, input.endDate, String(totals.documents),
    money(totals.output), money(totals.reverse), money(totals.due), money(totals.reclaimable), money(totals.net),
    money(totals.sales), money(totals.purchases),
  ]);
  return {
    total: totals.net,
    section: {
      key: 'tax-by-period',
      title: reportWords.t('accountantExportPack.taxLiabilityPeriod'),
      fileName: 'tax-liability-by-period.csv',
      headers: [
        'Period', 'From', 'To', 'Documents',
        `Tax on sales (${currency})`, `Reverse-charge tax (${currency})`, `Total tax due (${currency})`,
        `Tax reclaimable (${currency})`, `Net tax, negative to reclaim (${currency})`,
        `Sales excluding tax (${currency})`, `Purchases excluding tax (${currency})`,
      ],
      rows,
      notes: [
        reportWords.t('accountantExportPack.calendarMonthsInsideChosenPeriod'),
        reportWords.t('accountantExportPack.draftVoidedDocumentsLeftOut'),
        reportWords.t('accountantExportPack.documentCountedMonthItsDate'),
      ],
    },
  };
}

/** Builds every section. Throws with a readable message when a period is invalid or the ledger is too large. */
export function buildAccountantPack(input: AccountantPackInput): AccountantPack {
  if (!DAY.test(input.startDate) || !DAY.test(input.endDate)) throw new Error(reportWords.t('accountantExportPack.chooseStartEndDatePack'));
  if (input.startDate > input.endDate) throw new Error(reportWords.t('accountantExportPack.startDateMustNotBe'));
  if (!DAY.test(input.asOfDate)) throw new Error(reportWords.t('accountantExportPack.agingDateNotValidDate'));

  const trial = trialBalanceSection(input);
  const ledger = generalLedgerSection(input);
  const receivables = agingSection('receivables', input);
  const payables = agingSection('payables', input);
  const tax = taxSection(input);

  const warnings: string[] = [];
  if (!trial.isBalanced) {
    warnings.push(reportWords.t('accountantExportPack.trialBalanceDoesNotBalance', { endDate: input.endDate }));
  }
  if (trial.totalDebit === 0 && trial.totalCredit === 0) {
    warnings.push(reportWords.t('accountantExportPack.noPostedEntryFallsPeriod'));
  }
  if (input.invoices.length + input.bills.length === 0) {
    warnings.push(reportWords.t('accountantExportPack.noInvoiceBillLoadedWorkspace'));
  }

  return {
    format: ACCOUNTANT_PACK_FORMAT,
    workspaceName: input.workspaceName,
    currency: input.currency,
    startDate: input.startDate,
    endDate: input.endDate,
    asOfDate: input.asOfDate,
    generatedAt: input.generatedAt,
    sections: [trial.section, ledger.section, receivables.section, payables.section, tax.section],
    warnings,
    totals: {
      debitCents: trial.totalDebit,
      creditCents: trial.totalCredit,
      receivableCents: receivables.total,
      payableCents: payables.total,
      taxDueCents: tax.total,
    },
  };
}

/** One section as CSV text (no byte-order mark; `packCsvFiles` adds it for files). */
export function sectionCsv(section: AccountantPackSection): string {
  return toCsv(section.headers, section.rows);
}

/** The README that travels with the CSVs: who, when, what is included and what is not. */
export function packReadme(pack: AccountantPack): string {
  const money = (cents: number) => csvMoneyForBook(pack.currency)(cents);
  const trial = { debits: money(pack.totals.debitCents), credits: money(pack.totals.creditCents) };
  const lines = [
    reportWords.t('accountantExportPack.readmeTitle', { workspaceName: pack.workspaceName }),
    '',
    reportWords.t('accountantExportPack.readmePeriod', { startDate: pack.startDate, endDate: pack.endDate }),
    reportWords.t('accountantExportPack.readmeOpenBalances', { asOfDate: pack.asOfDate }),
    reportWords.t('accountantExportPack.currency', { currency: pack.currency }),
    reportWords.t('accountantExportPack.generated', { generatedAt: pack.generatedAt }),
    reportWords.t('accountantExportPack.format', { format: pack.format }),
    '',
    reportWords.t('accountantExportPack.readmeFiles'),
    ...pack.sections.map(section => `- ${section.fileName}: ${section.title}`),
    '',
    reportWords.t('accountantExportPack.crossChecks'),
    ...[
      pack.totals.debitCents === pack.totals.creditCents ? reportWords.t('accountantExportPack.readmeTrialBalanceEqual', trial) : reportWords.t('accountantExportPack.readmeTrialBalanceNotEqual', trial),
      reportWords.t('accountantExportPack.readmeOpenTotals', { receivable: money(pack.totals.receivableCents), payable: money(pack.totals.payableCents) }),
      reportWords.t('accountantExportPack.readmeTaxLiability', { taxDue: money(pack.totals.taxDueCents) }),
    ].map(line => `- ${line}`),
    '',
    reportWords.t('accountantExportPack.readmeNotTitle'),
    ...[reportWords.t('accountantExportPack.readmeNotRecords'), reportWords.t('accountantExportPack.readmeNotSnapshot'), reportWords.t('accountantExportPack.readmeNotReturn'), reportWords.t('accountantExportPack.readmeNotFiling')].map(line => `- ${line}`),
    '',
  ];
  if (pack.warnings.length) {
    lines.push(reportWords.t('accountantExportPack.readmeWarnings'), ...pack.warnings.map(warning => `- ${warning}`), '');
  }
  for (const section of pack.sections) {
    lines.push(`${section.title} (${section.fileName})`, ...section.notes.map(note => `- ${note}`), '');
  }
  return lines.join('\n');
}

export interface PackFile { path: string; content: string }

/** The ZIP entries: one CSV per section plus the README, all inside one folder. */
export function packCsvFiles(pack: AccountantPack): PackFile[] {
  const folder = `accountant-pack-${packSlug(pack.workspaceName)}-${pack.startDate}-to-${pack.endDate}`;
  return [
    { path: `${folder}/README.txt`, content: packReadme(pack) },
    ...pack.sections.map(section => ({ path: `${folder}/${section.fileName}`, content: '\uFEFF' + sectionCsv(section) })),
  ];
}

/** The whole pack as one downloadable ZIP (stored entries, no dependency). */
export function accountantPackZip(pack: AccountantPack): Blob {
  return makeStoredZip(packCsvFiles(pack));
}
