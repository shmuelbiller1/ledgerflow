import React, { useMemo, useState } from 'react';
import { useKeptState } from '../../hooks/useKeptState';
import ExpandableSection from '../ui/ExpandableSection';
import { build1099Preview, threshold1099Cents, us1099ReviewCsvRows } from '../../lib/tax/us1099Preview';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { downloadCsv } from '../../lib/csvExport';
import { taxCapabilityCsvValue } from '../../lib/tax/capability';
import { formatCurrency } from '../../lib/utils';
import ReportTableScroll from './ReportTableScroll';
import { RowTable } from '../ui/RowTable';
import { useReportText } from './useReportText';
import { importedPayrollDates } from '../../areas/payroll/domain/payrollImportYears';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

/** Code names, form numbers, paths and identifiers shown as-is: they are not words to translate (EU-G1). */
const CODE_NAMES = { c0: 'filingReady false', c1: 'IRS 1099 filing guide', c2: 'i1099mec', c3: 'src/lib/tax/us1099Preview.ts', c4: '1099-NEC', c5: '1099-MISC', c6: '1a', c7: 'USD', c8: '1096' } as const;

const field = 'min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]';
const CSV_HEADERS = ['Tax year', 'Form', 'Box', 'Vendor', 'Name', 'TIN (masked/missing)', 'Amount', 'Note'] as const;

type TotalsInput = { vendorId: string; vendorName: string; form: '1099-NEC' | '1099-MISC'; box: '1a' | '1' | '2' | '3' | '10'; paidCents: number; tinLastFour?: string };

/**
 * C-121: US 1099 preview — conservative draft from verified payment totals.
 * Thresholds from IRS instructions; filingReady false; TIN last-4 only.
 */
export default function Us1099PreviewReportView() {
  const words = useArea(reportingWords);
  const reportText = useReportText();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const payments = useLedgerStore(s => s.payments);
  const vendors = useLedgerStore(s => s.vendors);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const transactions = useLedgerStore(s => s.transactions);
  const entriesCapped = useLedgerStore(s => Boolean(s.truncatedCollections?.transactions));
  const { loading } = useLedgerCollections('payments', 'vendors', 'transactions');

  const [taxYear, setTaxYear] = useState<number>(new Date().getFullYear());
  const [form, setForm] = useState<'1099-NEC' | '1099-MISC'>('1099-NEC');
  const [box, setBox] = useKeptState<'1a' | '1' | '2' | '3' | '10'>('report.us1099-preview.box', '1a');
  const [usePosted, setUsePosted] = useState(true);

  // Build totals from payments: group by vendor, sum posted made payments for the year that are in home currency
  // AR-04 (audit #1002): the IRS thresholds are US-dollar amounts; a book kept in another currency has no
  // documented conversion here, so its payments are not compared with them at all
  const home = (workspace?.currency || openBooksCurrency()).toUpperCase();
  const usdBook = home === 'USD';
  const derivedTotals: TotalsInput[] = useMemo(() => {
    if (!payments.length || !usdBook) return [];
    const year = taxYear;
    const map = new Map<string, TotalsInput>();
    const vendorNames = new Map(vendors.map(v => [v.id, v.name]));
    // Only vendors the workspace has marked as 1099 vendors are reportable here
    // (same eligibility rule as the 1099 compliance algorithm); other payments stay out.
    const eligible = new Set(vendors.filter(v => (v as { is1099?: boolean }).is1099).map(v => v.id));
    for (const p of payments as unknown as Array<{ workspaceId: string; date: string; amountCents: number; contactId: string; direction: string; status?: string; currency?: string; method?: string }>) {
      if (workspaceId && p.workspaceId !== workspaceId) continue;
      // AR-04: a payment with no recorded status is not known to be posted
      if (usePosted && p.status !== 'posted' && p.status !== 'paid') continue;
      if (p.status === 'void') continue;
      if (p.direction !== 'made') continue;
      // AR-04: card payments are reported by the card processor on Form 1099-K, not by the payer
      if (p.method === 'card') continue;
      if (!eligible.has(p.contactId)) continue;
      if ((p.currency || home).toUpperCase() !== home) continue;
      const d = p.date?.slice(0, 10);
      if (!d || Number(d.slice(0, 4)) !== year) continue;
      const key = p.contactId;
      const cur = map.get(key);
      const add = Number.isSafeInteger(p.amountCents) && p.amountCents >= 0 ? p.amountCents : 0;
      if (!cur) map.set(key, { vendorId: key, vendorName: vendorNames.get(key) || key, form, box, paidCents: add });
      else map.set(key, { ...cur, paidCents: cur.paidCents + add, form, box });
    }
    // Attach tinLastFour if known vendor has it in metadata? Try to read safely
    for (const [id, total] of map) {
      const v = vendors.find(x => x.id === id) as unknown as { taxId?: string; taxNumber?: string; ein?: string; metadata?: { taxId?: string; taxNumber?: string; ein?: string } } | undefined;
      const raw = v?.taxId || v?.taxNumber || v?.ein || v?.metadata?.taxId || v?.metadata?.taxNumber || v?.metadata?.ein;
      // a view-only member's copy holds only the last four already
      if (typeof raw === 'string' && /^(?:\d{5}|••••)\d{4}$/.test(raw.replaceAll('-', ''))) total.tinLastFour = raw.replaceAll('-', '').slice(-4);
    }
    return [...map.values()];
  }, [payments, vendors, home, usdBook, workspaceId, taxYear, form, box, usePosted]);

  // review #1062: manual totals belong to the workspace, currency, year, form, box and basis they were typed
  // for; any change shows that selection's own payments again. In a book not kept in USD there is nothing
  // to compare with the US-dollar thresholds, typed or derived.
  const editKey = `${workspaceId || ''}|${home}|${taxYear}|${form}|${box}|${usePosted}`;
  const [edited, setEdited] = useState<{ key: string; rows: TotalsInput[] } | null>(null);
  const manualEdits = usdBook && edited?.key === editKey ? edited.rows : null;
  const setManualEdits = (rows: TotalsInput[] | null) => setEdited(rows && usdBook ? { key: editKey, rows } : null);
  const totals = manualEdits || derivedTotals;

  const preview = useMemo(() => {
    try {
      return build1099Preview(totals, taxYear);
    } catch {
      return null;
    }
  }, [totals, taxYear]);

  // review #1062: a year whose payroll came from a provider's import: contractors the provider paid are not
  // vendor payments here, so the worksheet may be missing them
  const importDates = useMemo(() => importedPayrollDates(transactions || [], taxYear, workspaceId), [transactions, taxYear, workspaceId]);

  const threshold = useMemo(() => {
    try { return threshold1099Cents(taxYear, form, box); } catch { return null; }
  }, [taxYear, form, box]);

  return <section aria-label={reportText('r.us-1099-preview', 'US 1099 preview')} className="p-4 space-y-4 min-w-0">
    <div className="space-y-1">
      <h2>{reportText('r.us-1099-preview-review-only', 'US 1099 Preview (review only)')}</h2>
      <p className="text-sm text-[var(--muted)]">
        {reportText('r.unclassified-worksheet-from', 'Unclassified worksheet from')} <b>{reportText('r.posted-payments-to-vendors-marked-as-1099-vendor', 'posted payments to vendors marked as 1099 vendors')}</b> {reportText('r.not-an-irs-paper-form-or-iris-upload-payer-recip', '— not an IRS paper form or IRIS upload. Payer/recipient TINs, state data, corrections and specialized boxes need the tax workflow. Thresholds:')} <b>{threshold !== null ? formatCurrency(threshold, 'USD') : reportText('r.no-irs-threshold-recorded', 'no IRS threshold is recorded for this year yet')}</b> {reportText('r.for', 'for')} {form} {reportText('r.box-2', 'box')} {box} {reportText('r.in', 'in')} {taxYear} {reportText('r.the-irs-thresholds-in-force-for-that-year', '(the IRS thresholds in force for that year).')} <b>{CODE_NAMES.c0}</b> {reportText('r.deliberately-not-for-filing', '— deliberately not for filing.')}
      </p>
      <p className="text-xs text-[var(--muted)]">{reportText('r.sources', 'Sources:')} <a className="underline" href="https://www.irs.gov/businesses/small-businesses-self-employed/am-i-required-to-file-a-form-1099-or-other-information-return" target="_blank" rel="noopener noreferrer">{CODE_NAMES.c1}</a> {reportText('r.and', 'and')} <a className="underline" href="https://www.irs.gov/instructions/i1099mec" target="_blank" rel="noopener noreferrer">{CODE_NAMES.c2}</a>{reportText('r.box-2-royalties-10-box-10-attorney-600-otherwise', '. Box 2 royalties $10, box 10 attorney $600, otherwise')} {taxYear <= 2025 ? '$600' : taxYear === 2026 ? '$2,000' : reportText('r.inflation-adjusted-not-yet-published', 'inflation-adjusted (not yet published)')} {reportText('r.see', '— see')} <code>{CODE_NAMES.c3}</code>.</p>
      <p className="text-xs text-[var(--muted)]">{reportText('r.1099-card-and-unclassified', 'Card payments are left out (the card processor reports them on Form 1099-K). Every other payment to a 1099 vendor is counted in the chosen form and box: check the nature of each payment, corporate payees and other exceptions before relying on a total.')}</p>
      {importDates.length > 0 && <div role="note" data-testid="1099-imported-payroll" className="text-sm rounded border border-[var(--warn-line)] bg-[var(--warn-soft)] p-2">
        {reportText('r.1099-imported-payroll', 'Payroll for this year was imported from a payroll provider')} ({importDates.slice(0, 3).join(', ')}{importDates.length > 3 ? ', …' : ''}){reportText('r.1099-imported-payroll-rest', '. An import holds the provider\'s totals, not each person, so contractors the provider paid are not listed here; take their 1099 figures from the provider, which usually files them.')}
      </div>}
      {/* review on #1070: the loaded entries may stop before this year's imports, so the note shows even when none
          was found, and as one translatable sentence */}
      {entriesCapped && <p role="note" data-testid="1099-imported-payroll-loaded" className="text-xs text-[var(--muted)]">{reportText('r.1099-imported-payroll-loaded', 'Not every entry is loaded in this browser: the check for payroll imported from a provider covers only the loaded entries (the most recent ones), so an import outside them is not found here.')}</p>}
      {!usdBook && <p role="alert" className="text-sm">{reportText('r.1099-non-usd-book', 'These books are kept in')} {home}{reportText('r.1099-non-usd-book-rest', '. The 1099 thresholds are US-dollar amounts and no documented conversion is recorded, so no payments are compared with them here.')}</p>}
    </div>

    <div className="flex flex-wrap gap-3 items-end p-3 rounded-lg border border-[var(--line)] bg-[var(--surface)]">
      <label className="block text-sm">{reportText('r.tax-year', 'Tax year')}
        <input type="number" className={['input-field', field + ' mt-1'].filter(Boolean).join(' ')} value={taxYear} onChange={e => setTaxYear(Number(e.target.value) || new Date().getFullYear())} min={2020} max={2099} />
      </label>
      <label className="block text-sm">{reportText('r.form', 'Form')}
        <select className={['input-field', field + ' mt-1'].filter(Boolean).join(' ')} value={form} onChange={e => { const v = e.target.value as typeof form; setForm(v); setBox(v === '1099-NEC' ? '1a' : '1'); setManualEdits(null); }}>
          <option value="1099-NEC">{CODE_NAMES.c4}</option>
          <option value="1099-MISC">{CODE_NAMES.c5}</option>
        </select>
      </label>
      <label className="block text-sm">{reportText('r.box', 'Box')}
        <select className={['input-field', field + ' mt-1'].filter(Boolean).join(' ')} value={box} onChange={e => { setBox(e.target.value as typeof box); setManualEdits(null); }}>
          {form === '1099-NEC' ? <option value="1a">{CODE_NAMES.c6}</option> : ['1', '2', '3', '10'].map(b => <option key={b} value={b}>{b}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm min-h-11">
        <input type="checkbox" checked={usePosted} onChange={e => { setUsePosted(e.target.checked); setManualEdits(null); }} />
        {reportText('r.only-posted-outgoing-payments', 'Only posted outgoing payments')}
      </label>
      <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" disabled={!preview || !preview.forms.length} onClick={() => preview && downloadCsv(`us-1099-preview-${taxYear}`, [...CSV_HEADERS, 'Capability'], us1099ReviewCsvRows(preview).map(row => [...row, taxCapabilityCsvValue('us-1099-preview')]))}>{reportText('r.export-review-csv', 'Export review CSV')}</button>
      <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" onClick={() => setManualEdits(null)}>{reportText('r.reset-to-workspace-payments', 'Reset to workspace payments')}</button>
    </div>

    {loading && <p role="status">{reportText('r.loading-vendors-and-payments', 'Loading vendors and payments…')}</p>}
    {!loading && !derivedTotals.length && !manualEdits && <p className="text-sm text-[var(--muted)]">{reportText('r.no-posted-outgoing-payments-in', 'No posted outgoing payments in')} {taxYear} {reportText('r.in', 'in')} {workspace?.currency || CODE_NAMES.c7} {reportText('r.to-preview-mark-a-vendor-as-a-1099-vendor-post-a', 'to preview. Mark a vendor as a 1099 vendor, post a payment to them and set a TIN to see it here. The review below is empty until payments exist.')}</p>}

    {preview && <>
      <div className="rounded border border-[var(--line)] p-3 bg-[var(--panel)] text-sm space-y-1">
        <p><b>{preview.forms.length} {reportText('r.form-s-at-or-above', 'form(s) at or above')}</b> {threshold !== null ? formatCurrency(threshold, workspace?.currency || openBooksCurrency()) : reportText('r.threshold-2', 'threshold')} · <b>{preview.excluded} {reportText('r.excluded', 'excluded')}</b> {reportText('r.below-threshold', 'below threshold ·')} <b>{reportText('r.filingready', 'filingReady:')}</b> {String(preview.filingReady)} {reportText('r.not-for-filing', '— NOT for filing')}</p>
        <p className="text-xs text-[var(--muted)]">{reportText('r.each-vendor-form-box-has-its-total-summed-before', 'Each vendor+form+box has its total summed before the threshold is applied; vendor+box pairs below threshold are counted in excluded, not shown as forms. Totals are whole cents; unsafe totals throw.')}</p>
        {preview.form1096.map(f => <p key={f.form} className="text-xs">{CODE_NAMES.c8} {f.form}: {f.forms} {reportText('r.form-s-total', 'form(s), total')} {formatCurrency(f.totalCents, workspace?.currency || openBooksCurrency())} {reportText('r.in', 'in')} {f.taxYear}</p>)}
      </div>

      <ReportTableScroll>
        <RowTable
          rowClassName="border-b border-[var(--line)]/50"
          caption={(<>{reportText('r.1099-drafts-that-meet-the-threshold-review-only', '1099 drafts that meet the threshold — review only, NOT IRIS')}</>)}
          rows={preview.forms}
          rowKey={row => `${row.vendorId}-${row.form}-${row.box}`}
          captionClassName="text-left font-semibold text-[var(--text)] pb-1"
          tableClassName="w-full text-sm"
          headRowClassName="border-b border-[var(--line)] text-xs text-[var(--muted)]"
          bodyClassName=""
          columns={[
            { header: reportText('r.vendor', 'Vendor'), className: "text-left font-normal py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => (<><bdi>{row.vendorName}</bdi><div className="text-xs text-[var(--muted)]"><code>{row.vendorId}</code></div></>) },
            { header: reportText('r.form-box', 'Form/Box'), className: "py-1 px-2", headClassName: "text-left py-1 px-2", cell: (row) => (<>{row.form} · {row.box}</>) },
            { header: reportText('r.amount', 'Amount'), className: "text-end py-1 px-2 tabular-nums", headClassName: "text-end py-1 px-2", cell: (row) => formatCurrency(row.amountCents, workspace?.currency || openBooksCurrency()) },
            { header: reportText('r.threshold', 'Threshold'), className: "text-end py-1 px-2 tabular-nums", headClassName: "text-end py-1 px-2", cell: (row) => formatCurrency(row.thresholdCents, workspace?.currency || openBooksCurrency()) },
            { header: reportText('r.tin-last-4', 'TIN (last 4)'), className: "py-1 px-2 font-mono", headClassName: "text-left py-1 px-2", cell: (row) => row.tinLastFour ? `****${row.tinLastFour}` : 'MISSING' },
            { header: reportText('r.needs-details', 'Needs details'), className: "py-1 px-2 text-xs", headClassName: "text-left py-1 px-2", cell: (row) => row.needsTaxDetails ? words('us1099PreviewReportView.yesNeedsPayerRecipientDetails') : words('us1099PreviewReportView.no') },
          ]}
        />
      </ReportTableScroll>

      {/* Manual totals editor for demo/review (US-dollar books only) */}
      {usdBook && <ExpandableSection className="text-sm" title={reportText('r.edit-totals-for-this-preview-review-only-not-sav', 'Edit totals for this preview (review only, not saved)')}>
        <p className="text-xs text-[var(--muted)]">{reportText('r.totals-here-are-the-aggregated-vendor-payments-f', 'Totals here are the aggregated vendor payments for the chosen form/box/year. Editing does not change payments; it previews what the 1099 check sees. TIN shows last 4 only.')}</p>
        <div className="space-y-2 mt-2">
          {totals.map((t, idx) => <div key={t.vendorId || t.vendorName} className="grid grid-cols-2 sm:grid-cols-5 gap-2 items-end">
            <label className="block text-sm">{reportText('r.vendor', 'Vendor')} <input className={['input-field', field + ' w-full mt-1'].filter(Boolean).join(' ')} value={t.vendorName} onChange={e => {
              const next = [...totals]; next[idx] = { ...next[idx], vendorName: e.target.value, vendorId: next[idx].vendorId || `manual-${idx}` }; setManualEdits(next);
            }} /></label>
            <label className="block text-sm">{reportText('r.paid-cents', 'Paid cents')} <input inputMode="numeric" className={['input-field', field + ' w-full mt-1'].filter(Boolean).join(' ')} value={String(t.paidCents)} onChange={e => {
              const n = Number(e.target.value); const next = [...totals]; next[idx] = { ...next[idx], paidCents: Number.isSafeInteger(Math.round(n)) && n >= 0 ? Math.round(n) : 0 }; setManualEdits(next);
            }} /></label>
            <label className="block text-sm">{reportText('r.tin-last-4-2', 'TIN last 4')} <input className={['input-field', field + ' w-full mt-1'].filter(Boolean).join(' ')} value={t.tinLastFour || ''} onChange={e => {
              const v = e.target.value.replaceAll(/\D/g, '').slice(-4); const next = [...totals]; next[idx] = { ...next[idx], tinLastFour: v || undefined }; setManualEdits(next);
            }} placeholder="####" maxLength={4} /></label>
            <button type="button" className="min-h-11 px-3 rounded border border-[var(--line)]" onClick={() => { const next = totals.filter((_, i) => i !== idx); setManualEdits(next); }}>{reportText('r.remove', 'Remove')}</button>
          </div>)}
          <button type="button" className="min-h-11 px-4 rounded border border-[var(--line)]" onClick={() => setManualEdits([...totals, { vendorId: `manual-${totals.length}`, vendorName: 'New vendor', form, box, paidCents: 0 }])}>{reportText('r.add-vendor-total', 'Add vendor total')}</button>
        </div>
      </ExpandableSection>}
    </>}

    {!preview && <p role="alert" className="text-sm text-[var(--warn)]">{reportText('r.preview-error-check-tax-year-2020-2099-form-box', 'Preview error: check tax year (2020–2099), form/box pairing and that each total is a whole-cent non-negative number with a vendor name. This screen never files.')}</p>}

    <p className="text-xs text-[var(--muted)]">{reportText('r.capability', 'Capability:')} <b>{reportText('r.internal-test-or-demo-only', 'Internal, test or demo only')}</b> {reportText('r.review-drafts-only-payer-info-state-withholding', '— review drafts only; payer info, state withholding, corrections and the portal are separate. The CSV says “REVIEW ONLY — NOT IRIS” on every row.')}</p>
  </section>;
}
