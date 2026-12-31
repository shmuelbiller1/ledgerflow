/**
 * Seller (reseller) metering and invoice draft foundation for #1319 Phase 2.
 *
 * A seller is a customer who runs books for other businesses in separate workspaces (Path A).
 * Path B values on a workspace's `world` axis are reporting dimensions inside ONE workspace; they are
 * never counted as extra books or extra subscriptions. This module meters countable resources from
 * explicit workspace records (never a stale stored counter) and turns caller-supplied rates into a
 * draft invoice in the main invoice model shape. It deliberately chooses no price, no charge and no
 * unit policy: those are owner decisions listed in docs/SELLER_BILLING_METERING.md.
 */
import type { Invoice } from '../types';
import { lineAmountCents } from './invoiceLines';
import { percentRateCode, taxPercentStored, documentTotals, type TaxRounding } from '../areas/tax/domain/taxCodes';

/** One workspace as the seller's metering sees it. Only independent books are billable workspaces. */
export interface SellerMeterWorkspace {
  id: string;
  name?: string;
  /** `independent_book` (Path A) is a separate workspace. `path_b_entity` marks a world-value container, not an extra book. */
  kind?: 'independent_book' | 'path_b_entity';
  /** Archived/removed books are excluded from the current billing period by the caller. */
  status?: 'active' | 'archived';
  /** Reporting currency of this book, when known. No conversion is done by this module. */
  currency?: string;
  /** Membership entries: a uid string or an object with uid and optional active flag. */
  members?: Array<string | { uid: string; active?: boolean; role?: string }>;
  /** Number of active values on the workspace's `world` axis (Path B). Informational only; never billed per value. */
  worldValueCount?: number;
}

/** A seller's own rate plan. Values are caller-supplied minor units of `currency`; nothing is chosen here. */
export interface SellerRatePlan {
  currency: string;
  /** Flat fee per independent book per billing period (minor units of `currency`). */
  perBookMinor?: number;
  /**
   * Optional marginal tiers by independent-book count. Each tier bills books after the previous
   * tier's `upTo` up to its own `upTo` (`null` = no upper bound) at `perBookMinor`.
   */
  bookTiers?: Array<{ upTo: number | null; perBookMinor: number }>;
  /** Fee per billable seat per billing period (minor units of `currency`). */
  perSeatMinor?: number;
  /** Seats included with each book before per-seat fees apply (default none included). */
  includedSeatsPerBook?: number;
  /**
   * How seats are counted: `per_workspace_seat` (each active membership across books) or
   * `distinct_person` (same uid in several books counted once). Default `per_workspace_seat`.
   */
  seatBasis?: 'per_workspace_seat' | 'distinct_person';
  /** Tax percent supplied by the seller/caller for this seller invoice. Omitted = no tax line. */
  taxPercent?: number;
  taxRounding?: TaxRounding;
  /** Prices include tax rather than adding it on top. Default false (tax added). */
  pricesIncludeTax?: boolean;
}

export interface SellerUsage {
  independentBooks: number;
  pathBWorkspaces: number;
  /** Sum of active world values on Path B workspaces. Shown for transparency, never a billed unit. */
  worldValues: number;
  /** Active membership assignments across independent books. */
  seatAssignments: number;
  /** Distinct active people across independent books. */
  distinctSeats: number;
  /** Billable seats according to the plan's seatBasis (or seatAssignments when no plan is supplied). */
  billableSeats: number;
  /** Seats beyond includedSeatsPerBook × independentBooks. */
  chargeableSeats: number;
}

function activeMembers(ws: SellerMeterWorkspace): string[] {
  const members = Array.isArray(ws.members) ? ws.members : [];
  const ids: string[] = [];
  for (const m of members) {
    if (typeof m === 'string') {
      if (m) ids.push(m);
    } else if (m && typeof m.uid === 'string' && m.uid && m.active !== false) {
      ids.push(m.uid);
    }
  }
  return ids;
}

/** Meter a seller's workspaces. Archived workspaces and Path B world values are not independent books. */
export function meterSellerUsage(workspaces: readonly SellerMeterWorkspace[], seatBasis: SellerRatePlan['seatBasis'] = 'per_workspace_seat'): SellerUsage {
  const active = workspaces.filter(ws => ws.status !== 'archived');
  const books = active.filter(ws => ws.kind !== 'path_b_entity');
  const pathB = active.filter(ws => ws.kind === 'path_b_entity');
  let seatAssignments = 0;
  const people = new Set<string>();
  for (const book of books) {
    const ids = activeMembers(book);
    seatAssignments += ids.length;
    for (const id of ids) people.add(id);
  }
  const distinctSeats = people.size;
  const billableSeats = seatBasis === 'distinct_person' ? distinctSeats : seatAssignments;
  return {
    independentBooks: books.length,
    pathBWorkspaces: pathB.length,
    worldValues: pathB.reduce((sum, ws) => sum + Math.max(0, Math.trunc(Number(ws.worldValueCount) || 0)), 0),
    seatAssignments,
    distinctSeats,
    billableSeats,
    chargeableSeats: 0,
  };
}

/** Exact per-tier book charges: each line is quantity × whole minor-unit rate, never a rounded average. */
function bookSegments(books: number, plan: SellerRatePlan): Array<{ quantity: number; rateMinor: number }> {
  if (!plan.bookTiers?.length) {
    const rateMinor = Math.max(0, Math.trunc(plan.perBookMinor || 0));
    return books > 0 && rateMinor > 0 ? [{ quantity: books, rateMinor }] : [];
  }
  const segments: Array<{ quantity: number; rateMinor: number }> = [];
  let remaining = Math.max(0, books);
  let previous = 0;
  for (const tier of plan.bookTiers) {
    if (remaining <= 0) break;
    const upper = tier.upTo === null ? Number.POSITIVE_INFINITY : Math.trunc(tier.upTo);
    if (!Number.isFinite(upper) && tier.upTo !== null) throw new Error('Seller rate plan has an invalid book tier.');
    if (upper <= previous) throw new Error('Seller rate plan book tiers must increase.');
    const inTier = Math.min(remaining, upper - previous);
    const rateMinor = Math.max(0, Math.trunc(tier.perBookMinor || 0));
    if (inTier > 0 && rateMinor > 0) segments.push({ quantity: inTier, rateMinor });
    remaining -= inTier;
    previous = upper;
  }
  if (remaining > 0) throw new Error('Seller rate plan does not cover all independent books.');
  return segments;
}

export interface SellerChargeLine {
  description: string;
  quantity: number;
  rateMinor: number;
  amountMinor: number;
}

/** Compute metered quantities and the charge lines for caller-supplied rates. No rates are invented. */
export function computeSellerCharges(
  workspaces: readonly SellerMeterWorkspace[],
  plan: SellerRatePlan,
): { usage: SellerUsage; lines: SellerChargeLine[]; subtotalMinor: number } {
  if (!plan || typeof plan !== 'object') throw new Error('A seller rate plan is required.');
  if (plan.perBookMinor === undefined && !plan.bookTiers?.length && plan.perSeatMinor === undefined) {
    throw new Error('Seller rate plan has no price for books or seats; choosing a price is an owner decision.');
  }
  const usage = meterSellerUsage(workspaces, plan.seatBasis);
  const included = Math.max(0, Math.trunc(plan.includedSeatsPerBook || 0)) * usage.independentBooks;
  const chargeableSeats = Math.max(0, usage.billableSeats - included);
  const usageWithCharge = { ...usage, chargeableSeats };
  const lines: SellerChargeLine[] = [];
  if (usage.independentBooks > 0) {
    for (const segment of bookSegments(usage.independentBooks, plan)) {
      lines.push({
        description: `Accounting workspace subscription (${segment.quantity} independent ${segment.quantity === 1 ? 'book' : 'books'})`,
        quantity: segment.quantity,
        rateMinor: segment.rateMinor,
        amountMinor: lineAmountCents(segment.quantity, segment.rateMinor),
      });
    }
  }
  if (chargeableSeats > 0 && plan.perSeatMinor !== undefined) {
    const rate = Math.max(0, Math.trunc(plan.perSeatMinor));
    lines.push({
      description: `Additional seats (${included} included)`,
      quantity: chargeableSeats,
      rateMinor: rate,
      amountMinor: lineAmountCents(chargeableSeats, rate),
    });
  }
  const subtotalMinor = lines.reduce((sum, line) => sum + line.amountMinor, 0);
  return { usage: usageWithCharge, lines, subtotalMinor };
}

export interface SellerInvoiceInput {
  workspaces: readonly SellerMeterWorkspace[];
  plan: SellerRatePlan;
  customerId: string;
  customerName?: string;
  date: string;
  dueDate: string;
  /** Optional invoice number. The server's numbering command allocates one when this is omitted. */
  number?: string;
  currency?: string;
}

/**
 * Build a seller invoice draft in the main invoice model shape (`Partial<Invoice>`), using the same
 * line amount and `documentTotals`/tax-code rules as the invoice form. It never posts or numbers the
 * document on the server; the caller saves it through the normal invoice command.
 */
export function buildSellerInvoiceDraft(input: SellerInvoiceInput): Partial<Invoice> {
  const currency = String(input.currency || input.plan.currency || '').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('A three-letter invoice currency is required.');
  if (String(input.plan.currency || '').trim().toUpperCase() !== currency) {
    throw new Error('The seller rate plan currency does not match the invoice currency; no conversion is done.');
  }
  const { lines, subtotalMinor } = computeSellerCharges(input.workspaces, input.plan);
  if (!lines.length) throw new Error('There is nothing to invoice for this period.');
  const taxPercent = Number(input.plan.taxPercent || 0);
  if (!Number.isFinite(taxPercent) || taxPercent < 0 || taxPercent > 100) throw new Error('The tax percent must be between 0 and 100.');
  const code = percentRateCode(taxPercent);
  const totals = documentTotals(subtotalMinor, 0, code, Boolean(input.plan.pricesIncludeTax), input.plan.taxRounding || 'half_up');
  const items = lines.map((line, index) => ({
    id: `seller-${index + 1}`,
    description: line.description,
    quantity: line.quantity,
    rateCents: line.rateMinor,
    amountCents: line.amountMinor,
    accountId: '',
  }));
  return {
    customerId: input.customerId,
    ...(input.customerName ? { customerName: input.customerName } : {}),
    ...(input.number ? { number: input.number } : {}),
    date: input.date,
    dueDate: input.dueDate,
    currency,
    status: 'draft',
    amountCents: totals.amountCents,
    amountPaidCents: 0,
    taxVersion: 2,
    lineSumCents: totals.subtotalCents,
    ...(totals.taxCents > 0 ? { taxAmountCents: totals.taxCents, taxTreatment: 'standard' as const } : {}),
    ...(code ? { taxCodeId: code.id, taxRate: taxPercentStored(taxPercent), taxBreakdown: totals.components.map(c => ({ name: c.name, rate: c.rate, taxCents: c.taxCents })) } : {}),
    pricesIncludeTax: Boolean(input.plan.pricesIncludeTax),
    items,
    metadata: { source: 'seller-billing', meteredAt: new Date().toISOString() },
  };
}
