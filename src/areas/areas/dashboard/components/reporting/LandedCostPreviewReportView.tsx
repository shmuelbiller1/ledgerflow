import { usePartialReportInputs } from '../../hooks/usePartialReportInputs';
/**
 * A-63 / A-170: Landed cost preview on receipts, plus A-79 / A-171 barcode scanning on receipts.
 * Spreads freight, duty and handling across a purchase receipt's lines (or a custom/scanned
 * receipt draft) by line value or by quantity using BigInt largest-remainder allocation so the
 * allocated extra cents always sum to the exact extra cost.
 *
 * EG-6 (BF-04): below the preview, owners and accountants post it (LandedCostPostPanel: the server shows what will
 * post, then posts it). The preview itself sends nothing.
 */
import React, { useMemo, useRef, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import {
  landedCostPreview,
  landedCostProblem,
  type LandedCostLine,
  type SpreadBasis,
} from '../../areas/stock/domain/landedCostPreview';
import { findItemByBarcode, isScannerBurst, readScan } from '../../lib/barcodeScan';
import { csvMoneyIn, downloadCsv } from '../../lib/csvExport';
import { formatCurrency, formatDate, readAmountCents } from '../../lib/utils';
import type { Bill, ChartAccount, InventoryItem, Vendor } from '../../types';
import ReportSchedule from './ReportSchedule';
import LandedCostPostPanel from './LandedCostPostPanel';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useReportText, fill } from './useReportText';
import { reportingWords } from '../../locales/areas/reporting';
import { useArea } from '../../locales/useArea';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';

/** Code names, form numbers, paths and identifiers shown as-is: they are not words to translate (EU-G1). */
const CODE_NAMES = { c0: 'SKU' } as const;

interface ReceiptOption {
  key: string;
  label: string;
  currency: string;
  date: string;
  refNumber: string;
  vendorName: string;
  lines: Array<LandedCostLine & { sku?: string }>;
}

const toCents = (text: string, currency?: string): number => {
  // MU-01: the typed amount is read in the currency's own minor units, not a fixed ×100.
  return readAmountCents(text, { currency }) ?? -1;
};

export default function LandedCostPreviewReportView() {
  const t = useArea(reportingWords);
  const reportText = useReportText();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const homeCurrency = (workspace?.currency || openBooksCurrency()).toUpperCase();
  const { loading } = useLedgerCollections('bills', 'inventory', 'vendors');

  const bills = useLedgerStore(s => s.bills) as Bill[];
  const inventory = useLedgerStore(s => s.inventory) as InventoryItem[];
  const vendors = useLedgerStore(s => s.vendors) as Vendor[];
  const accounts = useLedgerStore(s => s.accounts) as ChartAccount[];
  const role = useCurrentRole();
  const canPost = role === 'owner' || role === 'accountant';

  const wsItems = useMemo(
    () => (inventory || []).filter(i => !workspaceId || !i.workspaceId || i.workspaceId === workspaceId),
    [inventory, workspaceId],
  );
  const itemsById = useMemo(() => new Map(wsItems.map(i => [i.id, i])), [wsItems]);
  const vendorsById = useMemo(
    () => new Map((vendors || []).filter(v => !workspaceId || !v.workspaceId || v.workspaceId === workspaceId).map(v => [v.id, v])),
    [vendors, workspaceId],
  );

  const receipts = useMemo<ReceiptOption[]>(() => {
    const out: ReceiptOption[] = [];
    for (const bill of bills || []) {
      if (workspaceId && bill.workspaceId && bill.workspaceId !== workspaceId) continue;
      if (bill.status === 'void' || bill.status === 'cancelled' || bill.status === 'rejected') continue;
      const vendorName = bill.vendorName || vendorsById.get(bill.vendorId)?.name || bill.vendorId || t('contactBalanceSummaryView.vendor');
      const billCurrency = (bill.currency || homeCurrency).toUpperCase();
      const lines: Array<LandedCostLine & { sku?: string }> = [];
      for (const [idx, split] of (bill.splits || []).entries()) {
        if (!split.itemId || split.landedCost) continue;
        const item = itemsById.get(split.itemId);
        const quantity = Number(split.quantity) || 0;
        if (quantity <= 0) continue;
        const unitCostCents = Math.round((Number(split.amountCents) || 0) / quantity);
        lines.push({
          id: `${bill.id}:${idx}:${split.itemId}`,
          description: item?.name || split.description || split.itemId,
          quantity,
          unitCostCents,
          ...(item?.sku ? { sku: item.sku } : {}),
        });
      }
      if (lines.length > 0) {
        const refNumber = bill.number || bill.id;
        const date = bill.date || bill.issueDate || bill.dueDate || '';
        out.push({
          key: bill.id,
          label: fill(reportText('r.0-receipt-1-2', '{0} · Receipt {1} · {2}'), { 0: refNumber, 1: formatDate(date), 2: vendorName }),
          currency: billCurrency,
          date,
          refNumber,
          vendorName,
          lines,
        });
      }
    }
    return out;
  }, [bills, workspaceId, vendorsById, itemsById, homeCurrency, reportText, t]);

  const [selectedKey, setSelectedKey] = useState<string>('');
  const [basis, setBasis] = useState<SpreadBasis>('value');
  const [extraInput, setExtraInput] = useState<string>('0');
  const [scannedLines, setScannedLines] = useState<Array<LandedCostLine & { sku?: string }>>([]);
  const [scanInput, setScanInput] = useState<string>('');
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const keystrokeTimes = useRef<number[]>([]);

  const selectedReceipt = receipts.find(r => r.key === selectedKey) || (selectedKey === '__custom__' ? undefined : receipts[0]);
  const activeCurrency = selectedReceipt?.currency || homeCurrency;

  const activeLines = useMemo(() => {
    const base = selectedReceipt ? selectedReceipt.lines.map(l => ({ ...l })) : [];
    for (const sl of scannedLines) {
      const existing = base.find(b => b.id === sl.id && b.unitCostCents === sl.unitCostCents);
      if (existing) existing.quantity += sl.quantity;
      else base.push({ ...sl });
    }
    return base;
  }, [selectedReceipt, scannedLines]);

  const parsedExtraCents = useMemo(() => toCents(extraInput, activeCurrency), [extraInput, activeCurrency]);

  const problem = useMemo(() => {
    if (parsedExtraCents < 0) return t('landedCostPreviewReportView.freightDutyHandlingCannotBe');
    if (activeLines.length === 0) return t('landedCostPreviewReportView.selectPurchaseReceiptScanItem');
    return landedCostProblem(activeLines, parsedExtraCents, basis);
  }, [activeLines, parsedExtraCents, basis, t]);

  const result = useMemo(
    () => (problem ? null : landedCostPreview(activeLines, parsedExtraCents, basis)),
    [activeLines, parsedExtraCents, basis, problem],
  );
  const preview = result && result.ok ? result.preview : null;

  const handleScan = () => {
    const scan = readScan(scanInput);
    const burst = isScannerBurst(keystrokeTimes.current);
    keystrokeTimes.current = [];
    if (!scan.ok) {
      setScanNotice(scan.reason);
      return;
    }
    const match = findItemByBarcode(wsItems, scan.code);
    if (match.status === 'none') {
      setScanNotice(t('landedCostPreviewReportView.noItemWorkspaceHasBarcode', { code: scan.code }));
      return;
    }
    if (match.status === 'ambiguous') {
      setScanNotice(t('landedCostPreviewReportView.moreThanOneItemUses', { code: scan.code, items: match.items.map(i => i.name).join(', ') }));
      return;
    }
    const item = match.item;
    setScannedLines(prev => {
      const existing = prev.find(p => p.id === item.id);
      if (existing) {
        return prev.map(p => (p.id === item.id ? { ...p, quantity: p.quantity + 1 } : p));
      }
      return [
        ...prev,
        {
          id: item.id,
          description: item.name,
          quantity: 1,
          unitCostCents: item.unitCostCents || 0,
          ...(item.sku ? { sku: item.sku } : {}),
        },
      ];
    });
    setScanInput('');
    setScanNotice(burst ? t('landedCostPreviewReportView.added1ViaScannerReceipt', { name: item.name, code: scan.code }) : t('landedCostPreviewReportView.added1ReceiptPreview', { name: item.name, code: scan.code }));
  };

  const partial = usePartialReportInputs(['bills', 'inventory', 'vendors']);

  const exportCsv = () => {
    if (!preview) return;
    const money = csvMoneyIn(activeCurrency);
    downloadCsv(
      `landed-cost-preview-${selectedReceipt?.refNumber || 'draft'}.csv`,
      ['Item', 'SKU', 'Quantity', 'Unit Cost Before', 'Goods Value', 'Allocated Freight & Duty', 'Landed Total', 'Landed Unit Cost', 'Currency'],
      preview.lines.map((line) => {
        const meta = activeLines.find(a => a.id === line.id);
        return [
          line.description,
          meta?.sku || '',
          line.quantity,
          money(line.unitCostCents),
          money(line.goodsCents),
          money(line.allocatedCents),
          money(line.landedCents),
          money(line.landedUnitCents),
          activeCurrency,
        ];
      }),
    );
  };

  return (
    <section aria-label={reportText('r.landed-cost-preview', 'Landed cost preview')} className="p-4 space-y-4 min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2>{reportText('r.landed-cost-preview-on-receipts', 'Landed cost preview on receipts')}</h2>
          <p className="text-sm text-[var(--muted)]">
            {reportText('r.spread-freight-duty-and-handling-across-receipt', 'Spread freight, duty and handling across receipt lines by value or by quantity. The preview posts nothing; owners and accountants can post it below (Inventory, or cost of goods sold for units already sold).')}
          </p>
        </div>
        <button
          type="button"
          onClick={exportCsv}
          disabled={!preview || preview.lines.length === 0}
          className="px-3 py-1.5 rounded border text-sm disabled:opacity-50"
        >
          {reportText('r.download-csv', 'Download CSV')}
        </button>
      </div>

      {loading && <p role="status" className="text-sm text-[var(--muted)]">{reportText('r.loading-receipts-and-items', 'Loading receipts and items…')}</p>}
      {partial && (
        <p role="alert" className="text-sm text-[var(--warn)]">
          {reportText('r.bills-items-or-vendors-are-only-partly-loaded-re', 'Bills, items or vendors are only partly loaded; receipts outside the loaded list are not shown.')}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3" data-print-hide>
        <label className="flex flex-col gap-1 text-sm max-w-full min-w-0">
          {reportText('r.receipt-source', 'Receipt source')}
          <select
            aria-label={reportText('r.receipt-source', 'Receipt source')}
            value={selectedReceipt?.key || (selectedKey === '__custom__' ? '__custom__' : '')}
            onChange={e => {
              setSelectedKey(e.target.value);
              setScannedLines([]);
            }}
            className="input-field max-w-full min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
          >
            {receipts.map(r => (
              <option key={r.key} value={r.key}>{r.label} ({r.currency})</option>
            ))}
            <option value="__custom__">{reportText('r.draft-receipt-scan-or-add-items', 'Draft receipt (scan or add items)')}</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.spread-basis', 'Spread basis')}
          <select
            aria-label={reportText('r.spread-basis', 'Spread basis')}
            value={basis}
            onChange={e => setBasis(e.target.value as SpreadBasis)}
            className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]"
          >
            <option value="value">{reportText('r.by-line-value', 'By line value')}</option>
            <option value="quantity">{reportText('r.by-quantity', 'By quantity')}</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-sm">
          {reportText('r.freight-duty-and-handling', 'Freight, duty and handling (')}{activeCurrency})
          <input
            aria-label={reportText('r.freight-duty-and-handling-2', 'Freight, duty and handling')}
            type="text"
            inputMode="decimal"
            value={extraInput}
            onChange={e => setExtraInput(e.target.value)}
            className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)] w-44"
          />
        </label>

        <div className="flex items-end gap-2">
          <label className="flex flex-col gap-1 text-sm">
            {reportText('r.scan-barcode-for-receipt', 'Scan barcode for receipt')}
            <input
              aria-label={reportText('r.scan-barcode-for-receipt', 'Scan barcode for receipt')}
              type="text"
              placeholder={reportText('r.scan-or-type-sku', 'Scan or type SKU')}
              value={scanInput}
              onChange={e => {
                keystrokeTimes.current.push(Date.now());
                setScanInput(e.target.value);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  handleScan();
                }
              }}
              className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)] w-48"
            />
          </label>
          <button
            type="button"
            onClick={handleScan}
            className="min-h-11 px-3 rounded border text-sm"
          >
            {reportText('r.add-scanned-item', 'Add scanned item')}
          </button>
        </div>
      </div>

      {scanNotice && (
        <p role="status" className="text-sm text-[var(--muted)]">{scanNotice}</p>
      )}

      {problem && (
        <p role="alert" className="text-sm text-[var(--warn)]">{problem}</p>
      )}

      {preview && preview.lines.length > 0 && (
        <>
          <div className="text-sm text-[var(--muted)]">
            {reportText('r.goods-value', 'Goods value:')} <strong>{formatCurrency(preview.goodsCents, activeCurrency)}</strong>
            {' · '}{reportText('r.freight-duty-handling', 'Freight, duty & handling:')} <strong>{formatCurrency(preview.extraCostCents, activeCurrency)}</strong>
            {' · '}{reportText('r.landed-total', 'Landed total:')} <strong>{formatCurrency(preview.landedCents, activeCurrency)}</strong>
          </div>
          <ReportSchedule
            columnControls
            allowDisplayedExport={!partial && !loading}
            caption={reportText('r.landed-cost-allocation-preview', 'Landed cost allocation preview')}
            captionClassName="sr-only"
            headRowClassName="border-b text-start"
            rowClassName="border-b"
            bodyClassName=""
            rows={preview.lines} rowKey={line => JSON.stringify([line.id, line.unitCostCents])}
            columns={[
              { header: reportText('r.item', 'Item'), cell: line => <bdi>{line.description}</bdi> },
              { header: CODE_NAMES.c0, className: 'font-mono text-xs', cell: line => { const meta = activeLines.find(a => a.id === line.id); return meta?.sku || '—'; } },
              { header: reportText('r.quantity', 'Quantity'), align: 'right', className: 'tabular-nums', cell: line => line.quantity },
              { header: reportText('r.unit-cost-before', 'Unit cost before'), align: 'right', className: 'tabular-nums', cell: line => formatCurrency(line.unitCostCents, activeCurrency) },
              { header: reportText('r.goods-value-2', 'Goods value'), align: 'right', className: 'tabular-nums', cell: line => formatCurrency(line.goodsCents, activeCurrency) },
              { header: reportText('r.allocated-freight-duty', 'Allocated freight/duty'), align: 'right', className: 'tabular-nums', cell: line => formatCurrency(line.allocatedCents, activeCurrency) },
              { header: reportText('r.landed-line-total', 'Landed line total'), align: 'right', className: 'tabular-nums', cell: line => formatCurrency(line.landedCents, activeCurrency) },
              { header: reportText('r.landed-unit-cost', 'Landed unit cost'), align: 'right', className: 'tabular-nums font-medium', cell: line => formatCurrency(line.landedUnitCents, activeCurrency) },
            ]} />
        </>
      )}

      {canPost && workspaceId && (
        <LandedCostPostPanel
          key={workspaceId}
          workspaceId={workspaceId}
          currency={homeCurrency}
          bills={(bills || []).filter(b => !workspaceId || !b.workspaceId || b.workspaceId === workspaceId)}
          accounts={(accounts || []).filter(a => !a.workspaceId || a.workspaceId === workspaceId)}
          receipts={receipts.map(r => ({ key: r.key, label: r.label }))}
          defaultReceiptId={selectedReceipt?.key}
        />
      )}
    </section>
  );
}
