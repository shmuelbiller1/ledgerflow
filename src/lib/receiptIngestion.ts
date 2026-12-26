import { ChartAccount, Transaction, TransactionLine } from '../types';
import { MatchingEngine } from './MatchingEngine';
import { matchDeepLabel, decomposeHierarchicalLabel, setLineDimension, storedLineDimension } from './dimensionUtils';
import { isPurchaseTaxAccount, resolveAccountRole } from './accountUtils';
import { chosenKind } from '../areas/accounting/domain/accountKind';
import { formatMoney } from './moneyFormat';
import { currencyDigits } from './currencyMinorUnits';
import { shellWords } from '../locales/areas/shell-words';
import { importShared } from '../locales/areas/import-shared';

export interface ReceiptLineItem {
  description: string;
  amountCents: number;
  category?: string;
  quantity?: number;
  unitPriceCents?: number;
  tags?: string[];
}

export interface ParsedReceiptData {
  vendorName?: string;
  documentNumber?: string;
  date?: string;
  currency?: string;
  totalMinor?: number;
  totalAmountCents: number;
  taxAmountCents?: number;
  tipAmountCents?: number;
  discountAmountCents?: number;
  serviceChargeAmountCents?: number;
  roundingAdjustmentCents?: number;
  categorySuggestion?: string;
  needsReview?: string[];
  status?: string;
  confidence?: number;
  lines?: ReceiptLineItem[];
}

const RECEIPT_AMOUNTS = ['totalAmountCents', 'taxAmountCents', 'tipAmountCents', 'discountAmountCents', 'serviceChargeAmountCents', 'roundingAdjustmentCents'] as const;

/**
 * A receipt as the reader answers it, with every amount in the minor units of the receipt's own currency. The reader
 * writes major units x 100 whatever the currency (`legacyCents`, server/services/receiptOcr.ts), so ¥1,000 arrives as
 * 100000. A receipt that names no currency is in `booksCurrency`. The caller compares `currency` with the books' (or the
 * entry's) before it posts: an amount in another currency is never booked as if it were the books' money.
 */
export function receiptInOwnUnits<T extends Partial<ParsedReceiptData>>(read: T, booksCurrency: string): T & { currency: string } {
  const currency = (read.currency || booksCurrency).trim().toUpperCase();
  const scale = 10 ** currencyDigits(currency);
  const minor = (value: number) => Math.round(value * scale / 100);
  const out = { ...read, currency } as T & { currency: string };
  for (const field of RECEIPT_AMOUNTS) if (typeof read[field] === 'number') (out as Record<string, unknown>)[field] = minor(read[field] as number);
  if (read.lines) {
    out.lines = read.lines.map(line => ({
      ...line, ...(typeof line.amountCents === 'number' ? { amountCents: minor(line.amountCents) } : {}),
      ...(typeof line.unitPriceCents === 'number' ? { unitPriceCents: minor(line.unitPriceCents) } : {}),
    }));
  }
  return out;
}

/** A scanned receipt as it is checked and recorded: the total is never negative, and an amount it does not show is 0. */
export function receiptToRecord(read: Partial<ParsedReceiptData> & { category?: string }, vendorName: string): ParsedReceiptData {
  return {
    vendorName, date: read.date, currency: read.currency,
    totalAmountCents: Math.abs(read.totalAmountCents ?? 0),
    taxAmountCents: read.taxAmountCents || 0,
    tipAmountCents: read.tipAmountCents || 0,
    discountAmountCents: read.discountAmountCents || 0,
    serviceChargeAmountCents: read.serviceChargeAmountCents || 0,
    roundingAdjustmentCents: read.roundingAdjustmentCents || 0,
    categorySuggestion: read.category || read.categorySuggestion,
    lines: read.lines || [],
  };
}

export const receiptInOtherCurrency = (receipt: string, books: string) =>
  shellWords.t('receiptIngestion.receiptAmountHereKeptEnter', { receipt, books });

/**
 * Computes the canonical expected total cents for a receipt:
 * expectedTotal = sum(lines) - discount + serviceCharge + tax + tip + rounding
 */
export function computeExpectedTotalCents(d: ParsedReceiptData): number {
  const itemsSum = (d.lines || []).reduce((acc, l) => acc + (l.amountCents || 0), 0);
  const discountCents = d.discountAmountCents || 0;
  const serviceChargeCents = d.serviceChargeAmountCents || 0;
  const taxCents = d.taxAmountCents || 0;
  const tipCents = d.tipAmountCents || 0;
  const roundingCents = d.roundingAdjustmentCents || 0;

  return itemsSum - discountCents + serviceChargeCents + taxCents + tipCents + roundingCents;
}

/**
 * Derives the pre-tax item expense amount for unitemized fallback receipts:
 * items = total - tax - tip - serviceCharge + discount - rounding
 */
export function computeFallbackItemExpenseCents(d: ParsedReceiptData): number {
  const totalCents = d.totalAmountCents || 0;
  const discountCents = d.discountAmountCents || 0;
  const serviceChargeCents = d.serviceChargeAmountCents || 0;
  const taxCents = d.taxAmountCents || 0;
  const tipCents = d.tipAmountCents || 0;
  const roundingCents = d.roundingAdjustmentCents || 0;

  return totalCents - taxCents - tipCents - serviceChargeCents + discountCents - roundingCents;
}

/**
 * Detects whether a receipt line item description is an aggregate / summary row
 * (e.g. SUBTOTAL, TAX, TOTAL, TIP, PAYMENT) rather than a purchasable item.
 */
export function isReceiptAggregateRow(description: string): boolean {
  if (!description || typeof description !== 'string') return false;
  const d = description.toLowerCase().trim();
  
  const exactKeywords = [
    'subtotal', 'sub total', 'sub-total',
    'tax', 'sales tax', 'tax total', 'hst', 'gst', 'pst', 'vat',
    'tip', 'gratuity',
    'total', 'grand total', 'amount due', 'balance due', 'total due',
    'change', 'change due',
    'payment', 'cash', 'visa', 'mastercard', 'amex', 'debit', 'credit card'
  ];

  if (exactKeywords.includes(d)) return true;

  // Regex check for words like "subtotal: $18.48", "tax: 1.52", "total due $20.00"
  if (/^(subtotal|sub\s*total|tax|sales\s*tax|tax\s*total|hst|gst|pst|vat|tip|gratuity|total|grand\s*total|amount\s*due|balance\s*due|total\s*due|change|payment)\b/i.test(d)) {
    return true;
  }
  // Standalone single word checks with trailing punctuation/symbols
  if (/^(subtotal|tax|tip|total|change|payment)[:\s$\d.,]*$/i.test(d)) {
    return true;
  }

  return false;
}

/**
 * Validates a parsed receipt payload for mathematical consistency, absence of summary rows,
 * and individual line item arithmetic integrity.
 * 
 * Rejects payloads containing:
 * 1. Non-finite or negative total, tax, tip, or line amounts.
 * 2. SUBTOTAL/TAX/TOTAL/CHANGE summary rows in `lines`.
 * 3. Individual line items whose quantity × unitPriceCents deviates from amountCents.
 * 4. Overall reconciliation mismatch between item sum + tax + tip and totalAmountCents.
 */
export function validateReceiptPayload(data: ParsedReceiptData): { valid: boolean; error?: string } {
  if (!data) {
    return { valid: false, error: shellWords.t('receiptIngestion.receiptDataNullEmpty') };
  }

  const totalCents = data.totalAmountCents;
  if (typeof totalCents !== 'number' || !Number.isFinite(totalCents) || !Number.isInteger(totalCents) || totalCents < 0) {
    return {
      valid: false,
      error: shellWords.t('receiptIngestion.invalidReceiptTotalAmountMust', { total: totalCents })
    };
  }

  // Money is quoted in the receipt's own currency: 1,000 minor units is $10.00 but ¥1,000 or KWD 1.000.
  const currency = data.currency;
  const money = (minor: number) => formatMoney(minor, currency);

  const taxCents = data.taxAmountCents ?? 0;
  if (typeof taxCents !== 'number' || !Number.isFinite(taxCents) || !Number.isInteger(taxCents) || taxCents < 0) {
    return {
      valid: false,
      error: shellWords.t('receiptIngestion.invalidReceiptTaxAmountMust', { tax: taxCents })
    };
  }

  const tipCents = data.tipAmountCents ?? 0;
  if (typeof tipCents !== 'number' || !Number.isFinite(tipCents) || !Number.isInteger(tipCents) || tipCents < 0) {
    return {
      valid: false,
      error: shellWords.t('receiptIngestion.invalidReceiptTipAmountMust', { tip: tipCents })
    };
  }

  const discountCents = data.discountAmountCents ?? 0;
  if (typeof discountCents !== 'number' || !Number.isFinite(discountCents) || !Number.isInteger(discountCents) || discountCents < 0) {
    return {
      valid: false,
      error: shellWords.t('receiptIngestion.invalidReceiptDiscountAmountMust', { discount: discountCents })
    };
  }

  const serviceChargeCents = data.serviceChargeAmountCents ?? 0;
  if (typeof serviceChargeCents !== 'number' || !Number.isFinite(serviceChargeCents) || !Number.isInteger(serviceChargeCents) || serviceChargeCents < 0) {
    return {
      valid: false,
      error: shellWords.t('receiptIngestion.invalidReceiptServiceChargeAmount', { serviceCharge: serviceChargeCents })
    };
  }

  const roundingCents = data.roundingAdjustmentCents ?? 0;
  if (typeof roundingCents !== 'number' || !Number.isFinite(roundingCents) || !Number.isInteger(roundingCents)) {
    return {
      valid: false,
      error: shellWords.t('receiptIngestion.invalidReceiptRoundingAdjustmentAmount', { rounding: roundingCents })
    };
  }

  const lines = data.lines || [];

  // 1. Detect summary rows and enforce per-item quantity / unit-price arithmetic
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const desc = line.description?.trim() || '';

    if (!desc) {
      return {
        valid: false,
        error: shellWords.t('receiptIngestion.receiptRejectedLineItemHas', { i: i + 1 })
      };
    }

    if (isReceiptAggregateRow(desc)) {
      return {
        valid: false,
        error: importShared.t('receiptIngestion.receiptRejectedLineItemsContain', { desc })
      };
    }

    if (typeof line.amountCents !== 'number' || !Number.isFinite(line.amountCents) || !Number.isInteger(line.amountCents) || line.amountCents < 0) {
      return {
        valid: false,
        error: importShared.t('receiptIngestion.receiptRejectedLineItemHas2', { desc, amount: line.amountCents })
      };
    }

    if (line.quantity !== undefined && line.quantity !== null) {
      if (typeof line.quantity !== 'number' || !Number.isFinite(line.quantity) || line.quantity <= 0) {
        return {
          valid: false,
          error: importShared.t('receiptIngestion.receiptRejectedLineItemHas3', { desc, quantity: line.quantity })
        };
      }
    }

    if (line.unitPriceCents !== undefined && line.unitPriceCents !== null) {
      if (typeof line.unitPriceCents !== 'number' || !Number.isFinite(line.unitPriceCents) || !Number.isInteger(line.unitPriceCents) || line.unitPriceCents < 0) {
        return {
          valid: false,
          error: importShared.t('receiptIngestion.receiptRejectedLineItemHas4', { desc, unitPrice: line.unitPriceCents })
        };
      }
    }

    // If both quantity and unitPriceCents are specified, check internal arithmetic consistency
    if (line.quantity !== undefined && line.quantity !== null && line.quantity > 0 &&
        line.unitPriceCents !== undefined && line.unitPriceCents !== null && line.unitPriceCents >= 0) {
      const calculatedAmount = Math.round(line.quantity * line.unitPriceCents);
      // Allow up to 2 cents rounding discrepancy for fractional item tax/unit calculations
      if (Math.abs(calculatedAmount - line.amountCents) > 2) {
        return {
          valid: false,
          error: importShared.t('receiptIngestion.receiptItemArithmeticMismatchQuantity', { desc, quantity: line.quantity, amount: money(line.unitPriceCents), amount2: money(calculatedAmount), amount3: money(line.amountCents) })
        };
      }
    }
  }

  // 2. Enforce complete economic equation using canonical calculation helper
  if (lines.length > 0) {
    const expectedSum = computeExpectedTotalCents(data);
    const itemsSum = lines.reduce((acc, l) => acc + (l.amountCents || 0), 0);

    if (Math.abs(expectedSum - totalCents) > 1) {
      return {
        valid: false,
        error: shellWords.t('receiptIngestion.receiptReconciliationMismatchItemsSum', { amount: money(itemsSum), amount2: money(discountCents), amount3: money(serviceChargeCents), amount4: money(taxCents + tipCents), amount5: money(roundingCents), amount6: money(expectedSum), amount7: money(totalCents) })
      };
    }
  }

  return { valid: true };
}

/**
 * Checks if a chart account is active and not archived.
 */
export function isAccountActiveAndAvailable(a: ChartAccount | undefined | null): boolean {
  if (!a) return false;
  if ((a as typeof a & { archived?: boolean }).archived === true || (a as typeof a & { isArchived?: boolean }).isArchived === true) return false;
  if (a.isActive === false) return false;
  return true;
}

/**
 * Resolves an account from the chart of accounts using deep hierarchical matching.
 * Guarantees that accountName and accountId are completely synchronized, never leaving
 * accountName set to an unmapped string while accountId points elsewhere.
 * Skips accounts where archived === true || isActive === false, falling through
 * to Manual Review with the original category preserved in dimensions.
 */
export function resolveDeepAccount(
  categoryCandidate: string,
  accounts: ChartAccount[],
  fallbackReviewAccount?: ChartAccount
): { accountId: string; accountName: string; isFallback?: boolean } {
  const activeAccounts = accounts.filter(isAccountActiveAndAvailable);
  const fallback = (fallbackReviewAccount && isAccountActiveAndAvailable(fallbackReviewAccount) ? fallbackReviewAccount : undefined) ||
    activeAccounts.find(a =>
      a.name === 'Manual Review' ||
      a.name === 'Uncategorized Expense' ||
      a.name === 'Suspense' ||
      a.name === 'Review Required'
    ) ||
    activeAccounts.find(a => resolveAccountRole(a) === 'expense' || a.type === 'expense') ||
    activeAccounts[0];

  if (!categoryCandidate) {
    return {
      accountId: fallback ? fallback.id : '',
      accountName: fallback ? fallback.name : 'Manual Review',
      isFallback: true
    };
  }

  // Exact full name match first (only active accounts)
  let matched = activeAccounts.find(a => a.name.toLowerCase() === categoryCandidate.toLowerCase());

  // Check from most specific leaf segment up to root
  if (!matched) {
    const { segments } = decomposeHierarchicalLabel(categoryCandidate);
    const reversedSegments = [...segments].reverse();
    for (const segment of reversedSegments) {
      matched = activeAccounts.find(a =>
        a.name.toLowerCase() === segment.toLowerCase() ||
        matchDeepLabel(a.name, segment, true) ||
        (a.category && matchDeepLabel(a.category, segment, true))
      );
      if (matched) break;
    }
  }

  // If still not matched, try matching full path with matchDeepLabel
  if (!matched) {
    matched = activeAccounts.find(a =>
      matchDeepLabel(a.name, categoryCandidate, true) ||
      (a.category && matchDeepLabel(a.category, categoryCandidate, true))
    );
  }

  const finalAccount = matched || fallback;
  const isFallback = !matched;
  return {
    accountId: finalAccount ? finalAccount.id : '',
    accountName: finalAccount ? finalAccount.name : 'Manual Review',
    isFallback
  };
}

/**
 * Maps receipt line items to multi-dimensional coordinate lines.
 * Per-line execution of MatchingEngine + deep labeling coordinates (category, location, world, class).
 * Appends separate tax and tip lines mapped to appropriate accounts.
 */
export function mapReceiptToCoordinates(
  data: ParsedReceiptData,
  accounts: ChartAccount[],
  matchingEngine?: MatchingEngine,
  headerDimensions?: { world?: string; class?: string; project?: string },
  /** the tax cannot be claimed back: it goes where the largest line of the receipt goes (src/lib/tax/purchaseTax.ts) */
  taxIsCost = false
): TransactionLine[] {
  const lines = data.lines || [];
  const vendorName = (data.vendorName || '').trim();

  const fallbackReviewAccount = accounts.find(a =>
    a.name === 'Manual Review' ||
    a.name === 'Uncategorized Expense' ||
    a.name === 'Suspense' ||
    a.name === 'Review Required'
  ) || accounts.find(a => resolveAccountRole(a) === 'expense' || a.type === 'expense') || accounts[0];

  const processedLines: TransactionLine[] = [];

  for (const rawLine of lines) {
    const desc = rawLine.description || 'Item';
    const amountCents = rawLine.amountCents || 0;

    // Per-line category resolution via MatchingEngine
    const engineMatch = matchingEngine?.resolveCategory(desc);

    // Determine category candidate
    const categoryCandidate = rawLine.category || engineMatch?.accountName || data.categorySuggestion || '';

    // Synchronized account resolution
    const { accountId, accountName } = resolveDeepAccount(categoryCandidate, accounts, fallbackReviewAccount);

    let line: TransactionLine = {
      accountId,
      accountName,
      amountCents,
      description: desc,
      quantity: rawLine.quantity,
      unitPriceCents: rawLine.unitPriceCents,
      tags: [...(rawLine.tags || []), ...(engineMatch?.tags || [])],
      dimensions: { ...(engineMatch?.dimensions || {}) }
    };

    // Determine deep hierarchical category path
    // If account fell through to Manual Review, ensure original category candidate is preserved in dimensions
    const categoryPath = (rawLine.category && (rawLine.category.includes('/') || rawLine.category.includes('>') || rawLine.category.includes(':')))
      ? rawLine.category
      : (categoryCandidate && (accountName === 'Manual Review' || accountName === 'Uncategorized Expense' || accountName === 'Suspense' || accountName === 'Review Required')
          ? categoryCandidate
          : (engineMatch?.dimensions?.category || rawLine.category || categoryCandidate || accountName));

    // Coordinate 1: Category (hierarchical path e.g. Groceries/Dairy/Milk)
    line = setLineDimension(line, 'category', categoryPath);

    // Coordinate 2: Location (the merchant)
    if (vendorName) {
      line = setLineDimension(line, 'location', vendorName);
    }

    processedLines.push(line);
  }

  // If no item lines were extracted, provide single expense line
  if (processedLines.length === 0 && data.totalAmountCents > 0) {
    const defaultAmount = computeFallbackItemExpenseCents(data);
    const { accountId, accountName } = resolveDeepAccount(data.categorySuggestion || '', accounts, fallbackReviewAccount);

    let defaultLine: TransactionLine = {
      accountId,
      accountName,
      amountCents: defaultAmount,
      description: vendorName || 'Receipt Expense',
      dimensions: {}
    };
    if (data.categorySuggestion) {
      defaultLine = setLineDimension(defaultLine, 'category', data.categorySuggestion);
    }
    if (vendorName) {
      defaultLine = setLineDimension(defaultLine, 'location', vendorName);
    }
    processedLines.push(defaultLine);
  }

  // Tax Line: Post as dedicated line to Tax account
  const taxCents = data.taxAmountCents || 0;
  if (taxCents > 0) {
    const largest = taxIsCost ? processedLines.reduce<TransactionLine | undefined>((best, line) => (!best || line.amountCents > best.amountCents ? line : best), undefined) : undefined;
    const taxAccount = (largest && accounts.find(a => a.id === largest.accountId)) || accounts.find(a =>
      a.role === 'tax' ||
      (resolveAccountRole(a) as string) === 'tax' ||
      (a.type !== 'asset' && isPurchaseTaxAccount({ ...a, name: `${a.name} ${a.category || ''}` }))
    ) || accounts.find(a => !chosenKind(a) && a.name.toLowerCase().includes('tax')) || fallbackReviewAccount;

    let taxLine: TransactionLine = {
      accountId: taxAccount ? taxAccount.id : '',
      accountName: taxAccount ? taxAccount.name : 'Sales Tax Expense',
      amountCents: taxCents,
      description: 'Sales Tax',
      tags: ['tax', 'sales-tax']
    };
    // tax that cannot be claimed is part of what was bought, so it reads as that
    taxLine = setLineDimension(taxLine, 'category', largest?.dimensions?.category || 'Taxes');
    if (vendorName) {
      taxLine = setLineDimension(taxLine, 'location', vendorName);
    }
    processedLines.push(taxLine);
  }

  // Tip Line: Post as dedicated line if present
  const tipCents = data.tipAmountCents || 0;
  if (tipCents > 0) {
    const tipAccount = accounts.find(a =>
      a.name.toLowerCase().includes('tip') ||
      a.name.toLowerCase().includes('meals') ||
      (a.category && a.category.toLowerCase().includes('meals'))
    ) || fallbackReviewAccount;

    let tipLine: TransactionLine = {
      accountId: tipAccount ? tipAccount.id : '',
      accountName: tipAccount ? tipAccount.name : 'Tips & Gratuities',
      amountCents: tipCents,
      description: 'Tip / Gratuity',
      tags: ['tip']
    };
    tipLine = setLineDimension(tipLine, 'category', 'Meals/Tips');
    if (vendorName) {
      tipLine = setLineDimension(tipLine, 'location', vendorName);
    }
    processedLines.push(tipLine);
  }

  // Discount Line: Post as dedicated contra line if present
  const discountCents = data.discountAmountCents || 0;
  if (discountCents > 0) {
    const discountAccount = accounts.find(a =>
      a.name.toLowerCase().includes('discount') ||
      a.name.toLowerCase().includes('coupon') ||
      (a.category && a.category.toLowerCase().includes('discount'))
    ) || fallbackReviewAccount;

    let discountLine: TransactionLine = {
      accountId: discountAccount ? discountAccount.id : '',
      accountName: discountAccount ? discountAccount.name : 'Discounts & Savings',
      amountCents: -discountCents,
      description: 'Discount / Coupon Savings',
      tags: ['discount', 'savings']
    };
    discountLine = setLineDimension(discountLine, 'category', 'Discounts/Savings');
    if (vendorName) {
      discountLine = setLineDimension(discountLine, 'location', vendorName);
    }
    processedLines.push(discountLine);
  }

  // Service Charge Line: Post as dedicated line if present
  const serviceChargeCents = data.serviceChargeAmountCents || 0;
  if (serviceChargeCents > 0) {
    const serviceAccount = accounts.find(a =>
      a.name.toLowerCase().includes('service') ||
      a.name.toLowerCase().includes('fee') ||
      (a.category && a.category.toLowerCase().includes('fee'))
    ) || fallbackReviewAccount;

    let serviceLine: TransactionLine = {
      accountId: serviceAccount ? serviceAccount.id : '',
      accountName: serviceAccount ? serviceAccount.name : 'Service Fees & Charges',
      amountCents: serviceChargeCents,
      description: 'Service Charge / Fee',
      tags: ['service-charge', 'fee']
    };
    serviceLine = setLineDimension(serviceLine, 'category', 'Fees/Service Charges');
    if (vendorName) {
      serviceLine = setLineDimension(serviceLine, 'location', vendorName);
    }
    processedLines.push(serviceLine);
  }

  // Rounding Line: Post as dedicated variance line if non-zero
  const roundingCents = data.roundingAdjustmentCents || 0;
  if (roundingCents !== 0) {
    const roundingAccount = accounts.find(a =>
      a.name.toLowerCase().includes('round') ||
      a.name.toLowerCase().includes('variance')
    ) || fallbackReviewAccount;

    let roundingLine: TransactionLine = {
      accountId: roundingAccount ? roundingAccount.id : '',
      accountName: roundingAccount ? roundingAccount.name : 'Rounding Adjustment',
      amountCents: roundingCents,
      description: 'Cash Rounding Adjustment',
      tags: ['rounding']
    };
    roundingLine = setLineDimension(roundingLine, 'category', 'Adjustments/Rounding');
    if (vendorName) {
      roundingLine = setLineDimension(roundingLine, 'location', vendorName);
    }
    processedLines.push(roundingLine);
  }

  // Coordinates 3, 4, 5: every line carries them, also tax, tip, discount, service charge and rounding
  const shared = (['world', 'class', 'project'] as const).flatMap(id => (headerDimensions?.[id] ? [[id, headerDimensions[id]] as const] : []));
  return processedLines.map(line => shared.reduce((labelled, [id, value]) => setLineDimension(labelled, id, value), line));
}

/**
 * Builds a complete, balanced double-entry transaction from a receipt payload.
 * Validates the payload, maps debit lines with full coordinates, and balances with the
 * cash / settlement credit line for the exact amount paid.
 */
export function buildBalancedReceiptTransaction(
  data: ParsedReceiptData,
  accounts: ChartAccount[],
  matchingEngine?: MatchingEngine,
  headerDimensions?: { world?: string; class?: string; project?: string },
  /** the tax cannot be claimed back: it goes where the largest line of the receipt goes (src/lib/tax/purchaseTax.ts) */
  taxIsCost = false
): {
  description: string;
  totalAmountCents: number;
  taxAmountCents: number;
  tipAmountCents: number;
  date?: string;
  lines: TransactionLine[];
} {
  const validation = validateReceiptPayload(data);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  const debitLines = mapReceiptToCoordinates(data, accounts, matchingEngine, headerDimensions, taxIsCost);

  // Settlement credit line (Cash / Credit Card payment)
  const totalCents = data.totalAmountCents;
  const cashAccount = accounts.find(a => resolveAccountRole(a) === 'cash') ||
    accounts.find(a => a.type === 'asset') ||
    accounts[0];

  const creditLine: TransactionLine = {
    accountId: cashAccount ? cashAccount.id : '',
    accountName: cashAccount ? cashAccount.name : 'Operating Cash',
    amountCents: -totalCents,
    description: `Payment to ${data.vendorName || 'Vendor'}`
  };
  if (data.vendorName) {
    creditLine.location = data.vendorName;
    creditLine.dimensions = { location: data.vendorName };
  }

  return {
    description: data.vendorName || 'Receipt Entry',
    totalAmountCents: totalCents,
    taxAmountCents: data.taxAmountCents || 0,
    tipAmountCents: data.tipAmountCents || 0,
    date: data.date,
    lines: [...debitLines, creditLine]
  };
}

/** A receipt says nothing about which company bought: the entry it is put on does, when all of that entry is one company's. */
export function keepCompany(lines: TransactionLine[], entry: Pick<Transaction, 'lines'> | undefined, companyLabel: string | null): TransactionLine[] {
  if (!entry || !companyLabel) return lines;
  const companies = new Set((entry.lines || []).map(line => storedLineDimension(line, undefined, companyLabel)).filter((value): value is string => Boolean(value) && value !== 'Unassigned'));
  const [company] = companies;
  return companies.size === 1 ? lines.map(line => setLineDimension(line, companyLabel, company)) : lines;
}
