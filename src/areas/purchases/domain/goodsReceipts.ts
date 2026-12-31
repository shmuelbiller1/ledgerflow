/**
 * Goods that arrived against a purchase order, before (or after) the supplier's bill: what the order says once a delivery
 * is recorded, and once one recorded by mistake is taken back. Nothing here touches stock or the books: units and cost
 * come in with the bill, as on every order.
 */
import type { GoodsReceipt, GoodsReceiptItem, PurchaseOrder } from '../../../types';

export type DeliveredLine = Pick<GoodsReceiptItem, 'poItemId' | 'serialNumbers' | 'lotNumber' | 'lotExpiryDate'> & { quantity: number };
export interface Delivery {
  receivedDate: string;
  condition: GoodsReceiptItem['condition'];
  lines: DeliveredLine[];
  notes?: string;
}
type OrderAfter = Pick<PurchaseOrder, 'items' | 'status'> & { receipts: GoodsReceipt[] };

/** Quantities are typed with a few decimals; 0.1 + 0.2 must not leave an order a hair short of complete. */
const units = (n: number) => Math.round(n * 1e6) / 1e6;
const arrived = (item: { receivedQuantity?: number }) => Number(item.receivedQuantity) || 0;

/** An approved order follows what has arrived; one that is billed, cancelled, closed or not approved (yet) stays as it is. */
function statusAfter(order: PurchaseOrder, items: PurchaseOrder['items']): PurchaseOrder['status'] {
  if (!['approved', 'partially_received', 'received'].includes(order.status)) return order.status;
  if (!items.some(item => arrived(item) > 0)) return 'approved';
  return items.every(item => arrived(item) >= item.quantity) ? 'received' : 'partially_received';
}

/** Above every number the order carries, so two of its deliveries never share one. */
function receiptNumber(order: PurchaseOrder): string {
  const used = (order.receipts ?? []).map(receipt => Number(/-(\d+)$/.exec(String(receipt.receiptNumber))?.[1]) || 0);
  return `GR-${order.poNumber}-${Math.max(0, ...used) + 1}`;
}

/** Why this delivery cannot be recorded on this order, or null. */
export function deliveryProblem(order: PurchaseOrder, lines: DeliveredLine[]): 'waiting' | 'closed' | 'unknown-line' | 'line-twice' | 'nothing' | null {
  if (order.status === 'draft' || order.status === 'pending_approval') return 'waiting';
  if (order.status === 'cancelled' || order.status === 'closed') return 'closed';
  const known = new Set(order.items.map(item => item.id));
  if (lines.some(line => !known.has(line.poItemId))) return 'unknown-line';
  if (new Set(lines.map(line => line.poItemId)).size !== lines.length) return 'line-twice';
  return lines.some(line => line.quantity > 0) ? null : 'nothing';
}

/** What a person reads before they agree to a delivery, or to taking one back. */
export function deliveryWords(receipt: Pick<GoodsReceipt, 'items' | 'receivedDate'>): string[] {
  const words = { good: '', damaged: ' (damaged)', rejected: ' (sent back: not counted as received)' };
  return [
    ...receipt.items.map(item => `${item.quantityReceived} × ${item.description}${words[item.condition]}${item.lotNumber ? `, lot ${item.lotNumber}` : ''}${item.serialNumbers?.length ? `, serials ${item.serialNumbers.join(', ')}` : ''}`),
    `Dated ${receipt.receivedDate}. Nothing is posted: stock and cost come in with the bill`,
  ];
}

/** The order with the delivery on it. Goods sent back at the door are written down and not counted as received. */
export function withDelivery(order: PurchaseOrder, delivery: Delivery, made: { id: string; by: string; at: string }): { after: OrderAfter; receipt: GoodsReceipt } {
  const came = new Map(delivery.lines.filter(line => line.quantity > 0).map(line => [line.poItemId, line]));
  const items = order.items.map(item => {
    const line = came.get(item.id);
    return line && delivery.condition !== 'rejected' ? { ...item, receivedQuantity: units(arrived(item) + line.quantity) } : item;
  });
  const receipt: GoodsReceipt = {
    id: made.id, uid: made.by, workspaceId: order.workspaceId, receiptNumber: receiptNumber(order),
    poId: order.id, poNumber: order.poNumber, vendorId: order.vendorId, vendorName: order.vendorName ?? '',
    receivedDate: delivery.receivedDate,
    items: order.items.flatMap(item => {
      const line = came.get(item.id);
      return line ? [{
        poItemId: item.id, description: item.description, quantityReceived: line.quantity, unitPriceCents: item.unitPriceCents, condition: delivery.condition,
        ...(line.serialNumbers?.length ? { serialNumbers: line.serialNumbers } : {}),
        ...(line.lotNumber ? { lotNumber: line.lotNumber } : {}),
        ...(line.lotExpiryDate ? { lotExpiryDate: line.lotExpiryDate } : {}),
      }] : [];
    }),
    ...(delivery.notes ? { notes: delivery.notes } : {}),
    status: delivery.condition === 'good' ? 'verified' : 'discrepancy',
    createdAt: made.at,
  };
  return { receipt, after: { items, receipts: [...(order.receipts ?? []), receipt], status: statusAfter(order, items) } };
}

/** The order without a delivery recorded by mistake; null when it holds no such delivery. */
export function withoutDelivery(order: PurchaseOrder, receiptId: string): { after: OrderAfter; receipt: GoodsReceipt } | null {
  const receipt = (order.receipts ?? []).find(each => each.id === receiptId);
  if (!receipt) return null;
  const back = new Map<string, number>();
  for (const line of receipt.items) if (line.condition !== 'rejected') back.set(line.poItemId, (back.get(line.poItemId) ?? 0) + line.quantityReceived);
  const items = order.items.map(item => (back.has(item.id) ? { ...item, receivedQuantity: Math.max(0, units(arrived(item) - back.get(item.id)!)) } : item));
  return { receipt, after: { items, receipts: (order.receipts ?? []).filter(each => each.id !== receiptId), status: statusAfter(order, items) } };
}
