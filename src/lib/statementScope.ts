import { importShared } from '../locales/areas/import-shared';
/**
 * AUD-01: one scope for a customer's or vendor's statement, used by the screen (StatementView), the server JSON
 * (/reports/statement) and the PDF and emailed statements (statementService). Same period, same documents, same
 * opening balance:
 *   - the period: the dates given, else 1 January of this year to today, both in the workspace's time zone; a date
 *     that is not a real YYYY-MM-DD, or a start after the end, is refused (never quietly widened to all history);
 *   - the documents: the contact's own issued invoices or bills, posted payments and credits, picked by
 *     computeStatement whichever way they were read, in one fixed order (same-day rows too, so every running
 *     balance agrees);
 *   - the opening balance: everything before the start, always shown as the first row.
 *
 * C-78: a statement can also be scoped to one entity label (src/lib/statementByEntity.ts): the label value of the
 * workspace's World / Entity dimension, or `UNLABELLED_ENTITY` for the documents that carry none. Left out, the
 * statement is the whole account — the same figures as before the option existed.
 */
export interface StatementScope { startDate: string; endDate: string; /** C-78: one entity label; absent = the whole account */ entity?: string }

/** The longest entity label a statement accepts (a label value is a short node id such as `World A` or `A/C1`). */
export const MAX_STATEMENT_ENTITY_LENGTH = 200;

/**
 * C-78: the entity asked for (a query string, a request body, the screen's picker): undefined for the whole account,
 * the trimmed label, or an error for anything that is not one short line of text — a repeated query parameter
 * (Express hands it over as a list) is refused, never read as "the whole account".
 */
export function resolveStatementEntity(value: unknown): { entity?: string } | { error: string } {
  if (value === undefined || value === null || value === '') return {};
  if (typeof value !== 'string') return { error: importShared.t('statementScope.statementEntityOneLabel') };
  const entity = value.trim();
  if (!entity) return {};
  const control = [...entity].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127);
  if (entity.length > MAX_STATEMENT_ENTITY_LENGTH || control) return { error: importShared.t('statementScope.statementEntityOneLabel') };
  return { entity };
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const realDay = (s: string) => DAY.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** The statement's period from what was asked (query strings, the screen's fields) and today's date in the workspace. */
export function resolveStatementScope(input: { startDate?: unknown; endDate?: unknown }, today: string): { scope: StatementScope } | { error: string } {
  const pick = (value: unknown, fallback: string): string | null => {
    if (value === undefined || value === null || value === '') return fallback;
    return typeof value === 'string' && realDay(value) ? value : null;
  };
  const startDate = pick(input.startDate, `${today.slice(0, 4)}-01-01`);
  const endDate = pick(input.endDate, today);
  if (!startDate || !endDate) return { error: importShared.t('statementScope.statementDatesYyyyMmDd') };
  if (startDate > endDate) return { error: importShared.t('statementScope.statementPeriodStartsAfterEnds') };
  return { scope: { startDate, endDate } };
}

/** A statement's printed rows: the opening balance first, then each entry with the balance after it. */
export function statementRows(stmt: { startDate: string; openingBalanceCents: number; entries: Array<{ date: string; type: string; reference: string; amountCents: number; runningBalanceCents: number }> }) {
  return [
    { date: stmt.startDate, type: 'Opening balance', reference: '', amountCents: stmt.openingBalanceCents, runningBalanceCents: stmt.openingBalanceCents },
    ...stmt.entries.map(e => ({ date: e.date, type: e.type, reference: e.reference, amountCents: e.amountCents, runningBalanceCents: e.runningBalanceCents })),
  ];
}
