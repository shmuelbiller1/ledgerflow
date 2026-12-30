import type { LabelSupport } from '../../../lib/labelExpression';
/**
 * Declarative Report Registry contracts (`#1073 §6 RPT-1`).
 *
 * Pure browser- and server-safe types so UI screens (`<RegisteredReportView />`),
 * the TypeScript SDK (`sdk/ledgerflowClient.ts`), Flo's `run_report` tool, CSV exports,
 * and scheduled report digests share a single contract and never drift (`AUD-01`).
 */
import type { ReportProvenance } from '../../../lib/reportProvenance';

export type ReportCategory =
  | 'financial_statement'
  | 'receivables'
  | 'payables'
  | 'ledger'
  | 'tax_and_compliance';

export type ReportColumnKind =
  | 'text'
  | 'date'
  | 'money_cents'
  | 'integer'
  | 'percent_bps';

export type ReportExportFormat = 'json' | 'csv' | 'xlsx';

export interface ReportScope {
  readonly workspaceId: string;
  readonly baseCurrency: string;
  readonly timezone: string;
  readonly fiscalYearStartMonth: number;
  readonly basis: 'accrual' | 'cash';
  readonly period?: {
    startDate?: string;
    endDate?: string;
    asOfDate?: string;
  };
  /**
   * RCC-1: the label filter the figures follow (labelledReports.ts `LabelScopeNote`): its canonical text form, the
   * filter in words, and whether the figures are period activity or labelled entries since the beginning (a balance
   * without the accounts' own opening balances, which carry no label).
   */
  readonly labelFilter?: {
    expression: string;
    description: string;
    completeness: 'activity' | 'labelled-history';
    accountOpeningsExcluded: number;
    note: string;
    company?: boolean;
  };
  readonly sandboxId?: string | null;
}

export interface ReportColumnSpec {
  id: string;
  header: string;
  headerHe?: string;
  headerEs?: string;
  kind: ReportColumnKind;
  align?: 'left' | 'right';
}

export interface ReportDrilldownTarget {
  kind: 'account' | 'transaction' | 'party' | 'document';
  targetId: string;
  /** which record a `document` is, so the row opens that record */
  recordType?: 'invoice' | 'bill' | 'creditNote' | 'vendorCredit';
  startDate?: string;
  endDate?: string;
}

export interface ReportRow {
  id: string;
  cells: Record<string, string | number | null>;
  /** what a person reads in place of a cell's own text, in each language; `cells` keeps what a program reads */
  cellWords?: Record<string, { en: string; he: string; es: string }>;
  depth?: number;
  emphasis?: 'normal' | 'subtotal' | 'total';
  drilldown?: ReportDrilldownTarget;
}

export interface ReportOutput<TMeta = Record<string, unknown>> {
  reportId: string;
  title: string;
  titleHe?: string;
  titleEs?: string;
  category: ReportCategory;
  scope: ReportScope;
  generatedAt: string;
  columns: readonly ReportColumnSpec[];
  rows: readonly ReportRow[];
  totals?: Record<string, string | number | null>;
  emptyMessage: string;
  metadata?: TMeta;
  provenance: ReportProvenance;
}

/**
 * RCC-1: what a report promises its consumers (screens, exports, Flo, the API), declared once beside its parameters.
 * `docs/REPORT_FILTER_COVERAGE.md` is generated from these and the older routes' contracts
 * (server/reports/reportContracts.ts), and a test keeps the declaration, the parameter schema and the document in step.
 */
export interface ReportContract {
  /** `period`: startDate/endDate activity; `as-of`: a balance at a date; `none`: no date filter */
  readonly dates: 'period' | 'as-of' | 'none';
  /** the bases it can compute (a parameter `basis` when more than one) */
  readonly basis: readonly ('accrual' | 'cash')[];
  /** every amount is in the workspace's base currency, converted per line; a workspace without one is refused */
  readonly currency: 'workspace-base';
  /** `activity` (movements in the period), `balance` (as of a date), `documents` (open or issued documents) */
  readonly figures: 'activity' | 'balance' | 'documents' | 'activity-and-balance';
  /** without a label filter: whether the accounts' own opening balances are in the figures */
  readonly openingBalances: 'not-applicable' | 'included';
  /**
   * Label filters (`labels` parameter) it can honour, or false: then a label parameter is refused (strict schema).
   * `openingBalancesWithLabels`: a labelled balance leaves out the accounts' own opening balances (they carry no label).
   */
  readonly labels: false | {
    readonly support: LabelSupport;
    readonly openingBalancesWithLabels: 'not-applicable' | 'excluded-unattributable';
    /** a basis on which labels are refused */
    readonly refusedOnBasis?: readonly ('accrual' | 'cash')[];
  };
  /** anything else a consumer must know */
  readonly notes?: string;
}

export interface RegisteredReportMetadata {
  id: string;
  title: string;
  titleHe?: string;
  titleEs?: string;
  category: ReportCategory;
  description: string;
  columns: readonly ReportColumnSpec[];
  supportedExports: readonly ReportExportFormat[];
  inputSchema: Record<string, unknown>;
  /** RCC-1: dates, basis, currency, figures, opening balances and label support (registeredReportCore.ts `ReportContract`) */
  contract: ReportContract;
}
