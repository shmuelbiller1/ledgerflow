/**
 * The unpaid invoices or bills as another program reports them (P2-6): QuickBooks "Open Invoices", "Unpaid Bills" and
 * "A/R Aging Detail", Xero "Aged Receivables Detail". Read into the lines the opening-documents window takes: contact,
 * number, date, due date, amount still owed. The window shows them to a person and the server checks every line again;
 * nothing is recorded here.
 */
import { writtenDay } from './movedReports';
import { bankStatementDate } from '../areas/banking/domain/bankStatementDate';

/** Which comes first in 03/04/2026. */
export type DayOrder = 'month' | 'day';

export interface UnpaidReport {
  lines: string[][];
  /** Lines the customer has in their favour (a credit note, a payment not used yet): not an unpaid invoice. */
  credits: number;
  /** Every date fits both ways of writing it, so a person has to say which one it is. */
  askOrder: boolean;
}

const COLUMNS = {
  date: ['date', 'invoice date', 'bill date', 'transaction date'],
  due: ['due date', 'due'],
  number: ['num', 'no.', 'no', 'number', 'invoice number', 'bill number', 'invoice no.', 'document number', 'ref no.', 'reference'],
  contact: ['customer', 'customer full name', 'customer name', 'vendor', 'vendor display name', 'vendor name', 'supplier', 'supplier name', 'contact', 'contact name', 'name'],
  owed: ['open balance', 'amount still open', 'amount due', 'balance due', 'outstanding', 'balance', 'total'],
} as const;

const clean = (cell: string | undefined) => (cell ?? '').trim();
const SLASHED = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

/** The order a file's own dates prove (a 25th cannot be a month), or nothing. */
function provenOrder(dates: string[]): DayOrder | undefined {
  const parts = dates.map(d => SLASHED.exec(d)).filter(m => m !== null);
  if (parts.some(m => Number(m[1]) > 12) || dates.some(d => d.includes('.') && SLASHED.test(d))) return 'day';
  return parts.some(m => Number(m[2]) > 12) ? 'month' : undefined;
}

function dayOf(text: string, order: DayOrder): string {
  const m = SLASHED.exec(text);
  if (!m) return writtenDay(text) || text;
  const [month, day] = order === 'month' ? [m[1], m[2]] : [m[2], m[1]];
  return bankStatementDate(Number(m[3]), Number(month), Number(day)) ?? text;
}

export function readUnpaidReport(rows: string[][], chosen?: DayOrder): UnpaidReport | null {
  const names = rows.map(row => row.map(cell => clean(cell).replace(/\s+/g, ' ').toLowerCase()));
  const column = (header: string[], wanted: readonly string[]) => {
    const first = wanted.find(name => header.includes(name));
    return first === undefined ? -1 : header.indexOf(first);
  };
  const at = names.slice(0, 20).findIndex(row => column(row, COLUMNS.date) >= 0 && column(row, COLUMNS.owed) >= 0);
  if (at < 0) return null;
  const header = names[at];
  const col = {
    date: column(header, COLUMNS.date), due: column(header, COLUMNS.due), number: column(header, COLUMNS.number),
    contact: column(header, COLUMNS.contact), owed: column(header, COLUMNS.owed),
  };
  const body = rows.slice(at + 1);
  const order = provenOrder(body.flatMap(row => [clean(row[col.date]), clean(row[col.due])]));
  const lines: string[][] = [];
  let credits = 0;
  let group = '';
  for (const row of body) {
    const filled = row.filter(cell => clean(cell));
    const date = clean(row[col.date]);
    const owed = clean(row[col.owed]);
    // a name alone on its line opens a customer's part; the part ends with "Total for …"
    if (filled.length === 1 && !owed) { group = clean(filled[0]); continue; }
    if (!date || !owed || /^total\b/i.test(clean(filled[0]))) continue;
    if (owed.startsWith('-') || owed.startsWith('(')) { credits += 1; continue; }
    if (!/[1-9]/.test(owed)) continue;
    const day = dayOf(date, chosen ?? order ?? 'month');
    // a bill often has no number: its day tells it apart, and the person can write another
    lines.push([col.contact >= 0 ? clean(row[col.contact]) || group : group, clean(row[col.number]) || day, day, col.due >= 0 ? dayOf(clean(row[col.due]), chosen ?? order ?? 'month') || day : day, owed]);
  }
  const written = body.some(row => SLASHED.test(clean(row[col.date])));
  return { lines, credits, askOrder: written && order === undefined };
}
