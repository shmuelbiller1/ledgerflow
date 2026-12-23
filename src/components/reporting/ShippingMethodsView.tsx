import type { ColumnDef } from '@tanstack/react-table';
/**
 * A-124: Shipping methods and rates table — configure service catalogue items for shipping with
 * carrier, zone, transit days, flat charge, and optional free-shipping order threshold, plus a
 * live whole-cent rate calculator per currency.
 */
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import React, { useMemo, useState } from 'react';
import { Download, Plus, Trash2, Truck } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { downloadCsv } from '../../lib/csvExport';
import { formatCurrency, readAmountCents } from '../../lib/utils';
import {
  quoteShippingCharge,
  SHIPPING_METHODS_CSV_HEADERS,
  shippingMethodProblem,
  shippingMethodsCsvRows,
  shippingMethodsFromInventory,
} from '../../lib/shippingMethods';
import { fill, useReportText } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

const field = 'w-full px-3 py-2 text-sm bg-[var(--panel)] border border-[var(--line)] rounded-lg text-[var(--text)]';
const COMMON_CURRENCIES = ['USD', 'ILS', 'EUR', 'GBP', 'CAD', 'AUD'];

export default function ShippingMethodsView() {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const inventory = useLedgerStore(s => s.inventory);
  const capped = useLedgerStore(s => s.truncatedCollections.inventory);
  const failed = useDataNeedsStore(s => s.failed.inventory);
  const { loading } = useLedgerCollections('inventory');
  const workspaceCurrency = useAuthStore(s => s.getCurrentWorkspace()?.currency) || 'USD';
  const canWrite = useCurrentRole() !== 'viewer';
  const { addEntity, deleteEntity } = useEntityOperations();

  const [name, setName] = useState('');
  const [carrier, setCarrier] = useState('');
  const [zone, setZone] = useState('Domestic');
  const [currency, setCurrency] = useState(workspaceCurrency);
  const [rateInput, setRateInput] = useState('');
  const [freeAboveInput, setFreeAboveInput] = useState('');
  // the field whose amount could not be read, shown next to it as well as in the toast
  const [amountError, setAmountError] = useState<{ field: 'rate' | 'free'; message: string } | null>(null);
  const [minDays, setMinDays] = useState('');
  const [maxDays, setMaxDays] = useState('');
  const [calcSubtotalInput, setCalcSubtotalInput] = useState('100.00');
  const [calcCurrency, setCalcCurrency] = useState(workspaceCurrency);

  const rows = useMemo(
    () => shippingMethodsFromInventory(inventory || [], workspaceCurrency),
    [inventory, workspaceCurrency],
  );

  // null while the subtotal is not an amount: no fee is shown for an amount that was never read
  const calcSubtotalCents = readAmountCents(calcSubtotalInput, { currency: calcCurrency });

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const rateCents = readAmountCents(rateInput, { currency });
    const freeAboveCents = freeAboveInput.trim() === '' ? null : readAmountCents(freeAboveInput, { currency });
    setAmountError(null);
    if (rateCents === null) {
      const message = t('shippingMethodsView.enterRateAsAmountExample');
      setAmountError({ field: 'rate', message });
      toast.error(message);
      return;
    }
    if (freeAboveInput.trim() !== '' && freeAboveCents === null) {
      const message = t('shippingMethodsView.enterFreeShippingThresholdAs');
      setAmountError({ field: 'free', message });
      toast.error(message);
      return;
    }
    const min = minDays.trim() === '' ? undefined : Number(minDays);
    const max = maxDays.trim() === '' ? undefined : Number(maxDays);
    const problem = shippingMethodProblem({ name, rateCents, freeAboveCents, minDays: min, maxDays: max });
    if (problem) {
      toast.error(problem);
      return;
    }
    const slug = name.trim().toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 16);
    await addEntity('inventory', {
      name: name.trim(),
      sku: `SHIP-${slug || Date.now()}`,
      category: 'Shipping',
      itemType: 'service',
      unitPriceCents: rateCents,
      unitCostCents: 0,
      quantityAtHand: 0,
      metadata: {
        shippingMethod: {
          carrier: carrier.trim() || 'Standard carrier',
          zone: zone.trim() || 'Domestic',
          currency: currency.toUpperCase(),
          ...(freeAboveCents !== null ? { freeAboveCents } : {}),
          ...(min !== undefined ? { minDays: Math.round(min) } : {}),
          ...(max !== undefined ? { maxDays: Math.round(max) } : {}),
        },
      },
    });
    setName('');
    setRateInput('');
    setFreeAboveInput('');
    toast.success(t('shippingMethodsView.addedShippingMethodServiceItems'));
  };

  if (loading) {
    return <p className="p-6 text-sm text-[var(--muted)]">{reportText('r.loading-shipping-methods', 'Loading shipping methods…')}</p>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text)] tracking-tight flex items-center gap-2">
            <Truck className="w-6 h-6 text-[var(--brass-text)]" aria-hidden="true" />
            {reportText('r.shipping-methods-rates', 'Shipping Methods & Rates')}
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1">
            {reportText('r.each-method-is-saved-as-a-service-item-in-your-c', 'Each method is saved as a service item in your catalogue so it can be added directly as a line on invoices, estimates, and purchase orders with standard tax rules.')}
          </p>
        </div>
        <button
          type="button"
          disabled={Boolean(capped || failed || !rows.length)}
          onClick={() => downloadCsv('shipping-methods.csv', SHIPPING_METHODS_CSV_HEADERS, shippingMethodsCsvRows(rows))}
          className="min-h-11 px-4 py-2 text-sm font-semibold rounded-lg border border-[var(--line)] text-[var(--text)] hover:bg-[var(--elevated)] inline-flex items-center gap-2"
        >
          <Download className="w-4 h-4" aria-hidden="true" /> {reportText('r.export-csv', 'Export CSV')}
        </button>
      </div>

      {(capped || failed) && <p role="alert" className="text-sm text-[var(--muted)]">{reportText('r.the-inventory-list-is-capped-or-failed-only-the', 'The inventory list is capped or failed. Only the loaded items are shown; an edit here changes only the selected item.')}</p>}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-[var(--panel)] border border-[var(--line)] rounded-xl p-4">
        <div>
          <label htmlFor="ship-calc-sub" className="block text-xs font-semibold text-[var(--text)] mb-1">
            {reportText('r.preview-order-subtotal-rate-calculator', 'Preview order subtotal (rate calculator)')}
          </label>
          <input id="ship-calc-sub" type="text" inputMode="decimal" value={calcSubtotalInput} onChange={e => setCalcSubtotalInput(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} aria-invalid={calcSubtotalCents === null} aria-describedby={calcSubtotalCents === null ? 'ship-calc-sub-error' : undefined} />
          {calcSubtotalCents === null && <p id="ship-calc-sub-error" role="alert" className="mt-1 text-xs text-[var(--neg)]">{reportText('r.enter-the-subtotal-as-an-amount-for-example-100', 'Enter the subtotal as an amount, for example 100.00')}</p>}
        </div>
        <div>
          <label htmlFor="ship-calc-ccy" className="block text-xs font-semibold text-[var(--text)] mb-1">
            {reportText('r.order-currency', 'Order currency')}
          </label>
          <select id="ship-calc-ccy" value={calcCurrency} onChange={e => setCalcCurrency(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
            {[...new Set([workspaceCurrency, ...COMMON_CURRENCIES])].map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </div>
      </div>

      {canWrite && (
        <form onSubmit={handleAdd} className="bg-[var(--panel)] border border-[var(--line)] rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-bold text-[var(--text)]">{reportText('r.add-shipping-method', 'Add shipping method')}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label htmlFor="sm-name" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.method-name', 'Method name')}</label>
              <input id="sm-name" type="text" placeholder={reportText('r.express-2-day', 'Express 2-Day')} value={name} onChange={e => setName(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </div>
            <div>
              <label htmlFor="sm-carrier" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.carrier', 'Carrier')}</label>
              <input id="sm-carrier" type="text" placeholder={reportText('r.ups-dhl-israel-post', 'UPS / DHL / Israel Post')} value={carrier} onChange={e => setCarrier(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </div>
            <div>
              <label htmlFor="sm-zone" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.zone', 'Zone')}</label>
              <input id="sm-zone" type="text" placeholder={reportText('r.domestic-eu-us', 'Domestic / EU / US')} value={zone} onChange={e => setZone(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </div>
            <div>
              <label htmlFor="sm-ccy" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.currency-2', 'Currency')}</label>
              <select id="sm-ccy" value={currency} onChange={e => setCurrency(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                {[...new Set([workspaceCurrency, ...COMMON_CURRENCIES])].map(c => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="sm-rate" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.standard-rate', 'Standard rate')}</label>
              <input id="sm-rate" type="text" inputMode="decimal" placeholder="14.95" value={rateInput} onChange={e => { setRateInput(e.target.value); setAmountError(null); }} className={['input-field', field].filter(Boolean).join(' ')} aria-invalid={amountError?.field === 'rate'} aria-describedby={amountError?.field === 'rate' ? 'sm-rate-error' : undefined} />
              {amountError?.field === 'rate' && <p id="sm-rate-error" role="alert" className="mt-1 text-xs text-[var(--neg)]">{amountError.message}</p>}
            </div>
            <div>
              <label htmlFor="sm-free" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.free-above-optional', 'Free above (optional)')}</label>
              <input id="sm-free" type="text" inputMode="decimal" placeholder="150.00" value={freeAboveInput} onChange={e => { setFreeAboveInput(e.target.value); setAmountError(null); }} className={['input-field', field].filter(Boolean).join(' ')} aria-invalid={amountError?.field === 'free'} aria-describedby={amountError?.field === 'free' ? 'sm-free-error' : undefined} />
              {amountError?.field === 'free' && <p id="sm-free-error" role="alert" className="mt-1 text-xs text-[var(--neg)]">{amountError.message}</p>}
            </div>
            <div>
              <label htmlFor="sm-min" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.min-days', 'Min days')}</label>
              <input id="sm-min" type="number" min="0" step="1" placeholder="2" value={minDays} onChange={e => setMinDays(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </div>
            <div>
              <label htmlFor="sm-max" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.max-days', 'Max days')}</label>
              <input id="sm-max" type="number" min="0" step="1" placeholder="4" value={maxDays} onChange={e => setMaxDays(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </div>
          </div>
          <div className="flex justify-end">
            <button type="submit" className="min-h-11 px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] inline-flex items-center gap-1.5">
              <Plus className="w-4 h-4" aria-hidden="true" /> {reportText('r.add-method', 'Add method')}
            </button>
          </div>
        </form>
      )}

      {rows.length === 0 ? (
        <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-8 text-center">
          <p className="text-sm font-semibold text-[var(--text)]">{reportText('r.no-shipping-methods-configured', 'No shipping methods configured')}</p>
          <p className="text-xs text-[var(--muted)] mt-1">
            {reportText('r.add-carrier-rates-above-to-make-them-selectable', 'Add carrier rates above to make them selectable on invoices, estimates, and purchase orders.')}
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-[var(--line)] bg-[var(--panel)]">
          <TanStackDataGrid
            data={rows.map((r) => {
              const quote = calcSubtotalCents === null ? null : quoteShippingCharge(r, calcSubtotalCents, calcCurrency);
              return { r, quote };
            })}
            getRowId={({ r }) => r.id}
            caption={reportText('r.shipping-methods-and-calculated-charges', 'Shipping methods and calculated charges')}
            columnScope="shipping-methods"
            columnLabel={reportText('r.shipping-methods-and-calculated-charges', 'Shipping methods and calculated charges')}
            rowHeaderColumn="name"
            hidePaginationOnSinglePage

            columns={[
              {
                id: 'name', header: reportText('r.method', 'Method'), accessorFn: ({ r }) => r.name,
                cell: ({ row: { original: { r } } }) => (
                  <>
                    {r.name}
                    {r.sku && <span className="ml-1.5 text-xs text-[var(--muted)]">({r.sku})</span>}
                  </>
                ),
              },
              {
                id: 'carrier', header: reportText('r.carrier-zone', 'Carrier / Zone'), accessorFn: ({ r }) => r.carrier + ' · ' + r.zone,
                cell: ({ row: { original: { r } } }) => (
                  <>
                    {r.carrier} · {r.zone}
                  </>
                ),
              },
              {
                id: 'transit', header: reportText('r.transit', 'Transit'), accessorFn: ({ r }) => r.minDays,
                cell: ({ row: { original: { r } } }) =>
                  r.minDays !== undefined && r.maxDays !== undefined
                    ? fill(reportText('r.0-1-days', '{0}–{1} days'), { 0: r.minDays, 1: r.maxDays })
                    : r.minDays !== undefined
                      ? fill(reportText('r.0-d', '{0}d'), { 0: r.minDays })
                      : '—',
              },
              {
                id: 'rate', header: reportText('r.standard-rate', 'Standard rate'), accessorFn: ({ r }) => r.rateCents,
                cell: ({ row: { original: { r } } }) => <div className="text-end tabular-nums font-semibold">{formatCurrency(r.rateCents, r.currency)}</div>,
              },
              {
                id: 'threshold', header: reportText('r.free-from', 'Free from'), accessorFn: ({ r }) => r.freeAboveCents,
                cell: ({ row: { original: { r } } }) => (
                  <div className="text-end tabular-nums text-[var(--muted)]">
                    {r.freeAboveCents !== null ? formatCurrency(r.freeAboveCents, r.currency) : '—'}
                  </div>
                ),
              },
              {
                id: 'quote', header: `${reportText('r.calculated-fee', 'Calculated fee (')}${calcCurrency})`, accessorFn: ({ quote }) => quote?.chargeCents,
                cell: ({ row: { original: { r, quote } } }) => (
                  <div className="text-end tabular-nums font-semibold">
                    {quote === null ? (
                      <span className="text-xs font-normal text-[var(--muted)]">—</span>
                    ) : quote.chargeCents === null ? (
                      <span className="text-xs font-normal text-[var(--warn)] dark:text-[var(--warn)]">
                        {r.currency} {reportText('r.only-2', 'only')}
                      </span>
                    ) : (
                      <>
                        {formatCurrency(quote.chargeCents, r.currency)}
                        {quote.freeApplied && (
                          <span className="ml-1.5 inline-block px-1.5 py-0.5 text-xs rounded bg-[var(--pos)]/10 text-[var(--pos)] dark:text-[var(--pos)]">
                            {reportText('r.free-threshold-met', 'Free threshold met')}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                ),
              },
              ...(canWrite
                ? [
                    {
                      id: 'actions',
                      header: reportText('r.actions', 'Actions'),
                      cell: ({ row: { original: { r } } }) => (
                        <div className="text-end">
                          <button
                            type="button"
                            aria-label={fill(reportText('r.remove-shipping-method-0', 'Remove shipping method {0}'), { 0: r.name })}
                            onClick={() => deleteEntity('inventory', r.id)}
                            className="p-2 text-[var(--neg)] hover:bg-[var(--neg)]/10 dark:hover:bg-[var(--neg)]/30 rounded-lg"
                          >
                            <Trash2 className="w-4 h-4" aria-hidden="true" />
                          </button>
                        </div>
                      ),
                    },
                  ] satisfies ColumnDef<{ r: (typeof rows)[number]; quote: ReturnType<typeof quoteShippingCharge> | null }>[]
                : []),
            ]}
          />
        </div>
      )}
    </div>
  );
}
