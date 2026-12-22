import { TransactionLine } from '../../types';
import { allocateCents as allocateMinorUnits } from '../../lib/Allocation';

export interface AccountRef {
  id: string;
  name: string;
}

export interface LineAccountWeight {
  account: AccountRef;
  weightCents: number;
  dimensions?: Record<string, string>;
}

export const labelKey = (dimensions?: Record<string, string>) =>
  dimensions && Object.keys(dimensions).length > 0 ? JSON.stringify(Object.entries(dimensions).sort(([a], [b]) => a.localeCompare(b))) : '';

export function allocateCents(totalCents: number, weights: number[]): number[] {
  if (!Number.isSafeInteger(totalCents)) throw new Error('allocateCents: totalCents must be a safe integer.');
  const usable = weights.map(w => (Number.isFinite(w) && w > 0 ? w : 0));
  return usable.some(w => w > 0) ? allocateMinorUnits(totalCents, usable) : usable.map((_, i) => (i === 0 ? totalCents : 0));
}

function splitByAccount(totalCents: number, fallback: AccountRef, lineAccounts: LineAccountWeight[] | undefined): Array<{ account: AccountRef; amountCents: number; dimensions?: Record<string, string> }> {
  if (!lineAccounts || lineAccounts.length === 0) return [{ account: fallback, amountCents: totalCents }];
  const parts = allocateCents(totalCents, lineAccounts.map(l => l.weightCents));
  const byAccount = new Map<string, { account: AccountRef; amountCents: number; dimensions?: Record<string, string> }>();
  lineAccounts.forEach((l, i) => {
    const key = `${l.account.id}|${labelKey(l.dimensions)}`;
    const entry = byAccount.get(key) || { account: l.account, amountCents: 0, ...(labelKey(l.dimensions) ? { dimensions: { ...l.dimensions } } : {}) };
    entry.amountCents += parts[i];
    byAccount.set(key, entry);
  });
  return [...byAccount.values()].filter(e => e.amountCents !== 0);
}


function assertBalancedDocumentLines(kind: 'invoice' | 'bill', lines: TransactionLine[]): TransactionLine[] {
  const total = lines.reduce((sum, line) => sum + Number(line.amountCents || 0), 0);
  if (!Number.isSafeInteger(total) || total !== 0) {
    throw new Error(`build${kind === 'invoice' ? 'Invoice' : 'Bill'}Lines produced an unbalanced entry (${total} minor units).`);
  }
  return lines;
}

export function spreadLabels(lines: TransactionLine[], lineAccounts: LineAccountWeight[] | undefined): TransactionLine[] {
  if (!lineAccounts || !lineAccounts.some(l => labelKey(l.dimensions))) return lines;
  const groups = new Map<string, { dimensions?: Record<string, string>; weight: number }>();
  for (const l of lineAccounts) {
    const key = labelKey(l.dimensions);
    const g = groups.get(key) || { ...(key ? { dimensions: { ...l.dimensions } } : {}), weight: 0 };
    g.weight += Math.max(0, l.weightCents);
    groups.set(key, g);
  }
  const list = [...groups.values()].filter(g => g.weight > 0);
  if (list.length === 0) return lines;
  const ownAccounts = new Set(lineAccounts.map(l => l.account.id));
  const isLabelled = (l: TransactionLine) => Object.keys((l as { dimensions?: Record<string, string> }).dimensions || {}).length > 0;
  const toSpread = lines.filter(l => !ownAccounts.has(l.accountId) && !isLabelled(l));
  if (toSpread.length === 0) return lines;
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
    const parts = allocateCents(line.amountCents, list.map(g => g.weight));
    list.forEach((g, i) => {
      if (parts[i] === 0) return;
      sliceSum.set(labelKey(g.dimensions), sliceSum.get(labelKey(g.dimensions))! + parts[i]);
      out.push({ ...line, amountCents: parts[i], ...(g.dimensions ? { dimensions: { ...g.dimensions } } : {}) } as TransactionLine);
    });
  }
  const balancingParts = list.map(g => -(sliceSum.get(labelKey(g.dimensions)) || 0));
  if (balancingParts.reduce((a, b) => a + b, 0) !== balancer.amountCents) {
    allocateCents(balancer.amountCents, list.map(g => g.weight)).forEach((c, i) => { if (c) out.push({ ...balancer, amountCents: c, ...(list[i].dimensions ? { dimensions: { ...list[i].dimensions } } : {}) } as TransactionLine); });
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
  lineAccounts?: LineAccountWeight[];
  taxAccount?: AccountRef | null;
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
  lineAccounts?: LineAccountWeight[];
  taxAccount?: AccountRef | null;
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
  isReceipt: boolean;
  lineAccounts?: LineAccountWeight[];
}

export class TransactionTemplates {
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

  public static buildReversalLines(originalLines: TransactionLine[], txDescription: string): TransactionLine[] {
    return (originalLines || []).map((l) => ({
      ...l,
      amountCents: -l.amountCents,
      ...(Number.isSafeInteger(l.baseAmountCents) ? { baseAmountCents: -(l.baseAmountCents as number) } : {}),
      description: `Reversal: ${l.description || txDescription}`
    }));
  }

  public static buildPaymentLines(params: PaymentTemplateParams): TransactionLine[] {
    const rate = params.exchangeRate || 1;
    const amount = params.amountCents;

    if (params.isReceipt) {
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
