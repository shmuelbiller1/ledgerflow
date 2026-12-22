import type { Estimate, Invoice } from '../types';
import { convertEstimateToInvoice } from './estimateConverter';

export type OrderPart =
  | { mode: 'rest' }
  | { mode: 'percent'; percent: number }
  | { mode: 'amount'; cents: number }
  /** how many of each order line to invoice now, by line (BF-08) */
  | { mode: 'quantities'; quantities: number[] };

export function orderPartSelectionKey(part: OrderPart): string {
  if (part.mode === 'quantities') return `quantities:${part.quantities.map(Number).join(',')}`;
  if (part.mode === 'percent') return `percent:${part.percent}`;
  if (part.mode === 'amount') return `amount:${part.cents}`;
  return 'rest';
}

export interface OrderLineProgress {
  position: number;
  description: string;
  itemId?: string;
  dropShip?: boolean;
  quantity: number;
  unitPriceCents: number;
  amountCents: number;
  invoicedQuantity: number;
  invoicedCents: number;
  leftQuantity: number;
  leftCents: number;
}

export const ITEM_ORDER_BY_QUANTITY =
  'This order has stock items: invoice it by quantity, so stock and cost move with what is invoiced. To take money before delivery, use Deposit.';

export type OrderStage = 'quote' | 'declined' | 'expired' | 'order' | 'partly invoiced' | 'invoiced';

export interface OrderProgress {
  totalCents: number;
  invoicedCents: number;
  leftCents: number;
  invoices: Invoice[];
}

const NOT_COUNTED = new Set(['void', 'cancelled']);

export const isOrder = (est: Pick<Estimate, 'orderedAt'>) => Boolean(est.orderedAt);

export function orderProgress(est: Estimate, invoices: Invoice[]): OrderProgress {
  const made = invoices
    .filter(inv => inv.metadata?.convertedFromEstimateId === est.id && !NOT_COUNTED.has(String(inv.status)))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const totalCents = Math.round(Number(est.amountCents) || 0);
  const invoicedCents = made.reduce((sum, inv) => sum + Math.round(Number(inv.amountCents) || 0), 0);
  return { totalCents, invoicedCents, leftCents: Math.max(0, totalCents - invoicedCents), invoices: made };
}

export function orderStage(est: Estimate, progress: OrderProgress): OrderStage {
  if (est.status === 'declined') return 'declined';
  if (!isOrder(est)) return est.status === 'converted' ? 'invoiced' : est.status === 'expired' ? 'expired' : 'quote';
  if (progress.totalCents > 0 && progress.invoicedCents >= progress.totalCents) return 'invoiced';
  return progress.invoicedCents > 0 ? 'partly invoiced' : 'order';
}

export function partCents(part: OrderPart, progress: OrderProgress, est?: Estimate): number {
  if (part.mode === 'quantities') {
    if (!est) return 0;
    return orderLineProgress(est, progress).reduce((sum, line) => sum + (part.quantities[line.position] > 0 ? quantityCents(line, part.quantities[line.position]) : 0), 0);
  }
  if (part.mode === 'rest') return progress.leftCents;
  if (part.mode === 'percent') return Math.round(progress.totalCents * part.percent / 100);
  return Math.round(part.cents);
}

export function partProblem(part: OrderPart, progress: OrderProgress, est?: Estimate): string | null {
  if (progress.leftCents <= 0) return 'Nothing is left to invoice on this order';
  if (est && hasItemLines(est) && (part.mode === 'percent' || part.mode === 'amount')) return ITEM_ORDER_BY_QUANTITY;
  if (part.mode === 'quantities') {
    if (!est) return 'Choose the order';
    const lines = orderLineProgress(est, progress);
    for (const line of lines) {
      const q = part.quantities[line.position] ?? 0;
      const name = line.description || `line ${line.position + 1}`;
      if (!Number.isFinite(q) || q < 0 || hundredths(q) !== q) return `Enter how many of ${name}, with two decimals at most`;
      if (q > line.leftQuantity) return `Only ${line.leftQuantity} of ${name} ${line.leftQuantity === 1 ? 'is' : 'are'} left to invoice`;
    }
    if (!lines.some(l => (part.quantities[l.position] ?? 0) > 0)) return 'Enter how many to invoice';
  }
  if (part.mode === 'percent' && !(Number.isFinite(part.percent) && part.percent > 0 && part.percent <= 100)) return 'Enter a percentage between 0 and 100';
  if (part.mode === 'amount' && !(Number.isFinite(part.cents) && part.cents > 0)) return 'Enter an amount above zero';
  const cents = partCents(part, progress, est);
  if (cents <= 0) return 'Enter an amount above zero';
  if (cents > progress.leftCents) return 'That is more than is left to invoice';
  return null;
}

function orderLines(est: Estimate): Estimate['lines'] {
  return est.lines?.length
    ? est.lines
    : [{ description: `Estimate ${est.number || ''}`.trim(), quantity: 1, unitPriceCents: est.amountCents, amountCents: est.amountCents }];
}

const lineCents = (l: Estimate['lines'][number]) => Math.round(Number(l.amountCents) || (l.quantity || 1) * (l.unitPriceCents || 0));
const hundredths = (n: number) => Math.round(n * 100) / 100;

export const hasItemLines = (est: Pick<Estimate, 'lines'>) => (est.lines || []).some(l => Boolean(l.itemId));

export function orderLineProgress(est: Estimate, progress: OrderProgress): OrderLineProgress[] {
  return orderLines(est).map((line, position) => {
    let invoicedQuantity = 0;
    let invoicedCents = 0;
    for (const inv of progress.invoices) {
      for (const item of inv.items || []) {
        if (item.metadata?.orderLine !== position) continue;
        invoicedQuantity += Number(item.quantity) || 0;
        invoicedCents += Math.round(Number(item.amountCents) || 0);
      }
    }
    const quantity = Number(line.quantity) || 1;
    const amountCents = lineCents(line);
    return {
      position,
      description: line.description || '',
      ...(line.itemId ? { itemId: line.itemId } : {}),
      ...(line.dropShip ? { dropShip: true } : {}),
      quantity,
      unitPriceCents: Math.round(Number(line.unitPriceCents) || amountCents / quantity),
      amountCents,
      invoicedQuantity: hundredths(invoicedQuantity),
      invoicedCents,
      leftQuantity: Math.max(0, hundredths(quantity - invoicedQuantity)),
      leftCents: Math.max(0, amountCents - invoicedCents),
    };
  });
}

export function remainingOrderQuantityProblem(est: Estimate, items: unknown[] | undefined, progress: OrderProgress, partCents: number): { message: string; code: 'CONFLICT' | 'INVALID_INPUT' } | null {
  if (!hasItemLines(est)) return null;
  const lines = orderLineProgress(est, progress);
  const requested = new Map<number, number>();
  for (const raw of items || []) {
    if (!raw || typeof raw !== 'object') return { message: 'A quantity part must name an order line.', code: 'INVALID_INPUT' };
    const item = raw as Record<string, unknown>;
    const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata as Record<string, unknown> : {};
    const position = metadata.orderLine;
    const quantity = Number(item.quantity);
    if (typeof position !== 'number' || !Number.isInteger(position) || !lines[position]
        || !Number.isFinite(quantity) || quantity <= 0 || Math.round(quantity * 100) / 100 !== quantity) {
      return { message: 'A quantity part must name an order line and a positive quantity to two decimals.', code: 'INVALID_INPUT' };
    }
    requested.set(position, (requested.get(position) || 0) + quantity);
  }
  if (requested.size === 0) return { message: 'A quantity part must include at least one order line.', code: 'INVALID_INPUT' };
  for (const [position, quantity] of requested) {
    const line = lines[position];
    if (quantity > line.leftQuantity) {
      return { message: `That part exceeds the remaining quantity for ${line.description || `line ${position + 1}`} (${line.leftQuantity} left).`, code: 'CONFLICT' };
    }
  }
  const part: OrderPart = { mode: 'quantities', quantities: lines.map(line => requested.get(line.position) || 0) };
  const expected = orderPartInvoice(est, progress, partCents, partLabel(part, est, progress), part).items || [];
  const normalize = (value: unknown): string => JSON.stringify(value, (_key, child: unknown) => {
    if (!child || typeof child !== 'object' || Array.isArray(child)) return child;
    return Object.fromEntries(Object.entries(child as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)));
  });
  const clean = (value: unknown) => {
    const item = value as Record<string, unknown>;
    return Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'id'));
  };
  const actual = items || [];
  if (expected.length !== actual.length || expected.some((item, index) => normalize(clean(item)) !== normalize(clean(actual[index])))) {
    return { message: 'A quantity part must match the order lines, stock items, prices and remaining values.', code: 'CONFLICT' };
  }
  return null;
}

export function resolvePart(part: OrderPart, est: Estimate, progress: OrderProgress): OrderPart {
  if (part.mode !== 'rest' || !hasItemLines(est)) return part;
  return { mode: 'quantities', quantities: orderLineProgress(est, progress).map(l => l.leftQuantity) };
}

const quantityCents = (line: OrderLineProgress, quantity: number) =>
  quantity >= line.leftQuantity ? line.leftCents : Math.round(quantity * line.unitPriceCents);

function allocate(amounts: number[], total: number, cumulative: number): number[] {
  if (total <= 0 || cumulative >= total) return amounts.slice();
  const shares = amounts.map(a => Math.round(a * cumulative / total));
  shares[shares.length - 1] = cumulative - shares.slice(0, -1).reduce((s, x) => s + x, 0);
  return shares;
}

export function orderPartInvoice(est: Estimate, progress: OrderProgress, cents: number, label: string, part?: OrderPart): Omit<Invoice, 'id' | 'uid' | 'workspaceId'> {
  const number = progress.invoices.length + 1;
  const { id: _id, uid: _uid, workspaceId: _ws, ...base } = convertEstimateToInvoice(est);
  const metadata = { convertedFromEstimateId: est.id, convertedFromEstimateNumber: est.number || est.id, salesOrderPart: number };
  if (part?.mode === 'quantities') {
    const items = orderLineProgress(est, progress).flatMap(line => {
      const quantity = part.quantities[line.position] ?? 0;
      if (!(quantity > 0)) return [];
      return [{
        id: `${est.id}-${number}-${line.position}`,
        ...(line.itemId && !line.dropShip ? { itemId: line.itemId } : {}),
        description: line.description,
        quantity,
        rateCents: line.unitPriceCents,
        amountCents: quantityCents(line, quantity),
        accountId: '',
        metadata: { orderLine: line.position },
      }];
    });
    return { ...base, amountCents: items.reduce((s, i) => s + i.amountCents, 0), items, metadata };
  }
  const lines = orderLines(est);
  const amounts = lines.map(lineCents);
  const before = allocate(amounts, progress.totalCents, progress.invoicedCents);
  const after = allocate(amounts, progress.totalCents, progress.invoicedCents + cents);
  const items = lines.map((line, i) => {
    const share = after[i] - before[i];
    const whole = share === amounts[i] && before[i] === 0;
    return {
      id: `${est.id}-${number}-${i}`,
      description: whole ? line.description || '' : `${line.description || 'Order line'} (${label})`,
      quantity: whole ? line.quantity || 1 : 1,
      rateCents: whole ? line.unitPriceCents || 0 : share,
      amountCents: share,
      accountId: '',
      metadata: { orderLine: i },
    };
  }).filter(item => item.amountCents !== 0);
  return { ...base, amountCents: cents, items, metadata };
}

export function partLabel(part: OrderPart, est: Estimate, progress: OrderProgress): string {
  const order = `order ${est.number || ''}`.trim();
  if (part.mode === 'quantities') return `part ${progress.invoices.length + 1} of ${order}`;
  if (part.mode === 'percent') return `${part.percent}% of ${order}`;
  if (part.mode === 'rest' && progress.invoices.length > 0) return `rest of ${order}`;
  return `part ${progress.invoices.length + 1} of ${order}`;
}
