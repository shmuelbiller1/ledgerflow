/**
 * E-34: "General Ledger XML (SAF-T)" card on Settings → Backup & Export.
 *
 * Built from the verified, checksum-checked server backup (never from the browser cache),
 * schema-validated in memory (`validateSaftLedgerXml`) before saving the `.xml` file.
 */
import { useId, useState } from 'react';
import { Download, FileCode2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { getLocalDateISO } from '../../../lib/utils';
import { verifiedBackupCollections } from '../../../lib/workspaceArchive';
import { buildSaftLedgerExport, type SaftSkippedItem } from '../../../lib/saftLedgerExport';
import type { ChartAccount, Customer, Transaction, Vendor } from '../../../types';
import { BRAND } from '../../../config/brand';
import { ISO_COUNTRIES, isoCountryOptionLabel } from '../../../lib/isoCountryReference';
import { useUIStore } from '../../../stores/useUIStore';
import { readVerifiedBackup, saveBlob, useServerExport } from '../../../hooks/useServerExport';

function readBooksCountry(ws: Record<string, unknown> | null | undefined): string {
  if (!ws || typeof ws !== 'object') return '';
  const taxProfiles = ws.taxProfiles as { books?: { place?: { country?: unknown } } } | undefined;
  const fromProfile = typeof taxProfiles?.books?.place?.country === 'string'
    ? taxProfiles.books.place.country.trim().toUpperCase()
    : '';
  if (/^[A-Z]{2}$/.test(fromProfile)) return fromProfile;
  const fromTop = typeof ws.country === 'string' ? ws.country.trim().toUpperCase() : '';
  return /^[A-Z]{2}$/.test(fromTop) ? fromTop : '';
}

export default function SaftLedgerExport() {
  const scope = useAuthStore(s => String(s.user?.uid || 'guest') + ':' + String(s.currentWorkspaceId || 'none'));
  return <SaftLedgerExportBody key={scope} />;
}

function SaftLedgerExportBody() {
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const uid = useAuthStore(s => s.user?.uid);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const role = useCurrentRole();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [countryOverride, setCountryOverride] = useState(() => readBooksCountry(workspace as unknown as Record<string, unknown>));
  const booksCountry = readBooksCountry(workspace as unknown as Record<string, unknown>);
  const countryListId = useId();
  const language = useUIStore(state => state.language);
  const [lastSkipped, setLastSkipped] = useState<SaftSkippedItem[]>([]);
  const allowed = !isGuest && (role === 'owner' || role === 'accountant') && Boolean(uid && workspaceId);
  const failure = 'The server export failed. No incomplete SAF-T XML file was downloaded.';

  const { start } = useServerExport({
    allowed,
    setBusy,
    setError,
    failure,
    run: async ({ workspaceId: selectedId, signal, stillHere }) => {
      const source = await readVerifiedBackup(selectedId, signal, failure);
      if (!stillHere()) return;
      const collections = await verifiedBackupCollections(source, selectedId);
      if (!stillHere()) return;

      const metaCurrency = typeof (source.metadata as Record<string, unknown> | undefined)?.currency === 'string'
        ? String((source.metadata as Record<string, unknown>).currency)
        : undefined;
      const wsRecord = (source.workspace && typeof source.workspace === 'object' ? source.workspace : {}) as Record<string, unknown>;
      const currency = String(wsRecord.currency || metaCurrency || workspace?.currency || '').trim();
      const resolvedCountry = (
        readBooksCountry(wsRecord) ||
        countryOverride.trim().toUpperCase() ||
        readBooksCountry(workspace as unknown as Record<string, unknown>)
      );
      if (!/^[A-Z]{2}$/.test(resolvedCountry)) {
        throw new Error('Set the books country in Settings → Tax Profiles or enter a 2-letter ISO country code before exporting SAF-T XML.');
      }

      const today = getLocalDateISO();
      const result = buildSaftLedgerExport({
        workspace: {
          id: selectedId,
          name: String(wsRecord.name || workspace?.name || selectedId),
          currency,
          taxId: typeof wsRecord.taxId === 'string' ? wsRecord.taxId : undefined,
          country: resolvedCountry,
          taxProfiles: wsRecord.taxProfiles as { books?: { place?: { country?: string } } } | undefined,
        },
        accounts: collections.accounts as ChartAccount[] | undefined,
        customers: collections.customers as Customer[] | undefined,
        vendors: collections.vendors as Vendor[] | undefined,
        transactions: collections.transactions as Transaction[] | undefined,
        ...(fromDate ? { fromDate } : {}),
        ...(toDate ? { toDate } : {}),
        createdDate: today,
      });

      saveBlob(
        new Blob([result.xml], { type: 'application/xml;charset=utf-8' }),
        `${BRAND.fileSlug}-saft-ledger-${selectedId.replace(/[^a-zA-Z0-9_-]/g, '_')}-${today}.xml`,
      );
      setLastSkipped(result.skipped);
      toast.success(
        `SAF-T XML written (${result.currency}): ${result.counts.accounts} accounts, `
        + `${result.counts.customers} customers, ${result.counts.suppliers} suppliers, `
        + `${result.counts.entries} entries.`,
      );
    },
  });

  return (
    <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-6">
      <div className="mb-4 flex items-center gap-3">
        <FileCode2 aria-hidden="true" className="text-[var(--brass-text)]" size={24} />
        <h3 className="font-bold text-[var(--text)]">General Ledger XML (SAF-T)</h3>
      </div>
      <p className="mb-3 text-sm text-[var(--muted)]">
        Standard Audit File (OECD SAF-T 2.00 XML) containing chart of accounts, opening and closing balances,
        customers, suppliers, and balanced general-ledger entries, schema-validated before download.
      </p>
      <div className="mb-4 flex flex-wrap gap-3 text-xs text-[var(--muted)]">
        <label className="flex flex-col gap-1">
          From (optional)
          <input
            type="date"
            aria-label="SAF-T start date"
            value={fromDate}
            onChange={e => setFromDate(e.target.value)}
            className="input-field min-h-9 rounded border border-[var(--line)] bg-[var(--panel)] px-2 py-1 text-[var(--text)]"
          />
        </label>
        <label className="flex flex-col gap-1">
          To (optional)
          <input
            type="date"
            aria-label="SAF-T end date"
            value={toDate}
            onChange={e => setToDate(e.target.value)}
            className="input-field min-h-9 rounded border border-[var(--line)] bg-[var(--panel)] px-2 py-1 text-[var(--text)]"
          />
        </label>
        <label className="flex flex-col gap-1">
          Country (ISO-2)
          <input
            type="text"
            maxLength={2}
            aria-label="SAF-T country code"
            placeholder="e.g. IL, US"
            value={countryOverride}
            list={countryListId}
            onChange={e => setCountryOverride(e.target.value.toUpperCase())}
            className="input-field min-h-9 w-24 rounded border border-[var(--line)] bg-[var(--panel)] px-2 py-1 uppercase text-[var(--text)]"
          />
          <datalist id={countryListId}>
            {ISO_COUNTRIES.map(c => <option key={c.alpha2} value={c.alpha2} label={isoCountryOptionLabel(c, language === 'he' ? 'he' : 'en')} data-suggested={c.alpha2 === booksCountry ? 'true' : undefined} />)}
          </datalist>
        </label>
      </div>
      {error && <p role="alert" className="mb-3 text-xs text-[var(--neg)]">{error}</p>}
      <button
        type="button"
        onClick={() => void start()}
        disabled={!allowed || busy}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] px-4 py-2 text-sm font-semibold text-[var(--text)] hover:bg-[var(--elevated)] disabled:opacity-40"
      >
        <Download size={16} aria-hidden="true" />
        {busy ? 'Preparing & validating SAF-T XML…' : 'Download SAF-T ledger (.xml)'}
      </button>
      {!allowed && (
        <p className="mt-2 text-xs text-[var(--muted)]">
          Only a signed-in workspace owner or accountant can export the SAF-T general ledger.
        </p>
      )}
      {lastSkipped.length > 0 && (
        <p role="status" className="mt-3 text-xs text-[var(--muted)]">
          Left out {lastSkipped.length} non-postable or incomplete record(s) ({lastSkipped.slice(0, 3).map(s => `${s.id}: ${s.reason}`).join('; ')}).
        </p>
      )}
    </div>
  );
}
