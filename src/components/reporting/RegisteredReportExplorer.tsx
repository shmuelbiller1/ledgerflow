import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { runBlobCommand, runCommand } from '../../lib/runCommand';
import type { ReportOutput } from '../../server/reports/registry';
import { useAuthStore } from '../../stores/useAuthStore';
import { RegisteredReportView } from './RegisteredReportView';
import { reportingWords } from '../../locales/areas/reporting';

export interface RegisteredReportExplorerProps {
  activeTab?: string;
  startDate: string;
  endDate: string;
  onClose: () => void;
}

interface CatalogOption {
  id: string;
  title: string;
  titleHe?: string;
}

const DEFAULT_CANONICAL_REPORTS: readonly CatalogOption[] = [
  { id: 'profit-and-loss', get title() { return reportingWords.t('registeredReportExplorer.profitLoss'); }, titleHe: 'רווח והפסד' },
  { id: 'balance-sheet', get title() { return reportingWords.t('registeredReportExplorer.balanceSheet'); }, titleHe: 'מאזן' },
  { id: 'trial-balance', get title() { return reportingWords.t('registeredReportExplorer.trialBalance'); }, titleHe: 'מאזן בוחן' },
  { id: 'cash-flow-statement', get title() { return reportingWords.t('registeredReportExplorer.cashFlowStatement'); }, titleHe: 'תזרים מזומנים' },
  { id: 'general-ledger', get title() { return reportingWords.t('registeredReportExplorer.generalLedger'); }, titleHe: 'כרטסת חשבונות (ספר ראשי)' },
  { id: 'ar-aging-summary', get title() { return reportingWords.t('registeredReportExplorer.accountsReceivableAgingSummary'); }, titleHe: 'גיול חובות לקוחות' },
  { id: 'ap-aging-summary', get title() { return reportingWords.t('registeredReportExplorer.accountsPayableAgingSummary'); }, titleHe: 'גיול חובות ספקים' },
  { id: 'sales-by-customer', get title() { return reportingWords.t('registeredReportExplorer.salesCustomer'); }, titleHe: 'מכירות לפי לקוח' },
  { id: 'expenses-by-vendor', get title() { return reportingWords.t('registeredReportExplorer.expensesVendor'); }, titleHe: 'הוצאות לפי ספק' },
  { id: 'budget-vs-actual', get title() { return reportingWords.t('registeredReportExplorer.budgetVsActual'); }, titleHe: 'תקציב מול ביצוע' },
  { id: 'tax-summary', get title() { return reportingWords.t('registeredReportExplorer.taxSummary'); }, titleHe: 'ריכוז מע״מ ומסים' },
  { id: 'inventory-valuation', get title() { return reportingWords.t('registeredReportExplorer.inventoryValuationSummary'); }, titleHe: 'שווי מלאי' },
  { id: 'payment-ledger', get title() { return reportingWords.t('registeredReportExplorer.paymentSettlementLedger'); }, titleHe: 'יומן סילוקים והקצאות תשלום' },
];

const TAB_TO_REGISTERED_ID: Readonly<Record<string, string>> = {
  pnl: 'profit-and-loss',
  'balance-sheet': 'balance-sheet',
  'trial-balance': 'trial-balance',
  'cash-flow': 'cash-flow-statement',
  'general-ledger': 'general-ledger',
  'ar-aging': 'ar-aging-summary',
  'ap-aging': 'ap-aging-summary',
  'budget-actual': 'budget-vs-actual',
  'tax-liability': 'tax-summary',
  'inventory-valuation': 'inventory-valuation',
};

const AS_OF_DATE_REPORTS = new Set([
  'trial-balance',
  'ar-aging-summary',
  'ap-aging-summary',
  'inventory-valuation',
]);

function buildRegisteredReportQuery(
  workspaceId: string,
  reportId: string,
  startDate: string,
  endDate: string,
  extra: Record<string, string | undefined> = {},
): URLSearchParams {
  const query = new URLSearchParams();
  if (reportId === 'balance-sheet') {
    if (endDate) query.set('endDate', endDate);
  } else if (AS_OF_DATE_REPORTS.has(reportId)) {
    if (endDate) query.set('asOfDate', endDate);
  } else {
    if (startDate) query.set('startDate', startDate);
    if (endDate) query.set('endDate', endDate);
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined) query.set(k, v);
  }
  query.set('workspaceId', workspaceId);
  return query;
}

/**
 * Production Canonical Server Report viewer & `.xlsx` / `.csv` exporter (`#1073 §6 RPT-1`).
 *
 * Mounted on the Reports screen so every registered server report (`ReportRegistry`) can be
 * viewed through `<RegisteredReportView />` and exported as a deterministic `.xlsx` workbook
 * via `GET /api/v1/reports/registry/:reportId?format=xlsx`.
 */
export default function RegisteredReportExplorer({
  activeTab,
  startDate,
  endDate,
  onClose,
}: RegisteredReportExplorerProps): React.ReactElement {
  const headingId = useId();
  const selectId = useId();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const locale: 'en' | 'he' = uiLanguageNow() === 'he' ? 'he' : 'en';
  const initialReportId = useMemo(
    () => (activeTab && TAB_TO_REGISTERED_ID[activeTab]) || 'profit-and-loss',
    [activeTab],
  );
  const [selectedReportId, setSelectedReportId] = useState<string>(initialReportId);
  const [catalog, setCatalog] = useState<readonly CatalogOption[]>(DEFAULT_CANONICAL_REPORTS);
  const [output, setOutput] = useState<ReportOutput | null>(null);
  const [loading, setLoading] = useState<boolean>(() => Boolean(workspaceId));
  const [error, setError] = useState<string | null>(null);
  const reqGenRef = useRef(0);

  useEffect(() => {
    if (!workspaceId) return;
    let cancelled = false;
    void (async () => {
      try {
        const body = await runCommand<{ reports?: Array<{ id?: string; title?: string; titleHe?: string }> }>({
          path: `/api/v1/reports/registry?workspaceId=${encodeURIComponent(workspaceId)}`,
        });
        if (!cancelled && Array.isArray(body?.reports) && body.reports.length > 0) {
          setCatalog(
            body.reports
              .filter((r): r is { id: string; title: string; titleHe?: string } => Boolean(r?.id && r?.title))
              .map(r => ({ id: r.id, title: r.title, titleHe: r.titleHe })),
          );
        }
      } catch {
        // Optional catalog enrichment: retain built-in canonical report catalog on network failure.
        if (!cancelled) setCatalog(DEFAULT_CANONICAL_REPORTS);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [workspaceId]);

  const fetchReportOutput = useCallback(
    async (wsId: string, reportId: string): Promise<ReportOutput> => {
      const query = buildRegisteredReportQuery(wsId, reportId, startDate, endDate);
      return runCommand<ReportOutput>({
        path: `/api/v1/reports/registry/${encodeURIComponent(reportId)}?${query}`,
      });
    },
    [startDate, endDate],
  );

  const loadReport = useCallback(async () => {
    const gen = ++reqGenRef.current;
    if (!workspaceId) {
      setOutput(null);
      setError(reportingWords.t('registeredReportExplorer.selectWorkspaceLoadServerReports'));
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const body = await fetchReportOutput(workspaceId, selectedReportId);
      if (reqGenRef.current === gen) {
        setOutput(body);
        setError(null);
      }
    } catch (err) {
      if (reqGenRef.current === gen) {
        setError(err instanceof Error ? err.message : reportingWords.t('registeredReportExplorer.reportCouldNotBeLoaded'));
      }
    } finally {
      if (reqGenRef.current === gen) {
        setLoading(false);
      }
    }
  }, [workspaceId, selectedReportId, fetchReportOutput]);

  useEffect(() => {
    const gen = ++reqGenRef.current;
    if (!workspaceId) {
      return () => {
        reqGenRef.current = gen + 1;
      };
    }
    void fetchReportOutput(workspaceId, selectedReportId)
      .then(body => {
        if (reqGenRef.current === gen) {
          setOutput(body);
          setError(null);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (reqGenRef.current === gen) {
          setError(err instanceof Error ? err.message : reportingWords.t('registeredReportExplorer.reportCouldNotBeLoaded'));
          setLoading(false);
        }
      });
    return () => {
      reqGenRef.current = gen + 1;
    };
  }, [workspaceId, selectedReportId, fetchReportOutput]);

  const handleDownloadXlsx = useCallback(
    async (reportOutput: ReportOutput, filename: string) => {
      const wsId = reportOutput.scope.workspaceId || workspaceId;
      if (!wsId) throw new Error(reportingWords.t('registeredReportExplorer.selectWorkspaceBeforeExporting'));
      const query = buildRegisteredReportQuery(
        wsId,
        reportOutput.reportId,
        reportOutput.scope.period?.startDate ?? startDate,
        reportOutput.scope.period?.endDate ?? reportOutput.scope.period?.asOfDate ?? endDate,
        { format: 'xlsx', locale },
      );
      const blob = await runBlobCommand({
        path: `/api/v1/reports/registry/${encodeURIComponent(reportOutput.reportId)}?${query}`,
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
    [workspaceId, startDate, endDate, locale],
  );

  return (
    <section
      aria-labelledby={headingId}
      dir={locale === 'he' ? 'rtl' : 'ltr'}
      data-print-hide
      className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id={headingId} className="text-sm font-semibold text-[var(--text)]">
            {locale === 'he' ? 'דוחות שרת רשומים (CSV / Excel)' : 'Canonical Server Reports (CSV / Excel)'}
          </h2>
          <label htmlFor={selectId} className="sr-only">
            {locale === 'he' ? 'בחר דוח רשום' : 'Select canonical report'}
          </label>
          <select
            id={selectId}
            value={selectedReportId}
            onChange={e => setSelectedReportId(e.target.value)}
            className="input-field rounded-md border border-[var(--line)] bg-[var(--surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--text)]"
          >
            {catalog.map(item => (
              <option key={item.id} value={item.id}>
                {locale === 'he' && item.titleHe ? item.titleHe : item.title}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={locale === 'he' ? 'סגור דוחות רשומים' : 'Close canonical server reports'}
          className="inline-flex items-center gap-1 rounded-md border border-[var(--line)] px-2.5 py-1.5 text-xs text-[var(--muted)] hover:text-[var(--text)]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{locale === 'he' ? 'סגור' : 'Close'}</span>
        </button>
      </div>

      <RegisteredReportView
        output={output}
        loading={loading}
        errorMessage={error}
        locale={locale}
        onRefresh={() => { void loadReport(); }}
        onDownloadXlsx={handleDownloadXlsx}
      />
    </section>
  );
}
