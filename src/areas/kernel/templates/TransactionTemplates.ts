import { withPlainKeys } from '../../lib/canonicalLineDimensions';
import { TransactionLine } from '../../types';
import { allocateCents as allocateMinorUnits } from '../../lib/Allocation';

export interface AccountRef {
  id: string;
  name: string;
}

/** A document line's account and its amount as entered (used only as a weight). */
export interface LineAccountWeight {
  account: AccountRef;
  weightCents: number;
  /** the line's labels (BF-09): posted on its share, so reports by label include it */
  dimensions?: Record<string, string>;
}

/** One key for one set of labels, however their ids are written ("Branch" on an entry from before 25 Dec 2026). */
export const labelKey = (dimensions?: Record<string, string>) =>
  dimensions && Object.keys(dimensions).length > 0 ? JSON.stringify(Object.entries(withPlainKeys({ dimensions }).dimensions).sort(([a], [b]) => a.localeCompare(b))) : '';

/**
 * Splits an amount over weights so the parts add up exactly (largest remainder). Used to post
 * revenue / expense to the accounts chosen on the document's lines (L-115).
 */
export function allocateCents(totalCents: number, weights: number[]): number[] {
  // AF-010-F1: the one allocator (src/lib/Allocation.ts) with this family's policy for weights that cannot share
  // anything out, stated here: a weight that is not a positive finite number counts as 0, and when nothing counts
  // the whole total goes to the first slot. The total is integer minor units either way.
  if (!Number.isSafeInteger(totalCents)) throw new Error('allocateCents: totalCents must be a safe integer.');
  const usable = weights.map(w => (Number.isFinite(w) && w > 0 ? w : 0));
  return usable.some(w => w > 0) ? allocateMinorUnits(totalCents, usable) : usable.map((_, i) => (i === 0 ? totalCents : 0));
}

/**
 * What a document posts, shared over its own lines so the parts add up exactly. A line below zero (a discount, a returned
 * deposit) takes its share below zero, so it lands on its own account and labels and not on those of the other lines.
 * Without such a line, when the mixed-sign lines add up to nothing, or when their negative sum meets a positive total,
 * it is `allocateCents`. A negative total over a negative mixed-sign sum takes the same signed shares as a positive one.
 */
export function shareOverLines(totalCents: number, lineCents: number[]): number[] {
  const lines = lineCents.map(c => (Number.isFinite(c) ? c : 0));
  const sum = lines.reduce((a, b) => a + b, 0);
  const mixedSign = lines.some(c => c < 0) && lines.some(c => c > 0);
  if (!mixedSign || sum === 0 || (sum < 0 && totalCents >= 0)) return allocateCents(totalCents, lineCents);
  if (!Number.isSafeInteger(totalCents)) throw new Error('shareOverLines: totalCents must be a safe integer.');
  const exact = lines.map(c => (totalCents * c) / sum);
  const parts = exact.map(e => Math.floor(e) || 0);
  let left = totalCents - parts.reduce((a, b) => a + b, 0);
  for (const { i } of exact.map((e, i) => ({ i, rest: e - Math.floor(e) })).sort((a, b) => b.rest - a.rest)) {
    if (left <= 0) break;
    parts[i] += 1; left -= 1;
  }
  return parts;
}

/**
 * One posting line per account and labels: lines on the same account with the same labels are added
 * together; the same account with different labels (Property 5, Property 6) stays two lines (BF-09).
 */
function splitByAccount(totalCents: number, fallback: AccountRef, lineAccounts: LineAccountWeight[] | undefined): Array<{ account: AccountRef; amountCents: number; dimensions?: Record<string, string> }> {
  if (!lineAccounts || lineAccounts.length === 0) return [{ account: fallback, amountCents: totalCents }];
  const parts = shareOverLines(totalCents, lineAccounts.map(l => l.weightCents));
  const byAccount = new Map<string, { account: AccountRef; amountCents: number; dimensions?: Record<string, string> }>();
  lineAccounts.forEach((l, i) => {
    const key = `${l.account.id}|${labelKey(l.dimensions)}`;
    const entry = byAccount.get(key) || { account: l.account, amountCents: 0, ...(labelKey(l.dimensions) ? { dimensions: { ...l.dimensions } } : {}) };
    entry.amountCents += parts[i];
    byAccount.set(key, entry);
  });
  return [...byAccount.values()].filter(e => e.amountCents !== 0);
}


/**
 * DIM-1: the other side of an entry (receivable/payable, tax, discount, retainage) carries the
 * document lines' labels too, in the same proportions as the lines, so every label's part of the
 * entry balances on its own. Lines that already have labels are left as they are; each split adds
 * up exactly to the line it replaces, so the entry still balances. `labelledAlready`: lines that keep the labels they
 * have, also when that is none.
 */
function assertBalancedDocumentLines(kind: 'invoice' | 'bill', lines: TransactionLine[]): TransactionLine[] {
  const total = lines.reduce((sum, line) => sum + Number(line.amountCents || 0), 0);
  if (!Number.isSafeInteger(total) || total !== 0) {
    throw new Error(`build${kind === 'invoice' ? 'Invoice' : 'Bill'}Lines produced an unbalanced entry (${total} minor units).`);
  }
  return lines;
}

export function spreadLabels(lines: TransactionLine[], lineAccounts: LineAccountWeight[] | undefined, labelledAlready: readonly TransactionLine[] = []): TransactionLine[] {
  if (!lineAccounts || !lineAccounts.some(l => labelKey(l.dimensions))) return lines;
  const groups = new Map<string, { dimensions?: Record<string, string>; weight: number }>();
  for (const l of lineAccounts) {
    const key = labelKey(l.dimensions);
    const g = groups.get(key) || { ...(key ? { dimensions: { ...l.dimensions } } : {}), weight: 0 };
    g.weight += l.weightCents;
    groups.set(key, g);
  }
  const list = [...groups.values()].filter(g => g.weight !== 0);
  if (list.length === 0) return lines;
  // the document lines' own revenue/expense lines keep exactly the labels they were given
  const ownAccounts = new Set(lineAccounts.map(l => l.account.id));
  const isLabelled = (l: TransactionLine) => Object.keys((l as { dimensions?: Record<string, string> }).dimensions || {}).length > 0;
  const toSpread = lines.filter(l => !ownAccounts.has(l.accountId) && !isLabelled(l) && !labelledAlready.includes(l));
  if (toSpread.length === 0) return lines;
  // #152: the largest of those lines takes, per label, whatever makes that label's slice balance;
  // the others are split by weight. Each label then balances exactly, and every account's total is
  // unchanged (the entry balanced before, so the balancing parts add up to that line's amount).
  const balancer = toSpread.reduce((a, b) => (Math.abs(b.amountCents) > Math.abs(a.amountCents) ? b : a), toSpread[0]);
  const sliceSum = new Map<string, number>(list.map(g => [labelKey(g.dimensions), 0]));
  const out: TransactionLine[] = [];
  for (const line of lines) {
    if (line === balancer) continue;
    if (!toSpread.includes(line)) {
      out.push(line);
      const key = labelKey((line as { dimensions?: Record<string, string> }).dimensions);
      if (sliceSum.has(key)) sliceSum.set(key, sliceSum.get(key)! + line.amountCents);
      continue;
    }
    const parts = shareOverLines(line.amountCents, list.map(g => g.weight));
    list.forEach((g, i) => {
      if (parts[i] === 0) return;
      sliceSum.set(labelKey(g.dimensions), sliceSum.get(labelKey(g.dimensions))! + parts[i]);
      out.push({ ...line, amountCents: parts[i], ...(g.dimensions ? { dimensions: { ...g.dimensions } } : {}) } as TransactionLine);
    });
  }
  const balancingParts = list.map(g => -(sliceSum.get(labelKey(g.dimensions)) || 0));
  if (balancingParts.reduce((a, b) => a + b, 0) !== balancer.amountCents) {
    // a line outside the label groups (e.g. labelled differently) — keep the plain proportional split
    shareOverLines(balancer.amountCents, list.map(g => g.weight)).forEach((c, i) => { if (c) out.push({ ...balancer, amountCents: c, ...(list[i].dimensions ? { dimensions: { ...list[i].dimensions } } : {}) } as TransactionLine); });
    return out;
  }
  list.forEach((g, i) => {
    if (balancingParts[i] !== 0) out.push({ ...balancer, amountCents: balancingParts[i], ...(g.dimensions ? { dimensions: { ...g.dimensions } } : {}) } as TransactionLine);
  });
  return out;
}

export interface InvoiceTemplateParams {
  invoiceNumber: string;
  customerName: string;
  totalCents: number;
  taxCents?: number;
  discountCents?: number;
  retainageCents?: number;
  exchangeRate?: number;
  arAccount: AccountRef;
  revenueAccount: AccountRef;
  /** The income account of each invoice line; revenue is posted to them in proportion. */
  lineAccounts?: LineAccountWeight[];
  taxAccount?: AccountRef | null;
  /** EG-12: the tax the document used (its code, treatment and parts), kept on the tax line */
  taxStamp?: Partial<TransactionLine>;
  discountAccount?: AccountRef | null;
  retainageAccount?: AccountRef | null;
}

export interface BillTemplateParams {
  billNumber: string;
  vendorName: string;
  totalCents: number;
  taxCents?: number;
  discountCents?: number;
  retainageCents?: number;
  exchangeRate?: number;
  apAccount: AccountRef;
  expenseAccount: AccountRef;
  /** The expense account of each bill line; the cost is posted to them in proportion. */
  lineAccounts?: LineAccountWeight[];
  taxAccount?: AccountRef | null;
  /** EG-12: the tax the document used (its code, treatment and parts), kept on the tax line */
  taxStamp?: Partial<TransactionLine>;
  discountAccount?: AccountRef | null;
  retainageAccount?: AccountRef | null;
}

export interface PaymentTemplateParams {
  documentNumber: string;
  entityName: string;
  amountCents: number;
  exchangeRate?: number;
  cashAccount: AccountRef;
  offsetAccount: AccountRef;
  isReceipt: boolean; // true = customer payment (DR Cash, CR A/R), false = vendor payment (DR A/P, CR Cash)
  /** DIM-1: the paid document's lines, so the payment carries their labels in the same proportions */
  lineAccounts?: LineAccountWeight[];
}

export class TransactionTemplates {
  /**
   * Generates balanced double-entry lines for an Invoice.
   * Debits: A/R (net of retainage), Retainage Receivable, Sales Discounts.
   * Credits: Sales Revenue, Sales Tax Payable.
   */
  public static buildInvoiceLines(params: InvoiceTemplateParams): TransactionLine[] {
    const rate = params.exchangeRate || 1;
    const taxCents = params.taxCents || 0;
    const discountCents = params.discountCents || 0;
    const retainageCents = params.retainageCents || 0;
    const netArCents = params.totalCents - retainageCents;
    const grossRevenueCents = params.totalCents + discountCents - taxCents;

    const lines: TransactionLine[] = [
      {
        accountId: params.arAccount.id,
        accountName: params.arAccount.name,
        amountCents: netArCents, // Debit A/R
        description: `Accounts Receivable posting for Invoice ${params.invoiceNumber}`,
        exchangeRate: rate
      }
    ];

    if (retainageCents !== 0 && params.retainageAccount) {
      lines.push({
        accountId: params.retainageAccount.id,
        accountName: params.retainageAccount.name,
        amountCents: retainageCents, // Debit Retainage Receivable
        description: `Retainage withheld on Invoice ${params.invoiceNumber}`,
        exchangeRate: rate
      });
    }

    if (discountCents !== 0 && params.discountAccount) {
      lines.push({
        accountId: params.discountAccount.id,
        accountName: params.discountAccount.name,
        amountCents: discountCents, // Debit Sales Discounts
        description: `Sales discount applied on Invoice ${params.invoiceNumber}`,
        exchangeRate: rate
      });
    }

    for (const part of splitByAccount(grossRevenueCents, params.revenueAccount, params.lineAccounts)) {
      lines.push({
        accountId: part.account.id,
        accountName: part.account.name,
        amountCents: -part.amountCents, // Credit Sales Revenue
        description: `Sales Revenue for Invoice ${params.invoiceNumber} (${params.customerName})`,
        exchangeRate: rate,
        ...(part.dimensions ? { dimensions: part.dimensions } : {})
      });
    }

    if (taxCents !== 0 && params.taxAccount) {
      lines.push({
        accountId: params.taxAccount.id,
        accountName: params.taxAccount.name,
        amountCents: -taxCents, // Credit Tax Payable; negative tax reverses the leg
        description: `Sales tax collected on Invoice ${params.invoiceNumber}`,
        exchangeRate: rate,
        ...params.taxStamp
      });
    }

    return assertBalancedDocumentLines('invoice', spreadLabels(lines, params.lineAccounts));
  }

  /**
   * Generates balanced double-entry lines for a Bill.
   * Debits: Expense/COGS, Input Tax Asset.
   * Credits: A/P (net of retainage), Retainage Payable, Purchase Discounts.
   */
  public static buildBillLines(params: BillTemplateParams): TransactionLine[] {
    const rate = params.exchangeRate || 1;
    const taxCents = params.taxCents || 0;
    const discountCents = params.discountCents || 0;
    const retainageCents = params.retainageCents || 0;
    const netApCents = params.totalCents - retainageCents;
    const grossExpenseCents = params.totalCents + discountCents - taxCents;

    const lines: TransactionLine[] = splitByAccount(grossExpenseCents, params.expenseAccount, params.lineAccounts).map(part => ({
      accountId: part.account.id,
      accountName: part.account.name,
      amountCents: part.amountCents, // Debit Expense/COGS
      description: `Expense posting for Bill ${params.billNumber} (${params.vendorName})`,
      exchangeRate: rate,
      ...(part.dimensions ? { dimensions: part.dimensions } : {})
    }));

    if (taxCents !== 0 && params.taxAccount) {
      lines.push({
        accountId: params.taxAccount.id,
        accountName: params.taxAccount.name,
        amountCents: taxCents, // Debit Tax Asset / Recoverable Tax; negative tax reverses the leg
        description: `Input tax recoverable on Bill ${params.billNumber}`,
        exchangeRate: rate,
        ...params.taxStamp
      });
    }

    lines.push({
      accountId: params.apAccount.id,
      accountName: params.apAccount.name,
      amountCents: -netApCents, // Credit A/P
      description: `Accounts Payable posting for Bill ${params.billNumber}`,
      exchangeRate: rate
    });

    if (retainageCents !== 0 && params.retainageAccount) {
      lines.push({
        accountId: params.retainageAccount.id,
        accountName: params.retainageAccount.name,
        amountCents: -retainageCents, // Credit Retainage Payable
        description: `Retainage withheld on Bill ${params.billNumber}`,
        exchangeRate: rate
      });
    }

    if (discountCents !== 0 && params.discountAccount) {
      lines.push({
        accountId: params.discountAccount.id,
        accountName: params.discountAccount.name,
        amountCents: -discountCents, // Credit Purchase Discounts
        description: `Purchase discount earned on Bill ${params.billNumber}`,
        exchangeRate: rate
      });
    }

    return assertBalancedDocumentLines('bill', spreadLabels(lines, params.lineAccounts));
  }

  /**
   * Generates exact reversal lines for a prior transaction.
   */
  public static buildReversalLines(originalLines: TransactionLine[], txDescription: string): TransactionLine[] {
    return (originalLines || []).map((l) => ({
      ...l,
      amountCents: -l.amountCents,
      // #654: stored home amounts turn round too, so the reversal undoes exactly what was posted (no re-conversion)
      ...(Number.isSafeInteger(l.baseAmountCents) ? { baseAmountCents: -(l.baseAmountCents as number) } : {}),
      description: `Reversal: ${l.description || txDescription}`
    }));
  }

  /**
   * Generates balanced double-entry lines for a Payment (Receipt or Outflow).
   */
  public static buildPaymentLines(params: PaymentTemplateParams): TransactionLine[] {
    const rate = params.exchangeRate || 1;
    const amount = params.amountCents;

    if (params.isReceipt) {
      // DR Cash, CR offset (e.g. A/R)
      return spreadLabels([
        {
          accountId: params.cashAccount.id,
          accountName: params.cashAccount.name,
          amountCents: amount, // Debit
          description: `Cash collection for Invoice ${params.documentNumber}`,
          exchangeRate: rate
        },
        {
          accountId: params.offsetAccount.id,
          accountName: params.offsetAccount.name,
          amountCents: -amount, // Credit
          description: `A/R clearance for Invoice ${params.documentNumber}`,
          exchangeRate: rate
        }
      ], params.lineAccounts);
    } else {
      // DR offset (e.g. A/P), CR Cash
      return spreadLabels([
        {
          accountId: params.offsetAccount.id,
          accountName: params.offsetAccount.name,
          amountCents: amount, // Debit
          description: `Accounts Payable clearance for Bill ${params.documentNumber}`,
          exchangeRate: rate
        },
        {
          accountId: params.cashAccount.id,
          accountName: params.cashAccount.name,
          amountCents: -amount, // Credit
          description: `Cash payment for Bill ${params.documentNumber}`,
          exchangeRate: rate
        }
      ], params.lineAccounts);
    }
  }
}
