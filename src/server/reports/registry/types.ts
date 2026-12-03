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
  readonly labelFilter?: {
    dimensionId: string;
    value: string;
  };
  readonly sandboxId?: string | null;
}

export interface ReportColumnSpec {
  id: string;
  header: string;
  headerHe?: string;
  kind: ReportColumnKind;
  align?: 'left' | 'right';
}

export interface ReportDrilldownTarget {
  kind: 'account' | 'transaction' | 'party' | 'document';
  targetId: string;
  startDate?: string;
  endDate?: string;
}

export interface ReportRow {
  id: string;
  cells: Record<string, string | number | null>;
  depth?: number;
  emphasis?: 'normal' | 'subtotal' | 'total';
  drilldown?: ReportDrilldownTarget;
}

export interface ReportOutput<TMeta = Record<string, unknown>> {
  reportId: string;
  title: string;
  titleHe?: string;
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

export interface RegisteredReportMetadata {
  id: string;
  title: string;
  titleHe?: string;
  category: ReportCategory;
  description: string;
  columns: readonly ReportColumnSpec[];
  supportedExports: readonly ReportExportFormat[];
  inputSchema: Record<string, unknown>;
}
