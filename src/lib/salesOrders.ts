/**
 * Sales orders (K-04): an estimate the customer said yes to becomes an order, and the order is
 * invoiced in one go or in parts (a percentage, an amount, or the rest). How much is invoiced is
 * read from the invoices made from it (`metadata.convertedFromEstimateId`, voided ones not
 * counted), so there is no second running total that could disagree with the invoices.
 *
 * BF-08 step 1: an order whose lines name stock items is invoiced by quantity. Each invoice line
 * then carries the item and the units, so the invoice lowers stock and books the cost of exactly
 * those units, and two parts never book the same units twice. A percentage or an amount of such an
 * order is refused: a share cut by amount says nothing about how many units left, and copying the
 * item onto it would book the wrong cost. Money before delivery is a deposit (Deposit on the order).
 */
import type { Estimate, Invoice } from '../types';
import { allocateCents } from './Allocation';
import { getLocalDateISO } from './calendarDate';
import { convertEstimateToInvoice } from './estimateConverter';
import { isQuoteExpired } from './estimateSignature';
import { tradeWords } from '../locales/areas/trade-words';
import { tradeShared } from '../locales/areas/trade-shared';

export type OrderPart =
  | { mode: 'rest' }
  | { mode: 'percent'; percent: number }
  | { mode: 'amount'; cents: number }
  /** how many of each order line to invoice now, by line (BF-08) */
  | { mode: 'quantities'; quantities: number[] };

/** Stable identity of the user's selection, distinct from the amount it currently resolves to. */
export function orderPartSelectionKey(part: OrderPart): string {
  if (part.mode === 'quantities') return `quantities:${part.quantities.map(Number).join(',')}`;
  if (part.mode === 'percent') return `percent:${part.percent}`;
  if (part.mode === 'amount') return `amount:${part.cents}`;
  return 'rest';
}

/** One order line: what it is for, what is invoiced of it so far, and what is left. */
export interface OrderLineProgress {
  /** where the line is on the order (0 for the first) */
  position: number;
  description: string;
  itemId?: string;
  /** CRM labels carried from the deal: section and location */
  dimensions?: Record<string, string>;
  /** W-08: the units are bought and shipped straight to the customer; the invoice carries no item */
  dropShip?: boolean;
  quantity: number;
  unitPriceCents: number;
  amountCents: number;
  invoicedQuantity: number;
  invoicedCents: number;
  leftQuantity: number;
  leftCents: number;
}

export type OrderStage = 'quote' | 'declined' | 'expired' | 'order' | 'partly invoiced' | 'invoiced';

export interface OrderProgress {
  totalCents: number;
  invoicedCents: number;
  leftCents: number;
  /** the invoices made from it, oldest first (voided and cancelled ones left out) */
  invoices: Invoice[];
}

const NOT_COUNTED = new Set(['void', 'cancelled']);

export const isOrder = (est: Pick<Estimate, 'orderedAt'>) => Boolean(est.orderedAt);

/** What has been invoiced from an estimate or order so far, and what is left. */
export function orderProgress(est: Estimate, invoices: Invoice[]): OrderProgress {
  const made = invoices
    .filter(inv => inv.metadata?.convertedFromEstimateId === est.id && !NOT_COUNTED.has(String(inv.status)))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  const totalCents = Math.round(Number(est.amountCents) || 0);
  const invoicedCents = made.reduce((sum, inv) => sum + Math.round(Number(inv.amountCents) || 0), 0);
  return { totalCents, invoicedCents, leftCents: Math.max(0, totalCents - invoicedCents), invoices: made };
}

/** Where an estimate stands, in the words the list shows. */
export function orderStage(est: Estimate, progress: OrderProgress, today = getLocalDateISO()): OrderStage {
  if (est.status === 'declined') return 'declined';
  if (!isOrder(est)) return est.status === 'converted' ? 'invoiced' : isQuoteExpired(est, today) ? 'expired' : 'quote';
  if (progress.totalCents > 0 && progress.invoicedCents >= progress.totalCents) return 'invoiced';
  return progress.invoicedCents > 0 ? 'partly invoiced' : 'order';
}

/**
 * A percentage of the order. Every part was rounded by up to half a cent, so the last share can be a little more or less than
 * what is left (30%, 40% and 30% of 100.05); it is then what is left, and the order ends exactly at its total.
 */
function percentCents(percent: number, progress: OrderProgress): number {
  const cents = Math.round(progress.totalCents * percent / 100);
  const roundedAway = (progress.invoices.length + 1) / 2;
  return cents > 0 && progress.leftCents > 0 && Math.abs(cents - progress.leftCents) <= roundedAway ? progress.leftCents : cents;
}

/** The amount a part stands for, in cents (`est` is needed for a part by quantity). */
export function partCents(part: OrderPart, progress: OrderProgress, est?: Estimate): number {
  if (part.mode === 'quantities') {
    if (!est) return 0;
    return orderLineProgress(est, progress).reduce((sum, line) => sum + (part.quantities[line.position] > 0 ? quantityCents(line, part.quantities[line.position]) : 0), 0);
  }
  if (part.mode === 'rest') return progress.leftCents;
  if (part.mode === 'percent') return percentCents(part.percent, progress);
  return Math.round(part.cents);
}

/** Why this part can't be invoiced, or null (`est` is needed for an order with stock items). */
export function partProblem(part: OrderPart, progress: OrderProgress, est?: Estimate): string | null {
  if (progress.leftCents <= 0) return tradeWords.t('salesOrders.nothingLeftInvoiceOrder');
  if (est && hasItemLines(est) && (part.mode === 'percent' || part.mode === 'amount')) return tradeWords.t('salesOrders.stockItemsByQuantity');
  if (part.mode === 'quantities') {
    if (!est) return tradeWords.t('salesOrders.chooseOrder');
    const lines = orderLineProgress(est, progress);
    for (const line of lines) {
      const q = part.quantities[line.position] ?? 0;
      const name = line.description || tradeWords.t('salesOrders.line', { position: line.position + 1 });
      if (!Number.isFinite(q) || q < 0 || hundredths(q) !== q) return tradeWords.t('salesOrders.enterHowManyTwoDecimals', { name });
      if (q > line.leftQuantity) return line.leftQuantity === 1 ? tradeWords.t('salesOrders.only1LeftInvoice', { name }) : tradeWords.t('salesOrders.onlyLeftInvoice', { leftQuantity: line.leftQuantity, name });
    }
    if (!lines.some(l => (part.quantities[l.position] ?? 0) > 0)) return tradeWords.t('salesOrders.enterHowManyInvoice');
  }
  if (part.mode === 'percent' && !(Number.isFinite(part.percent) && part.percent > 0 && part.percent <= 100)) return tradeWords.t('salesOrders.enterPercentageBetween0100');
  if (part.mode === 'amount' && !(Number.isFinite(part.cents) && part.cents > 0)) return tradeWords.t('salesOrders.enterAmountAboveZero');
  const cents = partCents(part, progress, est);
  if (cents <= 0) return tradeWords.t('salesOrders.enterAmountAboveZero');
  if (cents > progress.leftCents) return tradeWords.t('salesOrders.moreThanLeftInvoice');
  return null;
}

function orderLines(est: Estimate): Estimate['lines'] {
  return est.lines?.length
    ? est.lines
    : [{ description: `Estimate ${est.number || ''}`.trim(), quantity: 1, unitPriceCents: est.amountCents, amountCents: est.amountCents }];
}

const lineCents = (l: Estimate['lines'][number]) => Math.round(Number(l.amountCents) || (l.quantity || 1) * (l.unitPriceCents || 0));
const hundredths = (n: number) => Math.round(n * 100) / 100;

/** Whether any line of the order names a stock item (then it is invoiced by quantity). */
export const hasItemLines = (est: Pick<Estimate, 'lines'>) => (est.lines || []).some(l => Boolean(l.itemId));

/** Each order line's progress, read from the lines of the invoices made from the order. */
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
      ...(line.dimensions && Object.keys(line.dimensions).length ? { dimensions: line.dimensions } : {}),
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

const canonicalLine = (value: unknown): string => JSON.stringify(value, (_key, child: unknown) => {
  if (!child || typeof child !== 'object' || Array.isArray(child)) return child;
  return Object.fromEntries(Object.entries(child as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)));
});

const withoutLineId = (value: unknown): Record<string, unknown> => {
  const item = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'id'));
};

/** Check a non-stock part's submitted lines against the lines the order derives for that part. */
export function nonStockPartLinesProblem(est: Estimate, items: unknown[] | undefined, progress: OrderProgress, partCents: number): string | null {
  if (hasItemLines(est)) return null;
  const markerA = '\u0000a';
  const markerB = '\u0000b';
  const expectedA = orderPartInvoice(est, progress, partCents, markerA).items || [];
  const expectedB = orderPartInvoice(est, progress, partCents, markerB).items || [];
  const actual = items || [];
  if (expectedA.length !== actual.length) return 'its lines are not the order\'s';
  let partialLabel: string | undefined;
  for (let index = 0; index < expectedA.length; index++) {
    const want = expectedA[index] as Record<string, unknown>;
    const other = expectedB[index] as Record<string, unknown>;
    const raw = actual[index];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'its lines are not the order\'s';
    const got = raw as Record<string, unknown>;
    const wantRest = withoutLineId(want);
    const gotRest = withoutLineId(got);
    const wantDescription = String(wantRest.description ?? '');
    const gotDescription = String(gotRest.description ?? '');
    delete wantRest.description;
    delete gotRest.description;
    if (canonicalLine(wantRest) !== canonicalLine(gotRest)) return 'its lines are not the order\'s';
    if (wantDescription === String(other.description ?? '')) {
      if (gotDescription !== wantDescription) return 'its lines are not the order\'s';
      continue;
    }
    const suffix = ` (${markerA})`;
    const base = wantDescription.endsWith(suffix) ? wantDescription.slice(0, -suffix.length) : wantDescription;
    const prefix = `${base} (`;
    if (!gotDescription.startsWith(prefix) || !gotDescription.endsWith(')')) return 'its lines are not the order\'s';
    const label = gotDescription.slice(prefix.length, -1);
    if (!label.trim() || /[\r\n]/.test(label)) return 'its lines are not the order\'s';
    if (partialLabel !== undefined && partialLabel !== label) return 'its lines are not the order\'s';
    partialLabel = label;
  }
  return null;
}

/** Check a submitted quantity invoice against the order's authoritative, invoice-derived remainder. */
export function remainingOrderQuantityProblem(est: Estimate, items: unknown[] | undefined, progress: OrderProgress, partCents: number): { message: string; code: 'CONFLICT' | 'INVALID_INPUT' } | null {
  if (!hasItemLines(est)) return null;
  const lines = orderLineProgress(est, progress);
  const requested = new Map<number, number>();
  for (const raw of items || []) {
    if (!raw || typeof raw !== 'object') return { message: tradeShared.t('salesOrders.quantityPartMustNameOrder'), code: 'INVALID_INPUT' };
    const item = raw as Record<string, unknown>;
    const metadata = item.metadata && typeof item.metadata === 'object' ? item.metadata as Record<string, unknown> : {};
    const position = metadata.orderLine;
    const quantity = Number(item.quantity);
    if (typeof position !== 'number' || !Number.isInteger(position) || !lines[position]
        || !Number.isFinite(quantity) || quantity <= 0 || Math.round(quantity * 100) / 100 !== quantity) {
      return { message: tradeShared.t('salesOrders.quantityPartMustNameOrder2'), code: 'INVALID_INPUT' };
    }
    requested.set(position, (requested.get(position) || 0) + quantity);
  }
  if (requested.size === 0) return { message: tradeShared.t('salesOrders.quantityPartMustIncludeLeast'), code: 'INVALID_INPUT' };
  for (const [position, quantity] of requested) {
    const line = lines[position];
    if (quantity > line.leftQuantity) {
      return { message: tradeShared.t('salesOrders.partExceedsRemainingQuantityLeft', { description: line.description || `line ${position + 1}`, leftQuantity: line.leftQuantity }), code: 'CONFLICT' };
    }
  }
  const part: OrderPart = { mode: 'quantities', quantities: lines.map(line => requested.get(line.position) || 0) };
  const expected = orderPartInvoice(est, progress, partCents, partLabel(part, est, progress), part).items || [];
  const actual = items || [];
  if (expected.length !== actual.length || expected.some((item, index) => canonicalLine(withoutLineId(item)) !== canonicalLine(withoutLineId(actual[index])))) {
    return { message: tradeShared.t('salesOrders.quantityPartMustMatchOrder'), code: 'CONFLICT' };
  }
  return null;
}

/** An order with stock items invoices "the rest" as every line's quantity that is left. */
export function resolvePart(part: OrderPart, est: Estimate, progress: OrderProgress): OrderPart {
  if (part.mode !== 'rest' || !hasItemLines(est)) return part;
  return { mode: 'quantities', quantities: orderLineProgress(est, progress).map(l => l.leftQuantity) };
}

/** What `quantity` units of a line cost: the line's exact remainder when they are all that is left. */
const quantityCents = (line: OrderLineProgress, quantity: number) =>
  quantity >= line.leftQuantity ? line.leftCents : Math.round(quantity * line.unitPriceCents);

/** Each line's share once `cumulative` of the order is invoiced: proportional, whole cents, the remainder on the last line. */
function allocate(amounts: number[], total: number, cumulative: number): number[] {
  if (total <= 0 || cumulative >= total) return amounts.slice();
  const shares = amounts.map(a => Math.round(a * cumulative / total));
  shares[shares.length - 1] = cumulative - shares.slice(0, -1).reduce((s, x) => s + x, 0);
  return shares;
}

/**
 * The draft invoice for one part of an order (without id, uid and workspace, which saving sets).
 * Each order line gets its share of the part, so once everything is invoiced every line has been
 * invoiced exactly; a line invoiced whole keeps its quantity and price.
 */
export function orderPartInvoice(est: Estimate, progress: OrderProgress, cents: number, label: string, part?: OrderPart): Omit<Invoice, 'id' | 'uid' | 'workspaceId'> {
  const number = progress.invoices.length + 1;
  const { id: _id, uid: _uid, workspaceId: _ws, ...base } = convertEstimateToInvoice(est);
  const metadata = { convertedFromEstimateId: est.id, convertedFromEstimateNumber: est.number || est.id, salesOrderPart: number };
  if (part?.mode === 'quantities') {
    // by quantity (BF-08): each line keeps its item, its units and its price — except a drop-ship line
    // (W-08): its units never come into stock, so the invoice carries no item and posts no cost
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
        ...(line.dimensions && Object.keys(line.dimensions).length ? { dimensions: line.dimensions } : {}),
        // no account picked: posting uses the workspace's income account
        accountId: '',
        metadata: { orderLine: line.position },
      }];
    });
    return { ...base, amountCents: items.reduce((s, i) => s + i.amountCents, 0), items, metadata };
  }
  const lines = orderLines(est);
  const amounts = lines.map(lineCents);
  // shared over what the invoices so far left of each line, so no line ever gets less than nothing; an older invoice may not
  // say which line it was for, and then each line's part of it is worked out
  const invoiced = orderLineProgress(est, progress).map(line => line.invoicedCents);
  const known = invoiced.reduce((sum, x) => sum + x, 0) === progress.invoicedCents && invoiced.every((x, i) => x <= amounts[i]);
  const before = known ? invoiced : allocate(amounts, progress.totalCents, progress.invoicedCents);
  const left = amounts.map((amount, i) => Math.max(0, amount - before[i]));
  // an order whose lines add up to less than its total is shared by the lines themselves once they are used up
  const weights = [left, amounts, amounts.map(() => 1)].find(list => list.some(x => x > 0))!;
  const shares = allocateCents(cents, weights);
  const items = lines.map((line, i) => {
    const share = shares[i];
    const whole = share === amounts[i] && before[i] === 0;
    return {
      id: `${est.id}-${number}-${i}`,
      description: whole ? line.description || '' : `${line.description || 'Order line'} (${label})`,
      quantity: whole ? line.quantity || 1 : 1,
      rateCents: whole ? line.unitPriceCents || 0 : share,
      amountCents: share,
      ...(line.dimensions && Object.keys(line.dimensions).length ? { dimensions: line.dimensions } : {}),
      // no account picked: posting uses the workspace's income account
      accountId: '',
      metadata: { orderLine: i },
    };
  }).filter(item => item.amountCents !== 0);
  return { ...base, amountCents: cents, items, metadata };
}

/** The words on a part's lines: "40% of order EST-0012" or "part 2 of order EST-0012". */
export function partLabel(part: OrderPart, est: Estimate, progress: OrderProgress): string {
  const order = `order ${est.number || ''}`.trim();
  if (part.mode === 'quantities') return `part ${progress.invoices.length + 1} of ${order}`;
  if (part.mode === 'percent') return `${part.percent}% of ${order}`;
  if (part.mode === 'rest' && progress.invoices.length > 0) return `rest of ${order}`;
  return `part ${progress.invoices.length + 1} of ${order}`;
}
