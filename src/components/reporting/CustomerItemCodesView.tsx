import ReportSchedule from './ReportSchedule';
/**
 * A-122: Customer-specific item codes — map internal catalogue items to each customer's part code
 * and buyer description, search either side instantly, flag duplicate codes for the same buyer, and
 * export CSV.
 */
import React, { useMemo, useState } from 'react';
import { Barcode, Download, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { downloadCsv } from '../../lib/csvExport';
import {
  buildCustomerItemCodeRows,
  CUSTOMER_ITEM_CODES_CSV_HEADERS,
  customerItemCodesCsvRows,
  customerItemCodesFromItem,
  upsertCustomerItemCode,
} from '../../lib/customerItemCodes';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';

/** Code names, form numbers, paths and identifiers shown as-is: they are not words to translate (EU-G1). */
const CODE_NAMES = { c0: 'ACME-PN-402' } as const;


const field = 'w-full px-3 py-2 text-sm bg-[var(--panel)] border border-[var(--line)] rounded-lg text-[var(--text)]';

export default function CustomerItemCodesView() {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const inventory = useLedgerStore(s => s.inventory);
  const customers = useLedgerStore(s => s.customers);
  const { loading } = useLedgerCollections('inventory', 'customers');
  const canWrite = useCurrentRole() !== 'viewer';
  const { updateEntity } = useEntityOperations();

  const [query, setQuery] = useState('');
  const [itemId, setItemId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [customerCode, setCustomerCode] = useState('');
  const [customerDescription, setCustomerDescription] = useState('');

  const rows = useMemo(
    () => buildCustomerItemCodeRows(inventory || [], customers || []),
    [inventory, customers],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(r =>
      `${r.customerName} ${r.customerCode} ${r.customerDescription || ''} ${r.itemName} ${r.internalSku}`
        .toLowerCase()
        .includes(q));
  }, [rows, query]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetItem = (inventory || []).find(i => i.id === itemId);
    if (!targetItem) {
      toast.error(t('customerItemCodesView.chooseInternalItem'));
      return;
    }
    if (!customerId) {
      toast.error(t('customerItemCodesView.chooseCustomer'));
      return;
    }
    if (!customerCode.trim()) {
      toast.error(t('customerItemCodesView.enterCustomerPartCode'));
      return;
    }
    const next = upsertCustomerItemCode(customerItemCodesFromItem(targetItem), {
      customerId,
      customerCode,
      customerDescription,
    });
    await updateEntity('inventory', targetItem.id, {
      metadata: { ...(targetItem.metadata || {}), customerItemCodes: next },
    });
    setCustomerCode('');
    setCustomerDescription('');
  };

  const handleRemove = async (targetItemId: string, targetCustomerId: string) => {
    const targetItem = (inventory || []).find(i => i.id === targetItemId);
    if (!targetItem) return;
    const next = upsertCustomerItemCode(customerItemCodesFromItem(targetItem), {
      customerId: targetCustomerId,
      customerCode: '',
    });
    await updateEntity('inventory', targetItem.id, {
      metadata: { ...(targetItem.metadata || {}), customerItemCodes: next },
    });
  };

  if (loading) {
    return <p className="p-6 text-sm text-[var(--muted)]">{reportText('r.loading-customer-item-codes', 'Loading customer item codes…')}</p>;
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[var(--text)] tracking-tight flex items-center gap-2">
            <Barcode className="w-6 h-6 text-[var(--brass-text)]" aria-hidden="true" />
            {reportText('r.customer-item-codes', 'Customer Item Codes')}
          </h1>
          <p className="text-sm text-[var(--muted)] mt-1">
            {reportText('r.cross-reference-each-buyer-s-part-numbers-and-de', 'Cross-reference each buyer\'s part numbers and descriptions against your internal SKUs so incoming customer orders resolve cleanly without altering catalogue SKUs or posted invoices.')}
          </p>
        </div>
        <button
          type="button"
          onClick={() => downloadCsv('customer-item-codes.csv', CUSTOMER_ITEM_CODES_CSV_HEADERS, customerItemCodesCsvRows(filtered))}
          className="min-h-11 px-4 py-2 text-sm font-semibold rounded-lg border border-[var(--line)] text-[var(--text)] hover:bg-[var(--elevated)] inline-flex items-center gap-2"
        >
          <Download className="w-4 h-4" aria-hidden="true" /> {reportText('r.export-csv', 'Export CSV')}
        </button>
      </div>

      <div>
        <label htmlFor="cic-search" className="block text-xs font-semibold text-[var(--text)] mb-1">
          {reportText('r.lookup-by-buyer-part-code-customer-name-or-inter', 'Lookup by buyer part code, customer name, or internal SKU')}
        </label>
        <input
          id="cic-search"
          type="search"
          placeholder={reportText('r.search-e-g-cust-9941-or-internal-sku', 'Search e.g. CUST-9941 or internal SKU…')}
          value={query}
          onChange={e => setQuery(e.target.value)}
          className={['input-field', field].filter(Boolean).join(' ')}
        />
      </div>

      {canWrite && (
        <form onSubmit={handleSave} className="bg-[var(--panel)] border border-[var(--line)] rounded-xl p-5 space-y-4">
          <h2 className="text-sm font-bold text-[var(--text)]">{reportText('r.add-or-update-buyer-part-code-mapping', 'Add or update buyer part code mapping')}</h2>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div>
              <label htmlFor="cic-customer" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.customer', 'Customer')}</label>
              <select id="cic-customer" value={customerId} onChange={e => setCustomerId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="">{reportText('r.select-customer', 'Select customer…')}</option>
                {(customers || []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="cic-item" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.internal-item', 'Internal item')}</label>
              <select id="cic-item" value={itemId} onChange={e => setItemId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
                <option value="">{reportText('r.select-item', 'Select item…')}</option>
                {(inventory || []).map(it => <option key={it.id} value={it.id}>{it.name}{it.sku ? ` (${it.sku})` : ''}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="cic-code" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.buyer-part-code', 'Buyer part code')}</label>
              <input id="cic-code" type="text" maxLength={80} placeholder={CODE_NAMES.c0} value={customerCode} onChange={e => setCustomerCode(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </div>
            <div>
              <label htmlFor="cic-desc" className="block text-xs font-semibold text-[var(--text)] mb-1">{reportText('r.buyer-item-title-optional', 'Buyer item title (optional)')}</label>
              <input id="cic-desc" type="text" maxLength={160} placeholder={reportText('r.buyer-po-wording', 'Buyer PO wording')} value={customerDescription} onChange={e => setCustomerDescription(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
            </div>
          </div>
          <div className="flex justify-end">
            <button type="submit" className="min-h-11 px-4 py-2 text-sm font-semibold rounded-lg bg-[var(--brass)] hover:bg-[var(--brass-hover)] text-[var(--on-brass)] inline-flex items-center gap-1.5">
              <Plus className="w-4 h-4" aria-hidden="true" /> {reportText('r.save-mapping', 'Save mapping')}
            </button>
          </div>
        </form>
      )}

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-8 text-center">
          <p className="text-sm font-semibold text-[var(--text)]">{reportText('r.no-buyer-part-codes-matched', 'No buyer part codes matched')}</p>
          <p className="text-xs text-[var(--muted)] mt-1">
            {reportText('r.add-a-mapping-above-to-link-a-customer-s-part-nu', 'Add a mapping above to link a customer\'s part number to your internal catalogue item.')}
          </p>
        </div>
      ) : (
        <div className="min-w-0 rounded-xl border border-[var(--line)] bg-[var(--panel)]">
          <ReportSchedule
            caption={reportText('r.customer-part-numbers-cross-reference', 'Customer part numbers cross-reference')}
            captionClassName="sr-only"
            headRowClassName="border-b border-[var(--line)] text-xs font-semibold text-[var(--muted)]"
            bodyClassName="divide-y divide-[var(--line)]"
            rows={filtered} rowKey={r => JSON.stringify([r.itemId, r.customerId])}
            columns={[
              { header: reportText('r.customer', 'Customer'), className: 'font-medium text-[var(--text)]', cell: r => r.customerName },
              { header: reportText('r.buyer-part-code', 'Buyer part code'), rowHeader: true, className: 'font-mono font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)]', cell: r => <>{r.customerCode}
                    {r.duplicateForCustomer && (
                      <span className="ms-2 inline-block px-2 py-0.5 text-xs font-sans font-bold rounded bg-[var(--warn-soft)] text-[var(--warn)] dark:text-[var(--warn)]">
                        {reportText('r.duplicate-for-buyer', 'Duplicate for buyer')}
                      </span>
                    )}</> },
              { header: reportText('r.buyer-title', 'Buyer title'), className: 'text-[var(--muted)]', cell: r => r.customerDescription || '—' },
              { header: reportText('r.internal-item', 'Internal item'), className: 'text-[var(--text)]', cell: r => r.itemName },
              { header: reportText('r.internal-sku', 'Internal SKU'), className: 'font-mono text-[var(--muted)]', cell: r => r.internalSku || '—' },
              canWrite ? { header: reportText('r.actions', 'Actions'), align: 'right', cell: r => <button
                        type="button"
                        aria-label={fill(reportText('r.remove-0-for-1', 'Remove {0} for {1}'), { 0: r.customerCode, 1: r.customerName })}
                        onClick={() => handleRemove(r.itemId, r.customerId)}
                        className="p-2 text-[var(--neg)] hover:bg-[var(--neg)]/10 dark:hover:bg-[var(--neg)]/30 rounded-lg"
                      >
                        <Trash2 className="w-4 h-4" aria-hidden="true" />
                      </button> } : false,
            ]} />
        </div>
      )}
    </div>
  );
}
