/**
 * A-189: Israeli annual summary per customer & vendor (working paper for the accountant).
 *
 * Calculation / working-paper report — never files with the Israel Tax Authority, always masks
 * tax/VAT numbers (`••••1234`) in on-screen tables and exported CSV files, checks Israeli invoice
 * allocation number (`mispar haktsa'a`) completeness against `needsAllocationNumber`, and summarizes
 * supplier source tax withheld alongside Form 856.
 */
import React, { useMemo, useState } from 'react';
import { useKeptState } from '../../hooks/useKeptState';
import { Download, FileSpreadsheet } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { downloadCsv } from '../../lib/csvExport';
import { taxCapabilityCsvValue } from '../../lib/tax/capability';
import { formatCurrency, getLocalDateISO } from '../../lib/utils';
import {
  computeIsraeliAnnualSummary,
  IL_ANNUAL_CUSTOMER_CSV_HEADERS,
  IL_ANNUAL_VENDOR_CSV_HEADERS,
} from '../../lib/israeliAnnualPartySummary';
import { RowTable } from '../ui/RowTable';
import { useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

export default function IsraeliAnnualPartySummaryView() {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const invoices = useLedgerStore(s => s.invoices);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const bills = useLedgerStore(s => s.bills);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  const payments = useLedgerStore(s => s.payments);
  const { loading } = useLedgerCollections(
    'customers', 'vendors', 'invoices', 'creditNotes', 'bills', 'vendorCredits', 'payments',
  );
  const baseCurrency = useAuthStore(s => s.getCurrentWorkspace()?.currency) || 'ILS';

  const currentYear = Number(getLocalDateISO().slice(0, 4));
  const [year, setYear] = useState(currentYear);
  const [tab, setTab] = useKeptState<'customers' | 'vendors'>('report.israeli-annual-party-summary.tab', 'customers');

  const summary = useMemo(
    () => computeIsraeliAnnualSummary({
      year,
      baseCurrency,
      customers: customers || [],
      vendors: vendors || [],
      invoices: invoices || [],
      creditNotes: creditNotes || [],
      bills: bills || [],
      vendorCredits: vendorCredits || [],
      payments: payments || [],
    }),
    [year, baseCurrency, customers, vendors, invoices, creditNotes, bills, vendorCredits, payments],
  );

  const exportCsv = () => {
    if (tab === 'customers') {
      downloadCsv(
        `il-annual-customers-${year}.csv`,
        [...IL_ANNUAL_CUSTOMER_CSV_HEADERS, 'Capability'],
        summary.customers.map(r => [
          r.customerName, r.maskedTaxId, r.documentCount, r.netSalesCents, r.vatChargedCents,
          r.grossBilledCents, r.collectionsInYearCents, r.closingOpenCents,
          r.allocationRequiredCount, r.allocationMissingCount, r.foreignDocCount,
          taxCapabilityCsvValue('il-annual-party-summary'),
        ]),
      );
    } else {
      downloadCsv(
        `il-annual-vendors-${year}.csv`,
        [...IL_ANNUAL_VENDOR_CSV_HEADERS, 'Capability'],
        summary.vendors.map(r => [
          r.vendorName, r.maskedTaxId, r.documentCount, r.grossBilledCents, r.inputVatCents,
          r.paymentsInYearCents, r.taxWithheldCents, r.withholdingCertificate,
          r.closingOpenCents, r.foreignDocCount,
          taxCapabilityCsvValue('il-annual-party-summary'),
        ]),
      );
    }
  };

  if (loading) {
    return <p className="p-6 text-sm text-[var(--muted)]">{reportText('r.loading-annual-customer-amp-vendor-working-paper', 'Loading annual customer & vendor working paper…')}</p>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text)] tracking-tight flex items-center gap-2">
            <FileSpreadsheet className="w-6 h-6 text-[var(--brass-text)]" aria-hidden="true" />
            {reportText('r.israel-annual-customer-amp-vendor-summary', 'Israel: Annual Customer & Vendor Summary')}
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1">
            {reportText('r.year-end-accountant-working-paper-calculation-on', 'Year-end accountant working paper (calculation only — not an official Israel Tax Authority filing). Summarizes annual billed turnover, VAT, allocation number checks, source tax withheld, collections/payments, and year-end open balances in')} {baseCurrency} {reportText('r.using-each-documents-stored-exchange-rate', 'using each document\'s stored exchange rate.')}
          </p>
        </div>
        <button
          type="button"
          onClick={exportCsv}
          className="min-h-11 px-4 py-2 text-sm font-semibold rounded-lg border border-[var(--line)] text-[var(--text)] hover:bg-[var(--elevated)] inline-flex items-center gap-2"
        >
          <Download className="w-4 h-4" aria-hidden="true" /> {reportText('r.export', 'Export')} {tab} {reportText('r.csv', 'CSV')}
        </button>
      </div>

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <label htmlFor="il-annual-year" className="block text-xs font-semibold text-[var(--text)] mb-1">
            {reportText('r.tax-year', 'Tax year')}
          </label>
          <select
            id="il-annual-year"
            value={year}
            onChange={e => setYear(Number(e.target.value))}
            className="input-field min-h-11 px-3 py-2 text-sm"
          >
            {[currentYear + 1, currentYear, currentYear - 1, currentYear - 2, currentYear - 3].map(y => (
              <option key={y} value={y}>{y}</option>
            ))}
          </select>
        </div>

        <div role="tablist" aria-label={reportText('r.party-side', 'Party side')} className="flex gap-2">
          <button
            role="tab"
            type="button"
            aria-selected={tab === 'customers'}
            onClick={() => setTab('customers')}
            className="option-state min-h-11 px-4 py-2 text-sm font-medium rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)]"
          >
            {reportText('r.customers', 'Customers (')}{summary.customers.length})
          </button>
          <button
            role="tab"
            type="button"
            aria-selected={tab === 'vendors'}
            onClick={() => setTab('vendors')}
            className="option-state min-h-11 px-4 py-2 text-sm font-medium rounded-lg border border-[var(--line)] bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--elevated)]"
          >
            {reportText('r.vendors', 'Vendors (')}{summary.vendors.length})
          </button>
        </div>
      </div>

      {tab === 'customers' ? (
        summary.customers.length === 0 ? (
          <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-8 text-center">
            <p className="text-sm font-semibold text-[var(--text)]">{reportText('r.no-issued-customer-activity-for', 'No issued customer activity for')} {year}</p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--panel)]">
            <RowTable
              rowHeaderColumn={false}
              caption={(<>{reportText('r.annual-customer-summary-for', 'Annual customer summary for')} {year}</>)}
              rows={summary.customers}
              rowKey={r => r.customerId}
              tableClassName="w-full text-sm text-start"
              headRowClassName="border-b border-[var(--line)] text-xs font-semibold text-[var(--muted)]"
              bodyClassName="divide-y divide-[var(--line)]"
              columns={[
                { header: reportText('r.customer', 'Customer'), className: "px-4 py-3 font-medium text-[var(--text)]", headClassName: "px-4 py-3 text-start", cell: (r) => r.customerName },
                { header: reportText('r.dealer-vat-id', 'Dealer / VAT ID'), className: "px-4 py-3 font-mono text-xs text-[var(--muted)]", headClassName: "px-4 py-3 text-start", cell: (r) => r.maskedTaxId || t('israeliAnnualPartySummaryView.missing') },
                { header: reportText('r.docs', 'Docs'), className: "px-4 py-3 text-end tabular-nums", headClassName: "px-4 py-3 text-end", cell: (r) => r.documentCount },
                { header: reportText('r.net-pre-vat', 'Net pre-VAT'), className: "px-4 py-3 text-end tabular-nums", headClassName: "px-4 py-3 text-end", cell: (r) => formatCurrency(r.netSalesCents, baseCurrency) },
                { header: reportText('r.vat', 'VAT'), className: "px-4 py-3 text-end tabular-nums", headClassName: "px-4 py-3 text-end", cell: (r) => formatCurrency(r.vatChargedCents, baseCurrency) },
                { header: reportText('r.gross-billed', 'Gross billed'), className: "px-4 py-3 text-end tabular-nums font-semibold", headClassName: "px-4 py-3 text-end", cell: (r) => formatCurrency(r.grossBilledCents, baseCurrency) },
                { header: reportText('r.collected', 'Collected'), className: "px-4 py-3 text-end tabular-nums", headClassName: "px-4 py-3 text-end", cell: (r) => formatCurrency(r.collectionsInYearCents, baseCurrency) },
                { header: reportText('r.closing-open', 'Closing open'), className: "px-4 py-3 text-end tabular-nums", headClassName: "px-4 py-3 text-end", cell: (r) => formatCurrency(r.closingOpenCents, baseCurrency) },
                { header: reportText('r.allocation-check-2', 'Allocation # check'), className: "px-4 py-3 text-xs", headClassName: "px-4 py-3 text-start", cell: (r) => {
                  // the required result and the open cases are separate facts: a customer with both shows both
                  const required = r.allocationMissingCount > 0 ? (
                    <span className="font-semibold text-[var(--neg)]">
                      {r.allocationMissingCount} {reportText('r.missing-of', 'missing of')} {r.allocationRequiredCount}
                    </span>
                  ) : r.allocationRequiredCount > 0 ? (
                    <span className="font-semibold text-[var(--pos)]">
                      {r.allocationRecordedCount}/{r.allocationRequiredCount} {reportText('r.recorded', 'recorded')}
                    </span>
                  ) : null;
                  const open = r.allocationOpenCount > 0 ? (
                    <span className="block font-semibold text-[var(--warn)] dark:text-[var(--warn)]">
                      {r.allocationOpenCount} {reportText('r.allocation-to-check', 'to check (a fact is missing or the invoice is part zero-rated)')}
                    </span>
                  ) : null;
                  return required || open ? <>{required}{open}</> : '—';
                } },
              ]}
            />
          </div>
        )
      ) : summary.vendors.length === 0 ? (
        <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-8 text-center">
          <p className="text-sm font-semibold text-[var(--text)]">{reportText('r.no-issued-vendor-activity-for', 'No issued vendor activity for')} {year}</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--panel)]">
          <RowTable
            rowHeaderColumn={false}
            caption={(<>{reportText('r.annual-vendor-summary-for', 'Annual vendor summary for')} {year}</>)}
            rows={summary.vendors}
            rowKey={r => r.vendorId}
            tableClassName="w-full text-sm text-start"
            headRowClassName="border-b border-[var(--line)] text-xs font-semibold text-[var(--muted)]"
            bodyClassName="divide-y divide-[var(--line)]"
            columns={[
              { header: reportText('r.vendor', 'Vendor'), className: "px-4 py-3 font-medium text-[var(--text)]", headClassName: "px-4 py-3 text-start", cell: (r) => r.vendorName },
              { header: reportText('r.dealer-tax-id', 'Dealer / Tax ID'), className: "px-4 py-3 font-mono text-xs text-[var(--muted)]", headClassName: "px-4 py-3 text-start", cell: (r) => r.maskedTaxId || t('israeliAnnualPartySummaryView.missing') },
              { header: reportText('r.docs', 'Docs'), className: "px-4 py-3 text-end tabular-nums", headClassName: "px-4 py-3 text-end", cell: (r) => r.documentCount },
              { header: reportText('r.gross-billed', 'Gross billed'), className: "px-4 py-3 text-end tabular-nums font-semibold", headClassName: "px-4 py-3 text-end", cell: (r) => formatCurrency(r.grossBilledCents, baseCurrency) },
              { header: reportText('r.input-vat', 'Input VAT'), className: "px-4 py-3 text-end tabular-nums", headClassName: "px-4 py-3 text-end", cell: (r) => formatCurrency(r.inputVatCents, baseCurrency) },
              { header: reportText('r.paid-in-year', 'Paid in year'), className: "px-4 py-3 text-end tabular-nums", headClassName: "px-4 py-3 text-end", cell: (r) => formatCurrency(r.paymentsInYearCents, baseCurrency) },
              { header: reportText('r.tax-withheld', 'Tax withheld'), className: "px-4 py-3 text-end tabular-nums", headClassName: "px-4 py-3 text-end", cell: (r) => formatCurrency(r.taxWithheldCents, baseCurrency) },
              { header: reportText('r.wht-cert', 'WHT cert'), className: "px-4 py-3 text-xs text-[var(--muted)]", headClassName: "px-4 py-3 text-start", cell: (r) => r.withholdingCertificate },
              { header: reportText('r.closing-open', 'Closing open'), className: "px-4 py-3 text-end tabular-nums", headClassName: "px-4 py-3 text-end", cell: (r) => formatCurrency(r.closingOpenCents, baseCurrency) },
            ]}
          />
        </div>
      )}
    </div>
  );
}
