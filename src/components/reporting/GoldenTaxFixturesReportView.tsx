import React, { useMemo } from 'react';
import { useKeptState } from '../../hooks/useKeptState';
import {
  GOLDEN_BILLS, GOLDEN_CSV_HEADERS, GOLDEN_INVOICES, goldenCsvRows, verifyGoldenFixtures,
  type GoldenBillCase, type GoldenInvoiceCase,
} from '../../lib/goldenTaxFixtures';
import { downloadCsv } from '../../lib/csvExport';
import { taxCapabilityCsvValue } from '../../lib/tax/capability';
import ReportTableScroll from './ReportTableScroll';
import { formatCurrency, formatDate } from '../../lib/utils';
import GoldenYearFixturesSection from './GoldenYearFixturesSection';
import { RowTable } from '../ui/RowTable';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

const money = (cents: number, currency: string) => formatCurrency(cents, currency);

/**
 * A-146/A-147: the golden tax fixtures (IL + US only, PLAN §15) checked live against the dated
 * tables they name. Read-only test data for the tax engine — nothing here is a workspace
 * document, and nothing posts, files or calculates a return.
 */
export default function GoldenTaxFixturesReportView() {
  const result = useMemo(() => verifyGoldenFixtures(), []);
  return <>
    <GoldenTaxFixturesPanel invoices={GOLDEN_INVOICES} bills={GOLDEN_BILLS} failures={result.failures} />
    <GoldenYearFixturesSection />
  </>;
}

export function GoldenTaxFixturesPanel({ invoices, bills, failures }: {
  invoices: readonly GoldenInvoiceCase[];
  bills: readonly GoldenBillCase[];
  failures: readonly { id: string; detail: string }[];
}) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const [country, setCountry] = useKeptState<'all' | 'IL' | 'US'>('report.golden-tax-fixtures.country', 'all');
  const inv = invoices.filter(c => country === 'all' || c.country === country);
  const bil = bills.filter(b => country === 'all' || b.country === country);
  const failedIds = new Set(failures.map(f => f.id));

  return <section aria-label={reportText('r.golden-tax-fixtures', 'Golden tax fixtures')} className="p-4 space-y-4 min-w-0">
    <h2>{reportText('r.golden-tax-fixtures', 'Golden tax fixtures')}</h2>
    <p className="text-sm text-[var(--muted)]">
      {reportText('r.fifty-real-world-shaped-invoices-and-thirty-purc', 'Fifty real-world-shaped invoices and thirty purchase bills with the tax expected on each line, for Israel and the United States only. Each expected amount is checked here against the dated rate table it names, so a table change that would alter a result shows as a failure instead of passing silently. These are test fixtures, not workspace documents: nothing posts, files or calculates a return. US invoice amounts use the state base rate only — county, city and district taxes are not included and must never be read as the full amount due. Israel withholding uses the payment-less-VAT basis of the existing helper; the vendor’s own approval always replaces a default rate, and an accountant confirms the legal base.')}
    </p>

    <p role={failures.length ? 'alert' : 'status'} className="text-sm font-semibold">
      {failures.length === 0
        ? fill(reportText('r.all-0-fixtures-match-the-dated-tables', 'All {0} fixtures match the dated tables.'), { 0: invoices.length + bills.length })
        : fill(reportText('r.0-fixture-check-s-fail-against-the-current-table', '{0} fixture check(s) fail against the current tables — do not rely on the affected rates until this is reviewed.'), { 0: failures.length })}
    </p>
    {failures.length > 0 && <ul className="text-sm list-disc ps-5">
      {failures.map(f => <li key={`${f.id}-${f.detail}`}>{f.id}: {f.detail}</li>)}
    </ul>}

    <div className="flex flex-wrap items-end gap-3" data-print-hide>
      <label className="text-sm">{reportText('r.country', 'Country')}
        <select aria-label={reportText('r.country', 'Country')} className="input-field block min-h-11 px-2 rounded border border-[var(--line)]" value={country}
          onChange={event => setCountry(event.target.value as typeof country)}>
          <option value="all">{reportText('r.israel-and-united-states', 'Israel and United States')}</option>
          <option value="IL">{reportText('r.israel-only', 'Israel only')}</option>
          <option value="US">{reportText('r.united-states-only', 'United States only')}</option>
        </select>
      </label>
      <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]"
        onClick={() => downloadCsv('golden-tax-fixtures', [...GOLDEN_CSV_HEADERS, 'Capability'], goldenCsvRows().map(row => [...row, taxCapabilityCsvValue('golden-tax-fixtures')]))}>{reportText('r.export-csv', 'Export CSV')}</button>
    </div>

    <h3 className="font-semibold text-sm">{reportText('r.invoices-3', 'Invoices (')}{inv.length})</h3>
    <ReportTableScroll>
      <RowTable
        rowClassName="border-b border-[var(--line)]/50"
        caption={(<>{reportText('r.golden-invoices-with-expected-tax-per-case', 'Golden invoices with expected tax per case')}</>)}
        rows={inv}
        rowKey={c => c.id}
        captionClassName="text-left font-semibold text-[var(--text)] pb-1"
        tableClassName="w-full text-sm"
        headRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
        bodyClassName=""
        columns={[
          { header: reportText('r.case', 'Case'), className: "text-left font-normal py-1 px-2 font-mono", headClassName: "text-left py-1 px-2", cell: (c) => c.id },
          { header: reportText('r.date-2', 'Date'), className: "py-1 px-2 tabular-nums", headClassName: "text-left py-1 px-2", cell: (c) => formatDate(c.date) },
          { header: reportText('r.place', 'Place'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (c) => (<>{c.country} · {c.place}</>) },
          { header: reportText('r.treatment', 'Treatment'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (c) => c.treatment },
          { header: reportText('r.net', 'Net'), className: "text-end py-1 px-2 tabular-nums", headClassName: "text-end py-1 px-2", cell: (c) => money(c.lines.reduce((s, l) => s + l.netCents, 0), c.currency) },
          { header: reportText('r.expected-tax', 'Expected tax'), className: "text-end py-1 px-2 tabular-nums", headClassName: "text-end py-1 px-2", cell: (c) => money(c.expectedTaxTotalCents, c.currency) },
          { header: reportText('r.gross', 'Gross'), className: "text-end py-1 px-2 tabular-nums", headClassName: "text-end py-1 px-2", cell: (c) => money(c.expectedGrossCents, c.currency) },
          { header: reportText('r.check', 'Check'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (c) => failedIds.has(c.id) ? t('goldenTaxFixturesReportView.failsSeeAbove') : t('goldenTaxFixturesReportView.matchesTable') },
        ]}
      />
      {!inv.length && <p className="text-sm text-[var(--muted)]">{reportText('r.no-invoice-fixtures-for-this-choice', 'No invoice fixtures for this choice.')}</p>}
    </ReportTableScroll>

    <h3 className="font-semibold text-sm">{reportText('r.purchase-bills', 'Purchase bills (')}{bil.length})</h3>
    <ReportTableScroll>
      <RowTable
        rowClassName="border-b border-[var(--line)]/50"
        caption={(<>{reportText('r.golden-bills-israel-withholding-at-source-and-us', 'Golden bills: Israel withholding at source and US 1099 thresholds')}</>)}
        rows={bil}
        rowKey={b => b.id}
        captionClassName="text-left font-semibold text-[var(--text)] pb-1"
        tableClassName="w-full text-sm"
        headRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
        bodyClassName=""
        columns={[
          { header: reportText('r.case', 'Case'), className: "text-left font-normal py-1 px-2 font-mono", headClassName: "text-left py-1 px-2", cell: (b) => b.id },
          { header: reportText('r.date-2', 'Date'), className: "py-1 px-2 tabular-nums", headClassName: "text-left py-1 px-2", cell: (b) => formatDate(b.date) },
          { header: reportText('r.kind', 'Kind'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (b) => b.country === 'IL' ? `IL withholding · ${b.paymentType} · ${b.residence}` : t('goldenTaxFixturesReportView.usBox', { form: String(b.form), box: String(b.box) }) },
          { header: reportText('r.paid', 'Paid'), className: "text-end py-1 px-2 tabular-nums", headClassName: "text-end py-1 px-2", cell: (b) => money(b.paidCents, b.currency) },
          { header: reportText('r.expected', 'Expected'), className: "py-1 px-2 tabular-nums", headClassName: "text-left py-1 px-2", cell: (b) => b.country === 'IL'
              ? t('goldenTaxFixturesReportView.withheld', { expectedRatePercent: String(b.expectedRatePercent), amount: money(b.expectedWithheldCents ?? 0, b.currency) })
              : t(b.expectedReportable ? 'goldenTaxFixturesReportView.thresholdReportable' : 'goldenTaxFixturesReportView.thresholdBelowThreshold', { amount: money(b.expectedThresholdCents ?? 0, b.currency) }) },
          { header: reportText('r.check', 'Check'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (b) => failedIds.has(b.id) ? t('goldenTaxFixturesReportView.failsSeeAbove') : t('goldenTaxFixturesReportView.matchesTable') },
        ]}
      />
      {!bil.length && <p className="text-sm text-[var(--muted)]">{reportText('r.no-bill-fixtures-for-this-choice', 'No bill fixtures for this choice.')}</p>}
    </ReportTableScroll>
  </section>;
}
