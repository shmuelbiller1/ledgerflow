import { reportShared } from '../locales/areas/report-shared';
/**
 * C04 (#1470): what the figures in an assistant's answer cover. The server attaches one to every read of
 * the books, so the label is a fact about the read and never something the model wrote.
 *
 * - `posted`: the saved books only.
 * - `with-draft`: the same books with this person's drafted changes laid over them. Those changes are not
 *   in the books until the person accepts them, so an answer that includes them must say so.
 */
export interface FigureScope {
  books: 'posted' | 'with-draft';
  /** Drafted changes counted in the figures (`with-draft` only). */
  draftChanges?: number;
  /** Drafted changes that could not be applied, so they are not in the figures. */
  draftChangesLeftOut?: number;
  /** The dates a figure covers, YYYY-MM-DD; null is no limit on that side. Absent for a record lookup. */
  period?: { startDate: string | null; endDate: string | null };
  basis?: 'accrual' | 'cash';
  /** Only entries with the labels asked for are counted. */
  labelled?: true;
}

export const MAX_FIGURE_SCOPES = 8;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (value: unknown): string | null => (typeof value === 'string' && DAY.test(value) ? value : null);
const count = (value: unknown): number | undefined => (Number.isSafeInteger(value) && (value as number) > 0 ? value as number : undefined);

/** A well-formed scope, or null. The browser reads the server's reply through this. */
export function readFigureScope(raw: unknown): FigureScope | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.books !== 'posted' && r.books !== 'with-draft') return null;
  const period = r.period && typeof r.period === 'object' ? r.period as Record<string, unknown> : null;
  const draftChanges = r.books === 'with-draft' ? count(r.draftChanges) : undefined;
  const leftOut = count(r.draftChangesLeftOut);
  return {
    books: r.books,
    ...(draftChanges ? { draftChanges } : {}),
    ...(leftOut ? { draftChangesLeftOut: leftOut } : {}),
    ...(period ? { period: { startDate: day(period.startDate), endDate: day(period.endDate) } } : {}),
    ...(r.basis === 'accrual' || r.basis === 'cash' ? { basis: r.basis } : {}),
    ...(r.labelled === true ? { labelled: true as const } : {}),
  };
}

/** The scope a tool result carries, when it carries one. */
export function figureScopeOf(result: unknown): FigureScope | null {
  return result && typeof result === 'object' ? readFigureScope((result as Record<string, unknown>).figureScope) : null;
}

/** Adds a scope once, up to `MAX_FIGURE_SCOPES`. A full list still takes a draft it does not say yet, or a larger one. */
export function addFigureScope(into: FigureScope[], scope: FigureScope | null): void {
  if (!scope || into.some(x => JSON.stringify(x) === JSON.stringify(scope))) return;
  if (into.length < MAX_FIGURE_SCOPES) { into.push(scope); return; }
  const drafted = (scope.draftChanges ?? 0) > Math.max(0, ...into.map(s => s.draftChanges ?? 0));
  if (scope.books !== 'with-draft' || !drafted) return;
  const at = into.findLastIndex(s => s.books === 'with-draft');
  into[at < 0 ? into.length - 1 : at] = scope;
}

export function safeFigureScopes(raw: unknown): FigureScope[] {
  const out: FigureScope[] = [];
  if (Array.isArray(raw)) for (const item of raw) addFigureScope(out, readFigureScope(item));
  return out;
}

export interface FigureScopeSummary {
  /** `mixed`: some reads were made before a change was drafted in the same turn, some after. */
  books: 'posted' | 'with-draft' | 'mixed';
  draftChanges: number;
  draftChangesLeftOut: number;
  periods: Array<{ startDate: string | null; endDate: string | null }>;
  cashBasis: Share;
  labelled: Share;
}

/** Whether something holds for every figure in the answer, or only for some. */
type Share = 'all' | 'some' | null;
const share = (figures: readonly FigureScope[], holds: (s: FigureScope) => boolean): Share =>
  (!figures.some(holds) ? null : figures.every(holds) ? 'all' : 'some');

/** One line's worth of facts for an answer; null when there is nothing to say (a plain lookup in the saved books). */
export function summarizeFigureScopes(scopes: readonly FigureScope[]): FigureScopeSummary | null {
  const drafts = scopes.filter(s => s.books === 'with-draft');
  const periods: FigureScopeSummary['periods'] = [];
  for (const { period } of scopes) {
    if (period && !periods.some(p => p.startDate === period.startDate && p.endDate === period.endDate)) periods.push(period);
  }
  const draftChangesLeftOut = Math.max(0, ...scopes.map(s => s.draftChangesLeftOut ?? 0));
  if (!drafts.length && !periods.length && !draftChangesLeftOut) return null;
  const figures = scopes.filter(s => s.period);
  return {
    books: !drafts.length ? 'posted' : drafts.length === scopes.length ? 'with-draft' : 'mixed',
    draftChanges: Math.max(0, ...drafts.map(s => s.draftChanges ?? 0)),
    draftChangesLeftOut, periods,
    cashBasis: share(figures, s => s.basis === 'cash'),
    labelled: share(figures, s => s.labelled === true),
  };
}

/**
 * The words put before a kept answer that counted drafted changes, so a later turn never reads it as the books.
 * First, because every later cut (storage, a summary's first sentence, a long message) keeps the start.
 */
export function draftNote(scopes: readonly FigureScope[]): string {
  if (!scopes.some(s => s.books === 'with-draft')) return '';
  return scopes.some(s => s.books === 'posted') ? `${reportShared.t('figureScope.partAnswerCountedDraftedChanges')} ` : `${reportShared.t('figureScope.answerCountedDraftedChangesWere')} `;
}
