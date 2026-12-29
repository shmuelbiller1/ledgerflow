/**
 * Sales by product: issued invoice lines and their credit notes, grouped by product (an inventory item, or the
 * line's description when no item is named), in the books' currency. Beside "sales by customer" for connected apps.
 */
import { z } from '../../../lib/validation';
import type { CreditNote, Invoice } from '../../../types';
import { defineReport, dayParam, inOptionalDateRange, loadWorkspaceCollection, reportCol } from '../../../server/services/registeredReportCore';
import { registeredReportsRows } from '../../../locales/both/registered-reports';
import { INVOICE_IS_ISSUED, toBaseCents } from '../../../server/reports/partyReports';
import { calculateDocumentNet, CREDIT_NOTE_IS_ISSUED, invoiceLineNets } from '../../../server/reports/itemReports';
import { effectiveDocDate } from './reportLabels';
import { isOpeningBalanceDocument } from '../../../lib/partyOpeningBalance';
import { plainWords } from '../../../lib/setupPlan';
import { splitMinorUnits } from '../../tax/public';

interface ProductRow {
  key: string;
  name: string;
  sku: string;
  quantity: number;
  invoiceIds: Set<string>;
  gross: number;
  credits: number;
}

const keyOf = (itemId: string | undefined, description: string | undefined): string =>
  (itemId ? `item:${itemId}` : `line:${plainWords(description || '') || 'no product'}`);

type Words = { en: string; he: string; es: string };
const wordsOf = (row: string): Words => {
  const { en, he, es } = (registeredReportsRows as Record<string, Words>)[`salesByProduct.${row}`];
  return { en, he, es };
};

const title = wordsOf('title');
const productCol = wordsOf('product');
const skuCol = wordsOf('sku');
const quantityCol = wordsOf('quantity');
const invoiceCountCol = wordsOf('invoiceCount');
const grossSalesCol = wordsOf('grossSalesCents');
const creditNotesCol = wordsOf('creditNotesCents');
const netSalesCol = wordsOf('netSalesCents');
const shareCol = wordsOf('shareBps');

export const salesByProductReport = defineReport({
  id: 'sales-by-product',
  title: title.en,
  titleHe: title.he,
  titleEs: title.es,
  category: 'receivables',
  description: 'Issued invoice line sales, quantities and credit notes in workspace base currency, grouped by product (inventory item or line description), with share of net sales.',
  paramsSchema: z.object({ startDate: dayParam.optional(), endDate: dayParam.optional() }).strict()
    .refine(p => !p.startDate || !p.endDate || p.startDate <= p.endDate, { message: 'startDate must be on or before endDate', path: ['endDate'] }),
  contract: {
    dates: 'period', basis: ['accrual'], currency: 'workspace-base', figures: 'documents', openingBalances: 'not-applicable', labels: false,
    notes: 'Issued invoices and credit notes dated in the period, converted per document. A line with no inventory item is grouped by its description; credits are spread over returned goods, or over the invoice lines when the credit names none.',
  },
  columns: [
    reportCol('product', productCol.en, productCol.he, 'text', 'left', productCol.es),
    reportCol('sku', skuCol.en, skuCol.he, 'text', 'left', skuCol.es),
    reportCol('quantity', quantityCol.en, quantityCol.he, 'text', 'right', quantityCol.es),
    reportCol('invoiceCount', invoiceCountCol.en, invoiceCountCol.he, 'integer', 'right', invoiceCountCol.es),
    reportCol('grossSalesCents', grossSalesCol.en, grossSalesCol.he, 'money_cents', 'right', grossSalesCol.es),
    reportCol('creditNotesCents', creditNotesCol.en, creditNotesCol.he, 'money_cents', 'right', creditNotesCol.es),
    reportCol('netSalesCents', netSalesCol.en, netSalesCol.he, 'money_cents', 'right', netSalesCol.es),
    reportCol('shareBps', shareCol.en, shareCol.he, 'percent_bps', 'right', shareCol.es),
  ],
  emptyMessage: 'No issued customer invoices or credit notes in the selected period.',
  async compute(ctx, { startDate, endDate }) {
    const { workspaceId, baseCurrency } = ctx.scope;
    const [invoices, creditNotes, items] = await Promise.all([
      loadWorkspaceCollection<Invoice>(ctx.db, 'invoices', workspaceId),
      loadWorkspaceCollection<CreditNote>(ctx.db, 'creditNotes', workspaceId),
      loadWorkspaceCollection<{ id: string; name?: string; sku?: string }>(ctx.db, 'inventory', workspaceId),
    ]);
    const itemsById = new Map(items.map(item => [item.id, item]));
    const rows = new Map<string, ProductRow>();
    const ensure = (key: string, name: string, sku: string): ProductRow => {
      let row = rows.get(key);
      if (!row) {
        row = { key, name: name || 'No product', sku, quantity: 0, invoiceIds: new Set<string>(), gross: 0, credits: 0 };
        rows.set(key, row);
      }
      return row;
    };
    const productOf = (itemId: string | undefined, fallbackDescription?: string): { key: string; name: string; sku: string } => {
      const item = itemId ? itemsById.get(itemId) : undefined;
      return {
        key: keyOf(itemId, fallbackDescription),
        name: item?.name || fallbackDescription || (itemId ? 'Deleted item' : 'No product'),
        sku: item?.sku || '',
      };
    };

    const invoiceById = new Map(invoices.map(invoice => [invoice.id, invoice]));
    for (const invoice of invoices) {
      if (!INVOICE_IS_ISSUED.has(invoice.status) || !inOptionalDateRange(effectiveDocDate(invoice), startDate, endDate)) continue;
      if (isOpeningBalanceDocument(invoice)) continue;
      const nets = invoiceLineNets(invoice, baseCurrency);
      const lines = invoice.items || [];
      for (const [index, line] of lines.entries()) {
        const product = productOf(line.itemId, line.description);
        const row = ensure(product.key, product.name, product.sku);
        row.quantity += Number.isFinite(line.quantity) ? line.quantity : 0;
        row.gross += nets[index] || 0;
        row.invoiceIds.add(invoice.id);
      }
    }

    for (const credit of creditNotes) {
      if (!CREDIT_NOTE_IS_ISSUED.has(credit.status)) continue;
      if (!inOptionalDateRange(effectiveDocDate(credit), startDate, endDate)) continue;
      if (isOpeningBalanceDocument(credit)) continue;
      const netDoc = calculateDocumentNet({
        amountCents: credit.amountCents,
        taxAmountCents: credit.taxAmountCents,
        taxInclusive: credit.taxInclusive,
        taxVersion: credit.taxVersion,
      });
      const netBase = toBaseCents(netDoc, credit.exchangeRate, credit.currency, baseCurrency);
      const invoice = credit.invoiceId ? invoiceById.get(credit.invoiceId) : undefined;
      const invoiceLines = invoice?.items || [];
      const lineById = new Map(invoiceLines.map(line => [line.id, line]));
      const returned = credit.returnedGoods || [];
      if (returned.length > 0) {
        const weights = returned.map(goods => {
          const matched = lineById.get(goods.invoiceLineId);
          const quantity = Number(goods.quantity) || 0;
          const rate = Number((matched as { rateCents?: number } | undefined)?.rateCents) || 0;
          return rate > 0 && quantity > 0 ? rate * quantity : (quantity > 0 ? quantity : 0);
        });
        const shares = weights.some(weight => weight > 0) ? splitMinorUnits(netBase, weights) : [];
        returned.forEach((goods, index) => {
          const matched = lineById.get(goods.invoiceLineId);
          const product = productOf(goods.itemId || matched?.itemId, matched?.description);
          const row = ensure(product.key, product.name, product.sku);
          row.quantity -= Number.isFinite(goods.quantity) ? goods.quantity : 0;
          if (shares.length > 0) row.credits += shares[index] || 0;
        });
        if (shares.length === 0 && netBase !== 0) ensure('line:unallocated credits', 'Unallocated credits', '').credits += netBase;
        continue;
      }
      if (invoiceLines.length > 0 && invoice) {
        const weights = invoiceLines.map(line => Number(line.amountCents) || 0);
        if (weights.some(weight => weight > 0)) {
          const shares = splitMinorUnits(netBase, weights);
          invoiceLines.forEach((line, index) => {
            const product = productOf(line.itemId, line.description);
            const row = ensure(product.key, product.name, product.sku);
            row.credits += shares[index] || 0;
          });
        } else if (netBase !== 0) {
          ensure('line:unallocated credits', 'Unallocated credits', '').credits += netBase;
        }
        continue;
      }
      const row = ensure('line:unallocated credits', 'Unallocated credits', '');
      row.credits += netBase;
    }

    const list = [...rows.values()]
      .map(row => ({ ...row, net: row.gross - row.credits }))
      .filter(row => row.invoiceIds.size > 0 || row.credits !== 0 || row.quantity !== 0)
      .sort((a, b) => b.net - a.net || a.name.localeCompare(b.name));
    const allInvoiceIds = new Set<string>();
    for (const row of list) for (const id of row.invoiceIds) allInvoiceIds.add(id);
    const totalQuantity = list.reduce((sum, row) => sum + row.quantity, 0);
    const totalGrossCents = list.reduce((sum, row) => sum + row.gross, 0);
    const totalCreditsCents = list.reduce((sum, row) => sum + row.credits, 0);
    const totalNetCents = totalGrossCents - totalCreditsCents;
    const denom = list.reduce((sum, row) => sum + Math.max(0, row.net), 0);

    return {
      rows: list.map(row => ({
        id: `product:${row.key}`,
        cells: {
          product: row.name,
          sku: row.sku,
          quantity: row.quantity,
          invoiceCount: row.invoiceIds.size,
          grossSalesCents: row.gross,
          creditNotesCents: row.credits,
          netSalesCents: row.net,
          shareBps: denom > 0 ? (row.net > 0 ? Math.round((row.net / denom) * 10000) : 0) : null,
        },
      })),
      totals: {
        product: 'Total',
        sku: '',
        quantity: totalQuantity,
        invoiceCount: allInvoiceIds.size,
        grossSalesCents: totalGrossCents,
        creditNotesCents: totalCreditsCents,
        netSalesCents: totalNetCents,
        shareBps: denom > 0 ? 10000 : null,
      },
      metadata: {
        productCount: list.length,
        totalInvoices: allInvoiceIds.size,
        totalQuantity,
        totalGrossCents,
        totalCreditsCents,
        totalNetCents,
      },
      scope: { period: { ...(startDate ? { startDate } : {}), ...(endDate ? { endDate } : {}) } },
    };
  },
});
