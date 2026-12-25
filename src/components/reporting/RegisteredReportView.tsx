import { registeredReportScreens } from '../../locales/both/registered-report-screens';
import React, { useMemo, useState } from 'react';
import { Download, ExternalLink, RefreshCw } from 'lucide-react';
import { RowTable, type RowTableColumns } from '../ui/RowTable';
import { downloadCsv } from '../../lib/csvExport';
import { describeProvenance } from '../../lib/reportProvenance';
import {
  buildRegisteredReportCsvTable,
  formatRegisteredReportCsv,
  formatRegisteredReportNote,
  formatReportCellText,
  type ReportDrilldownTarget,
  type ReportOutput,
  type ReportRow,
} from '../../server/reports/registry';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { isRtl as isRtlLanguage, localized, type Language } from '../../locales/config';

export interface RegisteredReportViewProps {
  output: ReportOutput | null;
  loading?: boolean;
  errorMessage?: string | null;
  locale?: Language;
  onRefresh?: () => void;
  onDrilldown?: (target: ReportDrilldownTarget) => void;
  onDownloadCsv?: (csv: string, filename: string) => void;
  onDownloadXlsx?: (output: ReportOutput, filename: string) => void | Promise<void>;
}

/**
 * Shared declarative renderer for any `defineReport()` output (`#1073 §6 RPT-1`).
 *
 * Uses `RowTable` exclusively (zero hand-drawn HTML table elements), surfaces provenance
 * (`describeProvenance`), supports EN/HE headers, row drilldowns, and zero-drift CSV export.
 */
export function RegisteredReportView({
  output,
  loading = false,
  errorMessage = null,
  locale = 'en',
  onRefresh,
  onDrilldown,
  onDownloadCsv,
  onDownloadXlsx,
}: RegisteredReportViewProps): React.ReactElement {
  const t = useArea(reportingWords);
  const rtl = isRtlLanguage(locale);
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  const displayRows: ReportRow[] = useMemo(() => {
    if (!output) return [];
    if (output.rows.length === 0) return [];
    if (!output.totals) return [...output.rows];
    return [
      ...output.rows,
      {
        id: '__report_totals__',
        emphasis: 'total',
        cells: output.totals,
      },
    ];
  }, [output]);

  const columns: RowTableColumns<ReportRow> = useMemo(() => {
    if (!output) return [];
    const baseCurrency = output.scope.baseCurrency;
    const mapped: RowTableColumns<ReportRow> = output.columns.map((col, index) => ({
      header: col.headerHe ? localized({ en: col.header, he: col.headerHe }, locale) : col.header,
      align: col.align ?? (col.kind === 'money_cents' || col.kind === 'integer' || col.kind === 'percent_bps' ? 'right' : 'left'),
      rowHeader: index === 0,
      className: col.kind === 'money_cents' ? 'tabular-nums py-2 px-3' : 'py-2 px-3',
      cell: (row: ReportRow) => {
        const text = formatReportCellText(row.cells[col.id], col, baseCurrency);
        if (index === 0 && row.depth && row.depth > 0) {
          return (
            <span style={{ paddingInlineStart: `${row.depth * 14}px` }}>
              {text}
            </span>
          );
        }
        return text;
      },
    }));

    if (onDrilldown && output.rows.some(r => r.drilldown)) {
      return [
        ...mapped,
        {
          header: registeredReportScreens.t('registeredReportView.inspect', undefined, locale),
          align: 'right' as const,
          className: 'py-2 px-2',
          cell: (row: ReportRow) =>
            row.drilldown ? (
              <button
                type="button"
                onClick={() => onDrilldown(row.drilldown!)}
                className="inline-flex items-center gap-1 text-xs underline hover:opacity-80"
                aria-label={`${registeredReportScreens.t('registeredReportView.drillDownInto', undefined, locale)} ${String(row.cells[output.columns[0]?.id ?? ''] ?? row.id)}`}
              >
                <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            ) : null,
        },
      ];
    }

    return mapped;
  }, [output, locale, onDrilldown]);

  if (loading && !output) {
    return (
      <div
        role="status"
        aria-live="polite"
        dir={rtl ? 'rtl' : 'ltr'}
        className="rounded-lg border border-[var(--line)] p-6 text-sm text-[var(--muted)]"
      >
        {registeredReportScreens.t('registeredReportView.loadingReport', undefined, locale)}
      </div>
    );
  }

  if (errorMessage) {
    return (
      <div
        role="alert"
        dir={rtl ? 'rtl' : 'ltr'}
        className="rounded-lg border border-[var(--neg)]/30 bg-[var(--neg)]/10 p-4 text-sm text-[var(--neg)]"
      >
        {errorMessage}
      </div>
    );
  }

  if (!output) {
    return (
      <div
        dir={rtl ? 'rtl' : 'ltr'}
        className="rounded-lg border border-[var(--line)] p-6 text-sm text-[var(--muted)]"
      >
        {registeredReportScreens.t('registeredReportView.selectReportView', undefined, locale)}
      </div>
    );
  }

  const title = output.titleHe ? localized({ en: output.title, he: output.titleHe }, locale) : output.title;
  const provenanceWords = describeProvenance(output.provenance);

  const handleExport = () => {
    const filename = `${output.reportId}-${output.generatedAt.slice(0, 10)}.csv`;
    if (onDownloadCsv) {
      onDownloadCsv(formatRegisteredReportCsv(output, locale), filename);
      return;
    }
    const { headers, rows } = buildRegisteredReportCsvTable(output, locale);
    downloadCsv(filename, headers, rows);
  };

  const handleExportXlsx = async () => {
    if (!onDownloadXlsx || exportingXlsx) return;
    const filename = `${output.reportId}-${output.generatedAt.slice(0, 10)}.xlsx`;
    setExportingXlsx(true);
    setExportError(null);
    try {
      await onDownloadXlsx(output, filename);
      return true;
    } catch (err) {
      setExportError(err instanceof Error ? err.message : t('registeredReportView.excelExportFailed'));
      return false;
    } finally {
      setExportingXlsx(false);
    }
  };

  return (
    <section
      dir={rtl ? 'rtl' : 'ltr'}
      aria-label={title}
      className="space-y-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--line)] pb-3">
        <div>
          <h2 className="text-base font-semibold text-[var(--ink)]">{title}</h2>
          <p className="text-xs text-[var(--muted)]" title={provenanceWords.detail}>
            {output.scope.baseCurrency} · {output.scope.basis === 'cash' ? (registeredReportScreens.t('registeredReportView.cashBasis', undefined, locale)) : (registeredReportScreens.t('registeredReportView.accrualBasis', undefined, locale))} · {provenanceWords.headline}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {onRefresh ? (
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-xs text-[var(--ink)] hover:bg-[var(--surface-muted)]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{registeredReportScreens.t('registeredReportView.refresh', undefined, locale)}</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={handleExport}
            className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-xs text-[var(--ink)] hover:bg-[var(--surface-muted)]"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t('registeredReportView.csv')}</span>
          </button>
          {onDownloadXlsx ? (
            <button
              type="button"
              disabled={exportingXlsx}
              onClick={() => { void handleExportXlsx(); }}
              className="inline-flex items-center gap-1.5 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-xs text-[var(--ink)] hover:bg-[var(--surface-muted)] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('registeredReportView.excel')}</span>
            </button>
          ) : null}
        </div>
      </header>

      {exportError ? (
        <p role="alert" className="text-xs text-[var(--neg)]">
          {exportError}
        </p>
      ) : null}

      <RowTable
        caption={title}
        rows={displayRows}
        columns={columns}
        rowKey={row => row.id}
        rowClassName={row =>
          row.emphasis === 'total'
            ? 'border-t-2 border-[var(--ink)] font-semibold bg-[var(--surface-muted)]'
            : row.emphasis === 'subtotal'
              ? 'font-medium bg-[var(--surface-muted)]/50'
              : ''
        }
        empty={
          <p className="py-6 text-center text-sm text-[var(--muted)]">
            {output.emptyMessage}
          </p>
        }
      />

      {output.notes?.length ? (
        <div className="space-y-1 text-xs text-[var(--muted)]">
          {output.notes.map(note => (
            <p key={`${note.kind}:${note.side}:${note.openCreditsCents}:${note.netTotalCents}`}>
              {formatRegisteredReportNote(note, locale, output.scope.baseCurrency)}
            </p>
          ))}
        </div>
      ) : null}
    </section>
  );
}
