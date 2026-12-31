import { WORLD_CURRENCIES, currencyDigits } from './currencyMinorUnits';

/** What a Vault scan read from a file, as far as `buildScannedOcrText` (documentLibrary.ts) keeps it. */
export interface ScannedBill {
  vendorName?: string;
  number?: string;
  date?: string;
  currency: string;
  amountMinor: number;
  /** what the scan itself was not sure of */
  unclear: string[];
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const COMMON = new Set<string>(WORLD_CURRENCIES);

/** The part of the saved text that says what the scan was not sure of, or null when nothing a bill needs is unclear. */
export function scanDoubts(needsReview: readonly string[] | null | undefined): string | null {
  const kept = ['vendorName', 'date', 'total', 'confidence'].filter(field => needsReview?.includes(field));
  return kept.length ? `Check: ${kept.join(', ')}` : null;
}

/**
 * Reads back the text a scan was saved as: `Supplier · Number · Date · USD · 30.00 · $30.00 · lines…`. The currency is
 * written as its code and the total twice, plain and with its sign; only when those agree is this a scan with a clear
 * total. Anything else (an email's own text, a scan without a currency) is null, for the caller to read another way.
 */
export function readScannedText(text: string): ScannedBill | null {
  const parts = text.split(' · ').map(part => part.trim());
  for (let at = 0; at < parts.length; at++) {
    const currency = parts[at];
    if (!/^[A-Z]{3}$/.test(currency)) continue;
    const digits = currencyDigits(currency);
    const plain = new RegExp(digits ? `^\\d+\\.\\d{${digits}}$` : '^\\d+$');
    const total = parts.findIndex((part, i) => i > at && plain.test(part)
      && !/[-(]/.test(parts[i + 1] ?? '-') && (parts[i + 1] ?? '').replace(/[^\d.]/g, '') === part
      // a three-letter name (a supplier, say) is no currency: a rare one is printed with its code
      && (COMMON.has(currency) || digits !== 2 || parts[i + 1].includes(currency)));
    if (total < 0) continue;
    const date = at > 0 && ISO_DAY.test(parts[at - 1]) ? parts[at - 1] : undefined;
    const names = parts.slice(0, date ? at - 1 : at);
    const unclear = parts.map(part => /^Check: ([A-Za-z, ]+)$/.exec(part)?.[1]).find(Boolean)?.split(', ') ?? [];
    const vendorName = unclear.includes('vendorName') ? undefined : names.shift();
    return {
      vendorName,
      number: names.reverse().find(part => /\d/.test(part)),
      date,
      currency,
      amountMinor: Number(parts[total].replace('.', '')),
      unclear: [...new Set([...unclear, ...(vendorName ? [] : ['vendorName']), ...(date ? [] : ['date'])])],
    };
  }
  return null;
}
