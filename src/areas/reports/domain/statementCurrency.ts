/**
 * F-4: a customer's statement in the customer's own currency.
 *
 * Each row stays true to its own document:
 *   - a document (invoice, payment or credit note) already in the customer's currency keeps its
 *     own amount and needs no rate;
 *   - any other document converts at a rate on its own date (the document date for an invoice or
 *     credit note; the payment date for a payment). A document in another foreign currency uses
 *     its own stored home rate divided by the customer-currency rate.
 *   - the customer-currency rate is the latest rate the workspace itself recorded for that
 *     currency on or before that date (`rateOn`), never a live or guessed rate.
 *
 * When a needed rate is missing the whole statement stays in the books' currency and the caller is
 * told which date is missing. Nothing is converted at a guessed rate and no partial mix of
 * currencies is returned. A customer with no currency of its own, or the books' currency, gets
 * the unchanged home-currency statement.
 */
import { currencyCode } from '../../../lib/currencyDefaults';
import { rateOn } from '../../../lib/exchangeRates';

export interface StatementCurrencyRateSource {
  currency?: string;
  exchangeRate?: number;
  date?: string;
  issueDate?: string;
}

export interface StatementMissingRate {
  currency: string;
  date: string;
}

interface ConvertibleDocument {
  currency?: string;
  exchangeRate?: number;
  date?: string;
  issueDate?: string;
}

export type StatementCurrencyConversion<I, B, P, C> =
  | { ok: true; currency: string; invoices: I[]; bills: B[]; payments: P[]; credits: C[] }
  | { ok: false; currency: string; requestedCurrency: string; missingRates: StatementMissingRate[] };

/**
 * The documents the statement reads, with each foreign amount's `exchangeRate` rewritten to
 * "customer currency per document currency" so the one `computeStatement` converts them into the
 * customer's currency. Copies only: the stored documents are never changed.
 */
export function convertStatementDocuments<I extends ConvertibleDocument, B extends ConvertibleDocument, P extends ConvertibleDocument, C extends ConvertibleDocument>(
  documents: { invoices: I[]; bills: B[]; payments: P[]; credits: C[] },
  options: { homeCurrency: string; customerCurrency?: string | null; rateSources: StatementCurrencyRateSource[] },
): StatementCurrencyConversion<I, B, P, C> {
  const home = currencyCode(options.homeCurrency);
  const target = currencyCode(options.customerCurrency);
  if (!target || !home || target === home) {
    return {
      ok: true,
      currency: home || target || options.homeCurrency,
      invoices: documents.invoices,
      bills: documents.bills,
      payments: documents.payments,
      credits: documents.credits,
    };
  }

  // rate history compares the currency code exactly as stored, so normalise it once here
  const sources = options.rateSources.map(doc => ({
    currency: currencyCode(doc.currency),
    exchangeRate: doc.exchangeRate,
    date: String(doc.date || doc.issueDate || '').slice(0, 10),
  }));
  const missing = new Map<string, StatementMissingRate>();

  const convert = <T extends ConvertibleDocument>(doc: T): T => {
    const source = currencyCode(doc.currency) || home;
    if (source === target) return doc;
    const date = String(doc.date || doc.issueDate || '').slice(0, 10);
    const onDate = date ? rateOn(target, date, sources) : null;
    const homePerTarget = onDate?.rate;
    const homePerSource = source === home ? 1 : (typeof doc.exchangeRate === 'number' && doc.exchangeRate > 0 ? doc.exchangeRate : null);
    if (!homePerTarget || homePerTarget <= 0 || !homePerSource || homePerSource <= 0) {
      missing.set(`${source}|${date}`, { currency: source, date });
      return doc;
    }
    // computeStatement reads exchangeRate as "statement currency per document currency"
    return { ...doc, exchangeRate: homePerSource / homePerTarget };
  };

  const invoices = documents.invoices.map(convert);
  const bills = documents.bills.map(convert);
  const payments = documents.payments.map(convert);
  const credits = documents.credits.map(convert);
  if (missing.size > 0) {
    return {
      ok: false,
      currency: home,
      requestedCurrency: target,
      missingRates: [...missing.values()].sort((a, b) => a.date.localeCompare(b.date) || a.currency.localeCompare(b.currency)),
    };
  }
  return { ok: true, currency: target, invoices, bills, payments, credits };
}

