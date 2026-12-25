/**
 * Pure formatters for `ReportOutput` (`#1073 §6 RPT-1`, `AUD-01`).
 *
 * Ensures screen cells, CSV downloads, and scheduled email digests format minor-unit
 * money and percentages from the exact same `columns` + `rows` + `totals` structure.
 */
import { formatMoney, formatMoneyCode } from '../../../lib/moneyFormat';
import { currencyDigits } from '../../../lib/currencyMinorUnits';
import type { ReportColumnSpec, ReportNote, ReportOutput } from './types';
import { localeOf, localized, type Language } from '../../../locales/config';
import { registeredReportsWords } from '../../../locales/both/registered-reports';

/** One note in the reader's language, with amounts formatted in the report's base currency. */
export function formatRegisteredReportNote(note: ReportNote, locale: Language, baseCurrency: string): string {
  const settings = { locale: localeOf(locale) };
  return registeredReportsWords.t(
    note.side === 'ar' ? 'registeredOperationalReports.openCustomerCredits' : 'registeredOperationalReports.openSupplierCredits',
    {
      credits: formatMoneyCode(note.openCreditsCents, baseCurrency, settings),
      net: formatMoneyCode(note.netTotalCents, baseCurrency, settings),
    },
    locale,
  );
}

/** Neutralize spreadsheet formula triggers while keeping signed numeric values intact. */
function escapeCsvFormula(value: string): string {
  if (!value) return value;
  const first = value[0];
  if (first === '=' || first === '+' || first === '@' || first === '\t' || first === '\r') {
    return `'${value}`;
  }
  if (first === '-' && !/^-\d+(?:\.\d+)?$/.test(value)) {
    return `'${value}`;
  }
  return value;
}

function escapeCsvCell(raw: string): string {
  const safe = escapeCsvFormula(raw);
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function formatReportCellText(
  value: string | number | null | undefined,
  column: ReportColumnSpec,
  baseCurrency: string,
): string {
  if (value === null || value === undefined) return '';
  if (column.kind === 'money_cents') {
    const cents = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(cents)) return '';
    return formatMoney(cents, baseCurrency);
  }
  if (column.kind === 'percent_bps') {
    const bps = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(bps)) return '';
    return `${(bps / 100).toFixed(2)}%`;
  }
  return String(value);
}

/** Formats raw decimal major units for machine-friendly CSV while respecting currency exponents (`JPY=0`, `USD=2`, `KWD=3`). */
export function formatReportCellCsvValue(
  value: string | number | null | undefined,
  column: ReportColumnSpec,
  baseCurrency: string,
): string {
  if (value === null || value === undefined) return '';
  if (column.kind === 'money_cents') {
    const minor = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(minor)) return '';
    const decimals = currencyDigits(baseCurrency);
    if (decimals === 0) return String(Math.trunc(minor));
    const factor = 10 ** decimals;
    return (minor / factor).toFixed(decimals);
  }
  if (column.kind === 'percent_bps') {
    const bps = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(bps)) return '';
    return (bps / 100).toFixed(2);
  }
  return String(value);
}

export function buildRegisteredReportCsvTable(
  output: ReportOutput,
  locale: Language = 'en',
): { headers: string[]; rows: string[][] } {
  const headers = output.columns.map(col =>
    col.headerHe ? localized({ en: col.header, he: col.headerHe }, locale) : col.header,
  );
  const rows: string[][] = output.rows.map(row =>
    output.columns.map((col, idx) => {
      const raw = formatReportCellCsvValue(row.cells[col.id], col, output.scope.baseCurrency);
      return idx === 0 && row.depth && row.depth > 0 ? `${'  '.repeat(row.depth)}${raw}` : raw;
    }),
  );
  if (output.totals) {
    rows.push(
      output.columns.map((col, idx) => {
        const rawVal = output.totals?.[col.id];
        if (idx === 0 && (rawVal === undefined || rawVal === null || rawVal === '')) {
          return localized({ en: 'Total', he: 'סה״כ' }, locale);
        }
        return formatReportCellCsvValue(rawVal, col, output.scope.baseCurrency);
      }),
    );
  }
  for (const note of output.notes || []) {
    const text = formatRegisteredReportNote(note, locale, output.scope.baseCurrency);
    rows.push(output.columns.map((_, idx) => (idx === 0 ? text : '')));
  }
  // RCC-1: a filtered report says so in the file itself, on a row of its own after the totals (never dropped)
  if (output.scope.labelFilter) {
    const f = output.scope.labelFilter;
    rows.push(output.columns.map((_, idx) => (idx === 0 ? localized({ en: 'Label filter', he: 'מסנן תוויות' }, locale)
      : idx === 1 ? `${f.description} [${f.expression}]${output.columns.length < 3 ? ` — ${f.note}` : ''}` : idx === 2 ? f.note : '')));
  }
  return { headers, rows };
}

/**
 * Generates an RFC-4180 CSV directly from `ReportOutput` so exported rows and totals
 * are guaranteed to match the screen and API response (`AUD-01`).
 */
export function formatRegisteredReportCsv(output: ReportOutput, locale: Language = 'en'): string {
  const table = buildRegisteredReportCsvTable(output, locale);
  const lines: string[] = [table.headers.map(escapeCsvCell).join(',')];
  for (const row of table.rows) {
    lines.push(row.map(escapeCsvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}

/** Produces a concise key-figure digest suitable for scheduled report emails and Flo summaries. */
export function summarizeRegisteredReportForSchedule(output: ReportOutput): {
  reportId: string;
  title: string;
  rowCount: number;
  headlineLines: string[];
} {
  const headlineLines: string[] = (output.notes || []).map(note => formatRegisteredReportNote(note, 'en', output.scope.baseCurrency));
  if (output.scope.labelFilter) headlineLines.push(`Label filter: ${output.scope.labelFilter.description} — ${output.scope.labelFilter.note}`);
  if (output.totals) {
    for (const col of output.columns) {
      if (col.kind !== 'money_cents') continue;
      const val = output.totals[col.id];
      if (typeof val === 'number') {
        headlineLines.push(`${col.header}: ${formatMoney(val, output.scope.baseCurrency)}`);
      }
    }
  }
  if (headlineLines.length === 0) {
    for (const row of output.rows.filter(r => r.emphasis === 'total' || r.emphasis === 'subtotal').slice(0, 4)) {
      const labelCol = output.columns[0];
      const moneyCol = output.columns.find(c => c.kind === 'money_cents');
      if (labelCol && moneyCol && typeof row.cells[moneyCol.id] === 'number') {
        headlineLines.push(
          `${String(row.cells[labelCol.id] ?? row.id)}: ${formatMoney(row.cells[moneyCol.id] as number, output.scope.baseCurrency)}`,
        );
      }
    }
  }
  return {
    reportId: output.reportId,
    title: output.title,
    rowCount: output.rows.length,
    headlineLines,
  };
}
