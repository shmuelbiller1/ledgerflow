/**
 * E-58 (P1): the accountant export pack. One action gives the accountant the trial balance, the
 * general ledger, A/R, A/P and tax liability by period, as a ZIP of CSV files (UTF-8 byte-order mark,
 * so Excel shows Hebrew and accents) and as a print/PDF pack.
 *
 * The figures come from the existing report code (`src/lib/accountantExportPack.ts`) — this screen
 * only chooses a period, guards against an incomplete browser cache, and offers the files. It does
 * not post, file, or change a rate.
 */
import { RowTable } from '../ui/RowTable';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileArchive, Printer, ShieldCheck } from 'lucide-react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { LEDGER_COLLECTIONS } from '../../lib/ledgerCollections';
import type { LedgerKey } from '../../lib/ledgerCollections';
import {
  accountantPackFileName, accountantPackZip, buildAccountantPack, packSlug,
} from '../../lib/accountantExportPack';
import type { AccountantPack, AccountantPackSection } from '../../lib/accountantExportPack';
import { downloadCsv } from '../../lib/csvExport';
import { formatCurrency, getLocalDateISO, workspaceYearMonth, formatDate } from '../../lib/utils';
import ReportTableScroll from './ReportTableScroll';
import ExpandableSection from '../ui/ExpandableSection';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

/** A ledger can hold tens of thousands of lines; the screen and the printed pack show this many, the CSV has every row. */
const LEDGER_PREVIEW_ROWS = 500;

const COLLECTIONS: LedgerKey[] = ['customers', 'vendors', 'invoices', 'bills', 'creditNotes', 'vendorCredits'];

function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** Rows from this workspace (or with no workspace field, as the demo rows have). */
function scoped<T extends { workspaceId?: string }>(rows: T[], workspaceId: string | null): T[] {
  if (!workspaceId) return rows;
  return rows.filter(row => !row.workspaceId || row.workspaceId === workspaceId);
}

function SectionPreview({ section, currency }: { section: AccountantPackSection; currency: string }) {
  const reportText = useReportText();
  const cut = section.key === 'general-ledger' && section.rows.length > LEDGER_PREVIEW_ROWS;
  const rows = (cut ? section.rows.slice(0, LEDGER_PREVIEW_ROWS) : section.rows).map((cells, rowNumber) => ({
    id: `${section.key}:${rowNumber}`,
    cells: cells.map(cell => String(cell ?? '')),
  }));
  return (
    <ExpandableSection
      defaultOpen
      dataAttributes={{ 'data-accountant-section': section.key }}
      className="bg-[var(--surface)]"
      title={<>{section.title} · {fill(section.rows.length === 1 ? reportText('r.n-row', '{n} row') : reportText('r.n-rows', '{n} rows'), { n: section.rows.length.toLocaleString('en-US') })} · {section.fileName}</>}
    >
      <ul className="mt-2 list-disc ps-5 text-xs text-[var(--muted)]">
        {section.notes.map(note => <li key={note}>{note}</li>)}
      </ul>
      <ReportTableScroll nameFromCaption allowDisplayedExport={false}>
        <RowTable
          caption={
            <>
              {section.title} ({currency})
            </>
          }
          captionClassName="sr-only"
          tableClassName="mt-3 w-full text-xs"
          headRowClassName=""
          bodyClassName=""
          rowClassName="border-t border-[var(--line)]/60"
          rows={rows}
          rowKey={(row) => row.id}
          columns={section.headers.map((header, column) => ({
            header,
            rowHeader: column === (section.key === 'trial-balance' || section.key === 'general-ledger' ? 1 : 0),
            headClassName: 'whitespace-nowrap py-1 pe-3 text-start font-semibold',
            className: column === 0 ? 'py-1 pe-3 text-start font-normal' : 'py-1 pe-3 text-end tabular-nums',
            cell: (row: (typeof rows)[number]) => row.cells[column] ?? '',
          }))}
        />
      </ReportTableScroll>
      {cut && (
        <p className="mt-2 text-xs text-[var(--muted)]">
          {reportText('r.showing-the-first', 'Showing the first')} {LEDGER_PREVIEW_ROWS.toLocaleString('en-US')} {reportText('r.ledger-rows-the-csv-file-in-the-zip-holds-all', 'ledger rows. The CSV file in the ZIP holds all')}{' '}
          {section.rows.length.toLocaleString('en-US')} {reportText('r.rows-for-the-period', 'rows for the period.')}
        </p>
      )}
    </ExpandableSection>
  );
}

export default function AccountantExportPackView({ startDate: pageStartDate, endDate: pageEndDate }: { startDate?: string; endDate?: string } = {}) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const accounts = useLedgerStore(s => s.accounts);
  const transactions = useLedgerStore(s => s.transactions);
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const failed = useDataNeedsStore(s => s.failed);
  const loaded = useDataNeedsStore(s => s.loaded);
  const loadedWorkspaceId = useDataNeedsStore(s => s.loadedWorkspaceId);
  const { loading } = useLedgerCollections('customers', 'vendors', 'invoices', 'bills', 'creditNotes', 'vendorCredits');

  const thisYear = workspaceYearMonth().year;
  // The Reports page period is the default; typing a date is kept, and the pack remembers the dates
  // it was built from, so no effect has to reset state.
  const [chosen, setChosen] = useState<{ start?: string; end?: string }>({});
  const startDate = chosen.start ?? pageStartDate ?? `${thisYear}-01-01`;
  const endDate = chosen.end ?? pageEndDate ?? getLocalDateISO();
  const setStartDate = (value: string) => setChosen(current => ({ ...current, start: value }));
  const setEndDate = (value: string) => setChosen(current => ({ ...current, end: value }));
  const [includeEmptyAccounts, setIncludeEmptyAccounts] = useState(false);
  // The prepared pack remembers the inputs it was built from; changing any of them makes it stale
  // during render, so an old period's figures can never be downloaded.
  const [prepared, setPrepared] = useState<{
    pack: AccountantPack; startDate: string; endDate: string; includeEmptyAccounts: boolean; workspaceId: string | null;
  } | null>(null);
  const pack = prepared && prepared.startDate === startDate && prepared.endDate === endDate
    && prepared.includeEmptyAccounts === includeEmptyAccounts && prepared.workspaceId === workspaceId ? prepared.pack : null;
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const currency = workspace?.currency || openBooksCurrency();
  const validPeriod = /^\d{4}-\d{2}-\d{2}$/.test(startDate) && /^\d{4}-\d{2}-\d{2}$/.test(endDate) && startDate <= endDate;
  const capped = useMemo(() => isGuest || loading ? [] : ([...COLLECTIONS, 'transactions', 'accounts'] as LedgerKey[])
    .filter(key => isCollectionCapped(truncated, key) || failed[key] || !loaded[key]), [isGuest, loading, truncated, failed, loaded]);
  const blockers = useMemo(() => [
    ...(isGuest ? [t('accountantExportPackView.demoWorkspaceSignRealWorkspace')] : []),
    ...(!workspaceId ? [t('accountantExportPackView.chooseWorkspaceBeforePreparingPack')] : []),
    ...(loading ? [t('accountantExportPackView.waitingWorkspacesCustomersVendorsInvoices')] : []),
    ...(!loading && loadedWorkspaceId !== workspaceId ? [t('accountantExportPackView.loadedListsBelongAnotherWorkspace')] : []),
    ...(capped.length ? [t('accountantExportPackView.browserListIncompleteFailedLoad', { capped: capped.map(key => LEDGER_COLLECTIONS[key].collection).join(', ') })] : []),
    ...(!validPeriod ? [t('accountantExportPackView.chooseValidPeriodBothDates')] : []),
  ], [isGuest, workspaceId, loading, loadedWorkspaceId, capped, validPeriod, t]);

  const canPrepare = blockers.length === 0 && !preparing;

  const prepare = () => {
    if (!canPrepare) return;
    setPreparing(true);
    setError('');
    setPrepared(null);
    // Let the button's "Preparing…" paint before the ledger walk (the pack reuses the report code).
    window.setTimeout(() => {
      try {
        const built = buildAccountantPack({
          books: workspace,
          workspaceName: workspace?.name || 'Workspace',
          currency,
          startDate,
          endDate,
          asOfDate: getLocalDateISO(),
          generatedAt: new Date().toISOString(),
          accounts: scoped(accounts, workspaceId),
          transactions: scoped(transactions, workspaceId),
          customers: scoped(customers, workspaceId),
          vendors: scoped(vendors, workspaceId),
          invoices: scoped(invoices, workspaceId),
          bills: scoped(bills, workspaceId),
          creditNotes: scoped(creditNotes, workspaceId),
          vendorCredits: scoped(vendorCredits, workspaceId),
          customFields: workspace?.customFields,
          includeEmptyAccounts,
        });
        if (alive.current) setPrepared({ pack: built, startDate, endDate, includeEmptyAccounts, workspaceId });
      } catch (cause) {
        if (alive.current) setError(cause instanceof Error ? cause.message : t('accountantExportPackView.packCouldNotBePrepared'));
      } finally {
        if (alive.current) setPreparing(false);
      }
    }, 0);
  };

  const money = (cents: number) => formatCurrency(cents, currency);
  const folder = pack ? `accountant-pack-${packSlug(pack.workspaceName)}-${pack.startDate}-to-${pack.endDate}` : '';

  return (
    <section aria-labelledby="accountant-pack-title" className="p-4 min-w-0 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <FileArchive aria-hidden="true" className="mt-2 h-6 w-6 text-[var(--brass-text)]" />
          <div>
            <h2 id="accountant-pack-title" className="text-lg font-semibold">{reportText('r.accountant-export-pack', 'Accountant export pack')}</h2>
            <p className="text-sm text-[var(--muted)]">
              {reportText('r.trial-balance-general-ledger-a-r-a-p-and-tax-lia', 'Trial balance, general ledger, A/R, A/P and tax liability by month for the period you choose, in one ZIP of CSV files and one printable pack. Read-only: nothing here posts, files a return or changes a rate.')}
            </p>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4" data-print-hide>
        <label className="text-xs font-semibold">
          <span className="mb-1 block">{reportText('r.from', 'From')}</span>
          <input aria-label={reportText('r.pack-start-date', 'Pack start date')} type="date" value={startDate} onChange={event => setStartDate(event.target.value)}
            className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 py-1.5 text-sm" />
        </label>
        <label className="text-xs font-semibold">
          <span className="mb-1 block">{reportText('r.to', 'To')}</span>
          <input aria-label={reportText('r.pack-end-date', 'Pack end date')} type="date" value={endDate} onChange={event => setEndDate(event.target.value)}
            className="input-field min-h-11 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-3 py-1.5 text-sm" />
        </label>
        <label className="flex min-h-11 items-center gap-2 text-xs">
          <input type="checkbox" checked={includeEmptyAccounts} onChange={event => setIncludeEmptyAccounts(event.target.checked)} />
          {reportText('r.list-accounts-with-no-balance-and-no-movement', 'List accounts with no balance and no movement')}
        </label>
        <button type="button" onClick={prepare} disabled={!canPrepare}
          className="min-h-11 rounded-xl border border-[var(--line)] px-4 py-2 text-sm font-semibold disabled:opacity-40">
          {preparing ? reportText('r.preparing', 'Preparing…') : pack ? reportText('r.prepare-again', 'Prepare again') : reportText('r.prepare-pack', 'Prepare pack')}
        </button>
      </div>

      {blockers.length > 0 && (
        <ul role="alert" aria-label={reportText('r.why-the-pack-cannot-be-prepared', 'Why the pack cannot be prepared')} className="list-disc ps-5 text-sm text-[var(--muted)]">
          {blockers.map(message => <li key={message}>{message}</li>)}
        </ul>
      )}
      {preparing && <p role="status" className="text-sm text-[var(--muted)]">{reportText('r.reading-the-ledger-and-the-documents', 'Reading the ledger and the documents…')}</p>}
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}

      {!pack && !preparing && blockers.length === 0 && (
        <p className="text-sm text-[var(--muted)]">
          {reportText('r.choose-the-period-the-accountant-asked-for-then', 'Choose the period the accountant asked for, then prepare. A/R and A/P show what is still open on the day you prepare the pack; the tax section groups the period by calendar month.')}
        </p>
      )}

      {pack && blockers.length === 0 && (
        <>
          <div className="flex flex-wrap gap-3" data-print-hide>
            <button type="button" onClick={() => downloadBlob(accountantPackFileName(pack), accountantPackZip(pack))}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[var(--brass)] px-4 py-2 text-sm font-bold text-[var(--ink)]">
              <Download aria-hidden="true" className="h-4 w-4" /> {reportText('r.download-csv-pack-zip', 'Download CSV pack (ZIP)')}
            </button>
            <button type="button" onClick={() => window.print()}
              className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-[var(--line)] px-4 py-2 text-sm font-semibold">
              <Printer aria-hidden="true" className="h-4 w-4" /> {reportText('r.print-save-as-pdf', 'Print / Save as PDF')}
            </button>
            <p className="basis-full text-xs text-[var(--muted)]">
              {reportText('r.the-zip-holds', 'The ZIP holds')} {pack.sections.length + 1} {reportText('r.files-in', 'files in')} <code>{folder}</code>{reportText('r.one-csv-per-section-plus-a-readme-with-the-cross', ': one CSV per section plus a README with the cross-checks. Every CSV starts with a UTF-8 byte-order mark. The PDF is your browser\'s print dialog → Save as PDF, like the other report packs.')}
            </p>
          </div>

          <div data-print-root className="space-y-4">
            <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 text-sm">
              <h3 className="text-base font-semibold"><bdi dir="auto">{pack.workspaceName}</bdi> · {formatDate(pack.startDate)} – {formatDate(pack.endDate)}</h3>
              <p className="text-xs text-[var(--muted)]">
                {reportText('r.prepared', 'Prepared')} {pack.generatedAt.slice(0, 16).replace('T', ' ')} {reportText('r.utc-a-r-and-a-p-open-balances-read-on', 'UTC · A/R and A/P open balances read on')} {formatDate(pack.asOfDate)} · {currency} {reportText('r.format', '· format')} {pack.format}
              </p>
              <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
                <div><dt className="text-xs text-[var(--muted)]">{reportText('r.trial-balance-debits-credits', 'Trial balance debits / credits')}</dt>
                  <dd className="font-semibold tabular-nums">{money(pack.totals.debitCents)} / {money(pack.totals.creditCents)}{pack.totals.debitCents === pack.totals.creditCents ? '' : ` ${reportText('r.not-equal', '— not equal')}`}</dd></div>
                <div><dt className="text-xs text-[var(--muted)]">{reportText('r.accounts-receivable-open', 'Accounts receivable open')}</dt><dd className="font-semibold tabular-nums">{money(pack.totals.receivableCents)}</dd></div>
                <div><dt className="text-xs text-[var(--muted)]">{reportText('r.accounts-payable-open', 'Accounts payable open')}</dt><dd className="font-semibold tabular-nums">{money(pack.totals.payableCents)}</dd></div>
                <div><dt className="text-xs text-[var(--muted)]">{reportText('r.tax-liability-for-the-period-negative-to-reclaim', 'Tax liability for the period (negative: to reclaim)')}</dt><dd className="font-semibold tabular-nums">{money(pack.totals.taxDueCents)}</dd></div>
              </dl>
              <p className="mt-3 inline-flex items-start gap-2 text-xs text-[var(--muted)]">
                <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4" />
                {reportText('r.built-from-the-records-loaded-for-this-workspace', 'Built from the records loaded for this workspace. If a list reached its limit, the download is blocked above instead of shipping an incomplete pack. Review the figures with your accountant; this is not a statutory filing.')}
              </p>
              {pack.warnings.length > 0 && (
                <ul role="alert" aria-label={reportText('r.pack-warnings', 'Pack warnings')} className="mt-3 list-disc ps-5 text-sm text-[var(--neg)]">
                  {pack.warnings.map(warning => <li key={warning}>{warning}</li>)}
                </ul>
              )}
            </div>

            {pack.sections.map(section => (
              <div key={section.key} className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2" data-print-hide>
                  <h3 className="text-sm font-semibold">{section.title}</h3>
                  <button type="button" onClick={() => downloadCsv(section.fileName, section.headers, section.rows)}
                    className="min-h-11 rounded-lg border border-[var(--line)] px-3 py-1.5 text-xs font-semibold">
                    {reportText('r.download', 'Download')} {section.fileName}
                  </button>
                </div>
                <SectionPreview section={section} currency={currency} />
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
