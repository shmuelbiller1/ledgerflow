/**
 * What the bill window saves: which status a bill gets when the person presses Save or Approve, and the bill with its
 * totals, tax and labels. The server decides for real (billApprovalGuard); this says beforehand what it will decide.
 */
import type { Bill, DimensionNode } from '../../../types';
import type { documentTotals, TaxCode } from '../../tax/domain/taxCodes';
import { BILL_WAS_APPROVED, billBookCents, billLimitFor } from '../../../lib/billApproval';
import { normalizeDimensionsMap } from '../../../lib/dimensionNodeActions';
import { takenAway } from '../../../lib/documentCurrencyChange';

type BillLine = NonNullable<Bill['splits']>[number];

/** A bill line as the window edits it: everything it carries (labels, J-08 stock item and units, BA-03 landed cost). */
export const copyBillLine = (s: BillLine, keepOrder = true) => ({
  id: crypto.randomUUID(), amountCents: s.amountCents, accountId: s.accountId || '', description: s.description || '',
  ...(s.taxRate !== undefined ? { taxRate: s.taxRate } : {}),
  // An old saved line may hold tax cents calculated from its rate/code; only a typed amount (marked
  // manual, or an amount-only line) is a real override and travels with the copy.
  ...(s.taxAmountCents !== undefined && (s.taxAmountManual === true
    || (s.taxRate === undefined && s.taxCodeId === undefined && s.taxTreatment === undefined))
    ? { taxAmountCents: s.taxAmountCents, taxAmountManual: true } : {}),
  ...(s.taxCodeId !== undefined ? { taxCodeId: s.taxCodeId } : {}),
  ...(s.taxTreatment !== undefined ? { taxTreatment: s.taxTreatment } : {}),
  ...(s.dimensions ? { dimensions: { ...s.dimensions } } : {}),
  ...(s.itemId ? { itemId: s.itemId, ...(s.quantity !== undefined ? { quantity: s.quantity } : {}) } : {}),
  ...(s.landedCost ? { landedCost: true } : {}),
  // CB-17: the order line it bills stays with the bill (not with a copy for a new bill)
  ...(keepOrder && s.orderLine !== undefined ? { orderLine: s.orderLine, ...(s.orderQuantity !== undefined ? { orderQuantity: s.orderQuantity } : {}) } : {}),
});

/** Statuses a person who may not approve can still choose for a held bill. */
const LEAVES_IT_HELD = ['pending', 'draft', 'void', 'rejected', 'cancelled'];

export interface BillDecision {
  status: Bill['status'];
  /** picked by somebody who may not decide it: it stays held */
  notTheirs: boolean;
  /** over the limit and approved in one go: held first */
  overLimit: boolean;
  /** a held bill being decided, not handed in again */
  deciding: boolean;
}

/**
 * G-19: a bill already held ('pending') is being *decided* by the reviewer, not submitted again: applying the limit there
 * would loop the decision back to 'pending' for ever. But 'pending' is also how an ordinary new bill is first saved, so
 * only a bill whose amount has not grown since it was saved is being decided: raising it applies the limit again (#911).
 * A bill (or claim) already approved stays approved until its amount goes up.
 * The amount is what is owed, tax included, and the limit is the server's own (`billLimitFor`).
 */
export function billDecision({ asked, bill, saved, home, invoiceApproval, lockedToPending }: {
  asked: Bill['status']; bill: Partial<Bill> & { amountCents: number }; saved?: Partial<Bill>; home: string; invoiceApproval: unknown; lockedToPending: boolean;
}): BillDecision {
  const owed = billBookCents(bill, home);
  const grown = !saved || owed > billBookCents(saved, home);
  const deciding = saved?.status === 'pending' && bill.amountCents > 0 && !grown;
  const stillApproved = BILL_WAS_APPROVED.has(String(saved?.status)) && !grown;
  const notTheirs = lockedToPending && !LEAVES_IT_HELD.includes(String(asked));
  const overLimit = !deciding && !stillApproved && asked === 'approved' && owed > billLimitFor(saved, invoiceApproval);
  return { status: notTheirs || overLimit ? 'pending' : asked, notTheirs, overLimit, deciding };
}

export interface BillTyped {
  bill: Partial<Bill>;
  saved?: Partial<Bill>;
  lines: BillLine[];
  decision: BillDecision;
  currency: string;
  home: string;
  totals: ReturnType<typeof documentTotals>;
  taxCode: TaxCode | null;
  /** When lines carry tax themselves, the aggregate code/treatment of the planned line tax. */
  lineTax?: { taxCodeId?: string; treatment?: TaxCode['treatment'] };
  pricesIncludeTax: boolean;
  customFields: Record<string, unknown>;
  memo: string;
  labels: DimensionNode[];
}

export function billToSave({ bill, saved, lines, decision, currency, home, totals, taxCode, lineTax, pricesIncludeTax, customFields, memo, labels }: BillTyped): Partial<Bill> {
  return {
    ...bill,
    currency,
    exchangeRate: currency === home ? 1 : (bill.exchangeRate || 1),
    status: decision.status,
    // the total owed (tax included) and the tax, explicitly (taxCodes.ts)
    amountCents: totals.amountCents,
    lineSumCents: totals.subtotalCents,
    taxAmountCents: totals.taxCents,
    taxInclusive: true,
    taxVersion: 2,
    pricesIncludeTax,
    // Mixed line codes have no single aggregate code: keep the bill's header tax code so lines that
    // use "bill tax" keep it when the bill is reopened.
    taxCodeId: lineTax ? (lineTax.taxCodeId ?? taxCode?.id) : taxCode?.id,
    taxTreatment: lineTax ? lineTax.treatment : taxCode?.treatment,
    taxBreakdown: totals.components,
    selfAssessedTaxCents: totals.selfAssessedCents || 0,
    splits: lines.map(line => {
      const dimensions = normalizeDimensionsMap(line.dimensions, labels);
      return dimensions === line.dimensions ? line : { ...line, dimensions };
    }),
    metadata: {
      ...(bill.metadata || {}),
      ...takenAway({ rateUsed: saved?.metadata?.rateUsed }, { rateUsed: bill.metadata?.rateUsed }),
      customFields,
      memo,
      // the hold stays with the bill, so a reviewer (and the audit trail) sees it was held, until the decision is taken
      ...(decision.overLimit ? { approvalHeld: true } : {}),
      ...(!decision.overLimit && decision.deciding && saved?.metadata?.approvalHeld ? { approvalHeld: false } : {}),
    },
  };
}
