import { currencyDigits } from './currencyMinorUnits';
import { labelFilterWords } from './labelFilterRows';
import type { ReportLabelFilterValue } from './reportLabelScope';
import { formatDecimal } from './moneyFormat';
import { sanitizeCsvCell } from './csv';
import { importShared } from '../locales/areas/import-shared';

/**
 * The one way the app writes a CSV file (F-22, shared report shell). Every cell is quoted with
 * quotes doubled, so commas, quotes and line breaks in names stay in their cell; text that a
 * spreadsheet would run as a formula (=, +, -, @ first) is neutralised (sanitizeCsvCell). The file
 * starts with a UTF-8 marker so Excel shows accented and Hebrew names correctly, and it is built
 * as a Blob: a data: link cut the file at the first "#" (e.g. "Invoice #1001").
 */
export type CsvValue = string | number | boolean | null | undefined;

/** Money in a CSV file: a plain decimal from cents ("1234.50", "-12.00"), no currency sign. */
export function csvMoney(cents: number | null | undefined): string {
  return formatDecimal(cents ?? 0);
}

/** Make a numeric-cell writer for this currency. Determine the scale once for the whole
 * file; splitting an integer avoids rounding a large balance through floating point. */
/** A row's money in its own currency's decimals; a missing or malformed code falls back to two decimals. */
export function csvMoneyIn(currency: string | undefined): (minor: number) => string {
  const code = String(currency || '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? csvMoneyForCurrency(code) : csvMoney;
}

export function csvMoneyForCurrency(currency: string): (minor: number) => string {
  if (!/^[A-Z]{3}$/.test(currency)) throw new RangeError(importShared.t('csvExport.invalidCurrencyCsvExport'));
  const digits = currencyDigits(currency);
  return minor => {
    if (!Number.isSafeInteger(minor)) throw new RangeError(importShared.t('csvExport.unsafeAmountCannotBeExported'));
    const s = String(Math.abs(minor)).padStart(digits + 1, '0');
    const sign = minor < 0 ? '-' : '';
    return digits ? `${sign}${s.slice(0, -digits)}.${s.slice(-digits)}` : sign + s;
  };
}

/**
 * Money in a CSV file for a report whose figures are already in the book's currency (#910):
 * the scale comes from that currency (JPY writes whole yen, KWD three decimals, USD two).
 *
 * `csvMoneyForCurrency` refuses an unknown code, which is right for a file whose currency the screen
 * chose on purpose; a report's currency comes from the workspace, so an unfinished or malformed
 * workspace setting must not break the download — it falls back to the two-decimal writer instead.
 */
export function csvMoneyForBook(currency?: string | null): (minor: number) => string {
  const code = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(code)) return csvMoney;
  try {
    return csvMoneyForCurrency(code);
  } catch {
    return csvMoney;
  }
}

export function toCsv(headers: CsvValue[], rows: CsvValue[][]): string {
  const cell = (v: CsvValue) => sanitizeCsvCell(typeof v === 'boolean' ? String(v) : v);
  return [headers, ...rows].map(row => row.map(cell).join(',')).join('\r\n');
}

/**
 * RCC-1: a file built from label-filtered figures says so on a row of its own after the figures — the registered
 * exports' "Label filter" row (registry/formatters.ts) — so a filtered file is never read as the whole company's.
 * No filter, no row.
 */
export function labelFilterCsvRows(width: number, filter: ReportLabelFilterValue | null | undefined, dimensions: ReadonlyArray<{ id: string; name?: string }> = []): CsvValue[][] {
  if (!filter) return [];
  return [['Label filter', labelFilterWords(filter, dimensions), ...Array.from({ length: Math.max(0, width - 2) }, () => '')]];
}

/** Builds the file and starts the download in the browser. */
export function downloadCsv(filename: string, headers: CsvValue[], rows: CsvValue[][]): void {
  const blob = new Blob(['﻿' + toCsv(headers, rows)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
