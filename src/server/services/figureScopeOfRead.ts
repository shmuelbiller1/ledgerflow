/**
 * C04 (#1470): the scope of one read, worked out by the server from the read's own inputs and result.
 * `booksOfRead` counts the drafted changes laid over the books at the moment of the read.
 */
import type { FigureScope } from '../../lib/figureScope';
import { monthBoundsISO } from '../../lib/calendarDate';
import type { Runner } from '../db/pg/sql';

/** The reads whose answer states something about the books. The others (calculate, find_command …) do not. */
const RECORD_READS: ReadonlySet<string> = new Set(['list_records', 'get_record', 'search_records']);
const FIGURE_READS: ReadonlySet<string> = new Set(['run_report', 'ask_books', 'explain_number', 'plan_my_day']);
export const readsTheBooks = (tool: string): boolean => RECORD_READS.has(tool) || FIGURE_READS.has(tool);

/** Reports dated "today" on the server, whatever the request says. */
const TODAY_REPORTS: ReadonlySet<string> = new Set(['aging']);

type Books = Pick<FigureScope, 'books' | 'draftChanges' | 'draftChangesLeftOut'>;

/**
 * The saved books, or the books with this draft's unaccepted changes. A failed step was rolled back out of
 * the draft, so it is counted apart: it is not in the figures. A draft with no changes reads the saved books.
 */
export async function booksOfRead(runner: Runner, sandboxId: string | null): Promise<Books> {
  if (!sandboxId) return { books: 'posted' };
  const { rows: [row] } = await runner.query<{ applied: number; failed: number }>(`select
      count(*) filter (where state in ('pending', 'needs-recheck'))::int as applied,
      count(*) filter (where state = 'failed')::int as failed
    from sandbox."sandboxSteps" where sandbox_id = $1`, [sandboxId]);
  const applied = row?.applied ?? 0;
  const failed = row?.failed ?? 0;
  return {
    books: applied ? 'with-draft' : 'posted',
    ...(applied ? { draftChanges: applied } : {}),
    ...(failed ? { draftChangesLeftOut: failed } : {}),
  };
}

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const isLabelled = (q: Record<string, unknown>) => Boolean(q.labels || q.labelDimension || q.label);

/** The first and last day of YYYY-MM, or null when it is not a month. */
function monthPeriod(value: unknown): FigureScope['period'] | null {
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  const { start, end } = monthBoundsISO(`${value}-01`);
  return { startDate: start, endDate: end };
}

/** The books of a read that a change may have landed in: a draft seen before or after it is never called saved books. */
export const booksAcross = (before: Books, after: Books): Books => ((before.draftChanges ?? 0) > (after.draftChanges ?? 0) ? before : after);

/** The dates, basis and labels of one read; null when the result states no figure to label. */
export function scopeOfRead(tool: string, input: Record<string, unknown>, body: unknown, books: Books, today: string): FigureScope | null {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !readsTheBooks(tool)) return null;
  if (RECORD_READS.has(tool)) return books;
  if (tool === 'plan_my_day') return { ...books, period: { startDate: null, endDate: today } };
  if (tool === 'run_report') {
    const params = (input.params && typeof input.params === 'object' ? input.params : {}) as Record<string, unknown>;
    // the balance readers call their dates from/to and asOf; a budget with no month is this month's
    const period = TODAY_REPORTS.has(String(input.report)) ? { startDate: null, endDate: today }
      : monthPeriod(params.month ?? (input.report === 'budget-vs-actual' ? today.slice(0, 7) : null))
        ?? { startDate: text(params.startDate ?? params.from), endDate: text(params.endDate ?? params.asOfDate ?? params.to ?? params.asOf) };
    return { ...books, period, ...(params.basis === 'cash' ? { basis: 'cash' as const } : {}), ...(isLabelled(params) ? { labelled: true as const } : {}) };
  }
  // ask_books states its own reading of the question; with no reading there is no figure to label
  const filter = tool === 'ask_books' ? (body as { answer?: unknown; reading?: { filter?: Record<string, unknown> | null } }) : null;
  if (filter && (!filter.answer || !filter.reading?.filter)) return null;
  const range = filter ? filter.reading!.filter! : input;
  return { ...books, period: { startDate: text(range.startDate), endDate: text(range.endDate) }, ...(isLabelled(range) ? { labelled: true as const } : {}) };
}
