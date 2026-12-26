import { formatCurrency } from './moneyFormat';
import { PurchaseOrder, GoodsReceipt, Bill, ThreeWayMatchResult } from '../types';
import { appHelpWords } from '../locales/areas/app-help';

export interface ThreeWayMatchSummary {
  results: ThreeWayMatchResult[];
  matchedCount: number;
  varianceCount: number;
  unreceivedCount: number;
  missingBillCount: number;
  totalVarianceCents: number;
}

/**
 * 3-Way Matching Engine:
 * Validates Purchase Order (PO) ↔ Goods Receipt (GR) ↔ Supplier Bill/Invoice (Bill)
 * Prevents overbilling, price creeping, and paying for unreceived merchandise.
 */
export function performThreeWayMatch(
  pos: PurchaseOrder[],
  receipts: GoodsReceipt[],
  bills: Bill[],
  toleranceCents = 0
): ThreeWayMatchSummary {
  const results: ThreeWayMatchResult[] = [];
  let matchedCount = 0;
  let varianceCount = 0;
  let unreceivedCount = 0;
  let missingBillCount = 0;
  let totalVarianceCents = 0;

  for (const po of pos) {
    if (po.status === 'cancelled') continue;

    // 1. Find matching goods receipt for this PO
    const matchingReceipts = receipts.filter(r => r.poId === po.id || r.poNumber === po.poNumber);
    const primaryReceipt = matchingReceipts[0];

    // Calculate received amounts and quantities
    let totalReceivedCents = 0;
    const receivedQtyMap: Record<string, number> = {};

    matchingReceipts.forEach(r => {
      r.items.forEach(item => {
        if (item.condition === 'good') {
          totalReceivedCents += Math.round(item.quantityReceived * item.unitPriceCents);
          // by the order's line: two lines may carry the same words
          const line = item.poItemId || item.description;
          receivedQtyMap[line] = (receivedQtyMap[line] || 0) + item.quantityReceived;
        }
      });
    });

    // 2. Find matching bill for this PO or Vendor
    const matchingBill = bills.find(b => 
      (b.metadata?.poId === po.id) ||
      (b.metadata?.poNumber === po.poNumber) ||
      (b.number && po.poNumber && b.number.includes(po.poNumber)) ||
      (b.vendorId === po.vendorId && Math.abs(b.amountCents - po.totalAmountCents) <= toleranceCents)
    );

    const discrepancies: string[] = [];
    let status: ThreeWayMatchResult['status'] = 'matched';

    const poAmount = po.totalAmountCents || 0;
    const billAmount = matchingBill ? matchingBill.amountCents : 0;

    // A. Check Goods Receipt
    if (matchingReceipts.length === 0) {
      status = 'unreceived';
      discrepancies.push(appHelpWords.t('threeWayMatchEngine.noGoodsReceiptRecordedPurchase'));
      unreceivedCount++;
    } else {
      // Check quantity received vs ordered
      po.items.forEach(poItem => {
        const received = receivedQtyMap[poItem.id] || receivedQtyMap[poItem.description] || 0;
        if (received < poItem.quantity) {
          discrepancies.push(appHelpWords.t('threeWayMatchEngine.quantityDeficitOrderedReceived', { description: poItem.description, quantity: poItem.quantity, received }));
          if (status === 'matched') status = 'quantity_variance';
        } else if (received > poItem.quantity) {
          discrepancies.push(appHelpWords.t('threeWayMatchEngine.overDeliveryOrderedReceived', { description: poItem.description, quantity: poItem.quantity, received }));
          if (status === 'matched') status = 'quantity_variance';
        }
      });
    }

    // B. Check Supplier Bill
    if (!matchingBill) {
      if (status !== 'unreceived') {
        status = 'missing_bill';
        discrepancies.push(appHelpWords.t('threeWayMatchEngine.awaitingSupplierInvoiceBill'));
        missingBillCount++;
      }
    } else {
      // Check price variance
      const priceDiff = billAmount - poAmount;
      if (Math.abs(priceDiff) > toleranceCents) {
        status = 'price_variance';
        const money = (cents: number) => formatCurrency(cents, matchingBill.currency || po.currency);
        discrepancies.push(appHelpWords.t('threeWayMatchEngine.priceVariancePoWasBill', { amount: money(poAmount), amount2: money(billAmount), amount3: money(priceDiff) }));
        varianceCount++;
        totalVarianceCents += Math.abs(priceDiff);
      }
    }

    if (discrepancies.length === 0) {
      status = 'matched';
      matchedCount++;
    }

    results.push({
      poId: po.id,
      poNumber: po.poNumber,
      billId: matchingBill?.id,
      receiptId: primaryReceipt?.id,
      status,
      poAmountCents: poAmount,
      receiptAmountCents: totalReceivedCents,
      billAmountCents: billAmount,
      discrepancies
    });
  }

  return {
    results,
    matchedCount,
    varianceCount,
    unreceivedCount,
    missingBillCount,
    totalVarianceCents
  };
}
