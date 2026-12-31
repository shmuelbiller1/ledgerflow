/**
 * A-46 / A-172: Printable delivery notes from sales orders and invoices in English ('en', LTR)
 * and Hebrew ('he', RTL), numbered in their own DN-YYYY-NNN series, with an option to hide or
 * show prices (default: goods only, no prices).
 */
import { RowTable } from '../ui/RowTable';
import { useKeptState } from '../../hooks/useKeptState';
import React, { useMemo, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import {
  buildDeliveryNote,
  DELIVERY_NOTE_LABELS,
  deliveryNoteColumns,
  nextDeliveryNoteNumber,
  type DeliveryNoteLanguage,
  type DeliveryNoteOrder,
} from '../../lib/deliveryNoteDocument';
import { orderDeliveries, type Delivery } from '../../lib/deliveries';
import { csvMoneyIn, downloadCsv } from '../../lib/csvExport';
import { formatCurrency, getLocalDateISO, formatDate } from '../../lib/utils';
import type { Customer, Estimate, InventoryItem, Invoice, Transaction } from '../../types';
import ReportTableScroll from './ReportTableScroll';
import { printElementById } from '../../lib/printRoot';
import { fill, useReportText } from './useReportText';
import { isMenuLanguage, languageEndonym, localized, MENU_LANGUAGES } from '../../locales/config';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

interface SourceEntry {
  key: string;
  label: string;
  currency: string;
  order: DeliveryNoteOrder;
  delivery: Pick<Delivery, 'deliveryId' | 'date' | 'lines'>;
}

export default function DeliveryNotesReportView({ embedded = false }: { embedded?: boolean } = {}) {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const userId = useAuthStore(s => s.user?.uid);
  return <DeliveryNotesContent key={JSON.stringify([userId, workspaceId])} embedded={embedded} />;
}

function DeliveryNotesContent({ embedded }: { embedded: boolean }) {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const homeCurrency = (workspace?.currency || openBooksCurrency()).toUpperCase();
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const failed = useDataNeedsStore(s => s.failed);
  const { loading } = useLedgerCollections('estimates', 'invoices', 'inventory', 'customers');

  const estimates = useLedgerStore(s => s.estimates) as Estimate[];
  const invoices = useLedgerStore(s => s.invoices) as Invoice[];
  const inventory = useLedgerStore(s => s.inventory) as InventoryItem[];
  const customers = useLedgerStore(s => s.customers) as Customer[];
  const transactions = useLedgerStore(s => s.transactions) as Transaction[];

  const today = getLocalDateISO();
  const currentYear = today.slice(0, 4) || '2026';

  const itemsById = useMemo(
    () => new Map((inventory || []).filter(i => !workspaceId || !i.workspaceId || i.workspaceId === workspaceId).map(i => [i.id, i])),
    [inventory, workspaceId],
  );
  const customersById = useMemo(
    () => new Map((customers || []).filter(c => !workspaceId || !c.workspaceId || c.workspaceId === workspaceId).map(c => [c.id, c])),
    [customers, workspaceId],
  );

  const { sources, existingNumbers } = useMemo(() => {
    const list: SourceEntry[] = [];
    const numbers: string[] = [];

    for (const est of estimates || []) {
      if (workspaceId && est.workspaceId && est.workspaceId !== workspaceId) continue;
      if (est.status === 'declined') continue;
      const customer = est.customerId ? customersById.get(est.customerId) : undefined;
      const customerName = est.customerName || customer?.name || t('contactBalanceSummaryView.customer');
      const currency = (customer?.currency || homeCurrency).toUpperCase();
      const orderNum = est.number || est.id;

      const orderDoc: DeliveryNoteOrder = {
        id: est.id,
        number: orderNum,
        customerName,
        ...(est.customerReference ? { customerReference: est.customerReference } : {}),
        lines: (est.lines || []).map(l => {
          const item = l.itemId ? itemsById.get(l.itemId) : undefined;
          return {
            description: l.description || item?.name || '',
            unitPriceCents: l.unitPriceCents,
            ...(item?.measurementUnit ? { measurementUnit: item.measurementUnit } : {}),
          };
        }),
      };

      const recordedDeliveries = orderDeliveries(transactions || [], est.id);
      for (const del of recordedDeliveries) {
        if (del.lines.length > 0) {
          list.push({
            key: `order-delivery:${est.id}:${del.deliveryId}`,
            label: fill(reportText('r.sales-order-0-delivery-1-2', 'Sales Order {0} · Delivery {1} · {2}'), { 0: orderNum, 1: formatDate(del.date), 2: customerName }),
            currency,
            order: orderDoc,
            delivery: del,
          });
        }
      }

      if (orderDoc.lines.length > 0) {
        list.push({
          key: `order:${est.id}`,
          label: fill(reportText('r.sales-order-0-1', 'Sales Order {0} · {1}'), { 0: orderNum, 1: customerName }),
          currency,
          order: orderDoc,
          delivery: {
            deliveryId: `dlv_${est.id}`,
            date: est.date || today,
            lines: (est.lines || []).map((l, position) => ({
              position,
              itemId: l.itemId || `line-${position}`,
              quantity: Number(l.quantity) || 0,
              entryId: `${est.id}_${position}`,
            })),
          },
        });
      }
    }

    for (const inv of invoices || []) {
      if (workspaceId && inv.workspaceId && inv.workspaceId !== workspaceId) continue;
      if (inv.status === 'void' || inv.status === 'cancelled' || inv.status === 'rejected') continue;
      const customer = inv.customerId ? customersById.get(inv.customerId) : undefined;
      const customerName = inv.customerName || customer?.name || t('contactBalanceSummaryView.customer');
      const currency = (inv.currency || homeCurrency).toUpperCase();
      const invNum = inv.number || inv.id;
      const metaDn = typeof inv.metadata?.deliveryNoteNumber === 'string' ? inv.metadata.deliveryNoteNumber : undefined;
      if (metaDn) numbers.push(metaDn);

      const invItems = inv.items || [];
      if (invItems.length > 0) {
        const orderDoc: DeliveryNoteOrder = {
          id: inv.id,
          number: invNum,
          customerName,
          lines: invItems.map(l => {
            const item = l.itemId ? itemsById.get(l.itemId) : undefined;
            return {
              description: l.description || item?.name || '',
              unitPriceCents: l.rateCents,
              ...(item?.measurementUnit ? { measurementUnit: item.measurementUnit } : {}),
              // A-112: the invoice line's recorded serials and lot print on the note; order and delivery lines record none
              ...((l.serialNumbers || []).length ? { serialNumbers: l.serialNumbers } : {}),
              ...(l.lotNumber ? { lotNumber: l.lotNumber } : {}),
            };
          }),
        };
        list.push({
          key: `invoice:${inv.id}`,
          label: fill(reportText('r.invoice-0-1', 'Invoice {0} · {1}'), { 0: invNum, 1: customerName }),
          currency,
          order: orderDoc,
          delivery: {
            deliveryId: `dlv_${inv.id}`,
            date: inv.date || inv.dueDate || today,
            lines: invItems.map((l, position) => ({
              position,
              itemId: l.itemId || l.id || `line-${position}`,
              quantity: Number(l.quantity) || 0,
              entryId: `${inv.id}_${position}`,
            })),
          },
        });
      }
    }

    return { sources: list, existingNumbers: numbers };
  }, [estimates, invoices, transactions, itemsById, customersById, workspaceId, homeCurrency, today, reportText, t]);

  const defaultNextNumber = useMemo(
    () => nextDeliveryNoteNumber(existingNumbers, currentYear),
    [existingNumbers, currentYear],
  );

  const [selectedKey, setSelectedKey] = useState<string>('');
  const [language, setLanguage] = useState<DeliveryNoteLanguage>('en');
  const [showPrices, setShowPrices] = useState<boolean>(false);
  const [customNumber, setCustomNumber] = useState<string>('');
  const [customDate, setCustomDate] = useState<string>('');

  const [search, setSearch] = useState('');
  const [sourceType, setSourceType] = useKeptState('report.delivery-notes.sourceType', 'all');
  const filteredSources = useMemo(() => sources.filter(source =>
    (sourceType === 'all' || (sourceType === 'invoice' ? source.key.startsWith('invoice:') : source.key.startsWith('order'))) &&
    source.label.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())), [sources, sourceType, search]);
  const selected = filteredSources.find(s => s.key === selectedKey) || filteredSources[0];
  const effectiveNumber = customNumber.trim() || defaultNextNumber;
  const effectiveDate = customDate || selected?.delivery.date || today;

  const doc = useMemo(() => {
    if (!selected) return null;
    // a line with no name takes the note's own word for "item", not the screen's language: the note goes to the customer
    const unnamed = DELIVERY_NOTE_LABELS[language].item;
    return buildDeliveryNote({
      order: { ...selected.order, lines: selected.order.lines.map(line => (line.description ? line : { ...line, description: unnamed })) },
      delivery: { ...selected.delivery, date: effectiveDate },
      number: effectiveNumber,
      company: workspace?.name || '',
      language,
      showPrices,
    });
  }, [selected, effectiveNumber, effectiveDate, workspace, language, showPrices]);

  const hasSerials = useMemo(() => (doc?.rows || []).some(r => r.serials), [doc]);
  const hasLots = useMemo(() => (doc?.rows || []).some(r => r.lot), [doc]);
  const columns = useMemo(
    () => deliveryNoteColumns(showPrices, language, { serials: hasSerials, lot: hasLots }),
    [showPrices, language, hasSerials, hasLots],
  );

  const partial = Boolean(
    truncated.estimates || truncated.invoices || truncated.inventory || truncated.customers ||
    failed.estimates || failed.invoices || failed.inventory || failed.customers,
  );

  const exportCsv = () => {
    if (!doc || !selected) return;
    const money = csvMoneyIn(selected.currency);
    downloadCsv(
      `delivery-note-${doc.number}.csv`,
      columns,
      doc.rows.map(r => {
        const base: Array<string | number> = [r.item, r.quantity];
        if (doc.showPrices) {
          base.push(
            r.unitPriceCents !== undefined ? money(r.unitPriceCents) : '',
            r.amountCents !== undefined ? money(r.amountCents) : '',
          );
        }
        if (hasSerials) base.push(r.serials || '');
        if (hasLots) base.push(r.lot || '');
        return base;
      }),
    );
  };

  return (
    <section aria-label={reportText('r.delivery-notes', 'Delivery notes')} className="p-4 space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2" data-print-hide>
        <div>
          <h2>{reportText('r.delivery-notes-en-he', 'Delivery notes (EN / HE)')}</h2>
          <p className="text-sm text-[var(--muted)]">
            {reportText('r.printable-delivery-notes-from-sales-orders-and-i', 'Printable delivery notes from sales orders and invoices, numbered in their own series (')}{defaultNextNumber}{reportText('r.in-english-or-hebrew-with-prices-hidden-by-defau', '), in English or Hebrew, with prices hidden by default. Serials and lots print only when the source invoice line recorded them; delivery entries record none, so those notes show none.')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => embedded ? window.print() : printElementById('delivery-note-sheet')}
            disabled={!doc}
            className="min-h-11 px-3 py-1.5 rounded border text-sm disabled:opacity-50"
          >
            {reportText('r.print-delivery-note', 'Print delivery note')}
          </button>
          <button
            type="button"
            onClick={exportCsv}
            disabled={!doc}
            className="min-h-11 px-3 py-1.5 rounded border text-sm disabled:opacity-50"
          >
            {reportText('r.download-csv', 'Download CSV')}
          </button>
        </div>
      </div>

      {loading && <p role="status" className="text-sm text-[var(--muted)]">{reportText('r.loading-orders-and-invoices', 'Loading orders and invoices…')}</p>}
      {partial && (
        <p role="alert" className="text-sm text-[var(--warn)]">
          {reportText('r.orders-invoices-items-or-customers-are-only-part', 'Orders, invoices, items or customers are only partly loaded; documents outside the loaded list are not shown.')}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3" data-print-hide>
        <label className="flex flex-col gap-1 text-sm">{reportText('r.find-source-document', 'Find source document')}
          <input aria-label={reportText('r.find-source-document', 'Find source document')} dir="auto" value={search} onChange={event => setSearch(event.target.value)}
            className="input-field min-h-11 max-w-full border rounded px-3 bg-[var(--panel)] text-[var(--text)]" />
        </label>
        <label className="flex flex-col gap-1 text-sm">{reportText('r.source-type', 'Source type')}
          <select aria-label={reportText('r.source-type', 'Source type')} value={sourceType} onChange={event => setSourceType(event.target.value)}
            className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]">
            <option value="all">{reportText('r.all-sources', 'All sources')}</option><option value="order">{reportText('r.sales-orders-and-deliveries', 'Sales orders and deliveries')}</option><option value="invoice">{reportText('r.invoices-2', 'Invoices')}</option>
          </select>
        </label>
        <label className="flex min-w-0 max-w-full flex-col gap-1 text-sm">
          {reportText('r.source-document', 'Source document')}
          <select
            aria-label={reportText('r.source-document', 'Source document')}
            disabled={!filteredSources.length}
            value={selected?.key || ''}
            onChange={e => setSelectedKey(e.target.value)}
            className="input-field min-h-11 max-w-full border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
          >
            {!filteredSources.length && <option value="">{reportText('r.no-matching-sources', 'No matching sources')}</option>}
            {filteredSources.map(s => (
              <option key={s.key} value={s.key}>{s.label}</option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.delivery-note-language', 'Delivery note language')}
          <select
            aria-label={reportText('r.delivery-note-language', 'Delivery note language')}
            value={language}
            onChange={e => { if (isMenuLanguage(e.target.value)) setLanguage(e.target.value); }}
            className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
          >
            {MENU_LANGUAGES.map(code => <option key={code} value={code}>{localized({ en: reportText('r.english-ltr', 'English (LTR)'), he: reportText('r.hebrew-rtl', 'עברית / Hebrew (RTL)'), es: languageEndonym('es') }, code)}</option>)}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.delivery-note-number', 'Delivery note number')}
          <input
            aria-label={reportText('r.delivery-note-number', 'Delivery note number')}
            type="text"
            value={customNumber}
            placeholder={defaultNextNumber}
            onChange={e => setCustomNumber(e.target.value)}
            className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)] w-44"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.delivery-date', 'Delivery date')}
          <input
            aria-label={reportText('r.delivery-date', 'Delivery date')}
            type="date"
            value={effectiveDate}
            onChange={e => setCustomDate(e.target.value)}
            className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
          />
        </label>

        <label className="flex items-center gap-2 min-h-11 text-sm text-[var(--text)]">
          <input
            aria-label={reportText('r.show-prices-on-delivery-note', 'Show prices on delivery note')}
            type="checkbox"
            checked={showPrices}
            onChange={e => setShowPrices(e.target.checked)}
          />
          {reportText('r.show-prices-on-delivery-note', 'Show prices on delivery note')}
        </label>
      </div>

      {!doc && !loading && (
        <p className="text-sm text-[var(--muted)]">
          {sources.length ? reportText('r.no-matching-source-documents-clear-the-search-or', 'No matching source documents. Clear the search or choose All sources.') : reportText('r.no-sales-orders-or-invoices-with-item-lines-are', 'No sales orders or invoices with item lines are loaded in this workspace yet.')}
        </p>
      )}

      {doc && selected && (
        <article
          id="delivery-note-sheet"
          data-print-root={embedded ? undefined : ''}
          aria-label={reportText('r.printable-delivery-note', 'Printable delivery note')}
          dir={doc.direction}
          className="border border-[var(--line)] rounded p-5 space-y-4 bg-[var(--panel)]"
        >
          <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--line)] pb-3">
            <div>
              <h3 className="text-lg font-semibold">{doc.labels.title}</h3>
              <p className="text-sm text-[var(--muted)]">
                {doc.labels.number}: <span className="font-mono">{doc.number}</span>
                {' · '}
                {doc.labels.date}: {doc.date}
              </p>
              <p className="text-sm text-[var(--muted)]">
                {doc.labels.order}: <span className="font-mono">{doc.order}</span>
                {doc.customerReference ? ` · ${doc.labels.customerReference}: ${doc.customerReference}` : ''}
              </p>
            </div>
            <div>
              <div className="text-xs text-[var(--muted)]">{doc.labels.customer}</div>
              <div className="font-medium"><bdi>{doc.customer}</bdi></div>
            </div>
          </header>

          <ReportTableScroll allowDisplayedExport={false}>
            <RowTable
              caption={
                <>
                  {doc.labels.title} {doc.number}
                </>
              }
              captionClassName="sr-only"
              tableClassName="w-full text-sm border-collapse"
              headRowClassName="border-b"
              bodyClassName=""
              rowClassName="border-b"
              rows={doc.rows}
              rowKey={(row) => `${row.line}:${row.item}`}
              rowHeaderClassName="font-normal text-start"
              columns={[
                { header: '#', headClassName: 'py-2 px-2 text-start', className: 'py-2 px-2 tabular-nums', cell: (row) => row.line },
                { header: doc.labels.item, headClassName: 'py-2 px-2 text-start', rowHeader: true, className: 'py-2 px-2', cell: (row) => <bdi>{row.item}</bdi> },
                {
                  header: doc.labels.quantity,
                  headClassName: 'py-2 px-2 text-start', className: 'py-2 px-2 tabular-nums font-medium',
                  cell: (row) => (
                    <>
                      {row.quantity}
                      {row.unit ? ` ${row.unit}` : ''}
                    </>
                  ),
                },
                Boolean(doc.showPrices) && {
                  header: doc.labels.unitPrice,
                  headClassName: 'py-2 px-2 text-start', className: 'py-2 px-2 tabular-nums',
                  cell: (row) => (row.unitPriceCents !== undefined ? formatCurrency(row.unitPriceCents, selected.currency) : '—'),
                },
                Boolean(doc.showPrices) && {
                  header: doc.labels.amount,
                  headClassName: 'py-2 px-2 text-start', className: 'py-2 px-2 tabular-nums',
                  cell: (row) => (row.amountCents !== undefined ? formatCurrency(row.amountCents, selected.currency) : '—'),
                },
                Boolean(hasSerials) && {
                  header: doc.labels.serials,
                  headClassName: 'py-2 px-2 text-start', className: 'py-2 px-2',
                  cell: (row) => <bdi>{row.serials || '\u2014'}</bdi>,
                },
                Boolean(hasLots) && { header: doc.labels.lot, headClassName: 'py-2 px-2 text-start', className: 'py-2 px-2', cell: (row) => <bdi>{row.lot || '\u2014'}</bdi> },
              ]}
            />
          </ReportTableScroll>

          {doc.showPrices && doc.totalCents !== undefined ? (
            <div className="text-sm font-semibold">
              {doc.labels.total}: {formatCurrency(doc.totalCents, selected.currency)}
            </div>
          ) : (
            <p className="text-xs text-[var(--muted)]">{doc.labels.noPrices}</p>
          )}

          <footer className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-4 border-t border-[var(--line)] text-sm text-[var(--muted)]">
            <div>{doc.signatureLine.receivedBy}: ________________________</div>
            <div>{doc.signatureLine.receivedDate}: ________________________</div>
          </footer>
        </article>
      )}
    </section>
  );
}
