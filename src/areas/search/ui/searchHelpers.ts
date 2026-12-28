import { HOW_TO_ARTICLES } from '../../../lib/helpCenterArticles';
import { REPORT_TABS_REGISTRY } from '../../../config/registry';
import { formatDate, getLocalDateISO } from '../../../lib/utils';
import { runCommand } from '../../../lib/runCommand';
import { foldSearchText, foldSearchTextWithOffsets, matchSearchWord, parseSearchQuery, searchTokens } from '../domain/searchQuery';

export interface HelpSearchResult {
  id: string;
  title: string;
  summary: string;
  /** Set for a how-to article: the help screen shows this article. */
  articleId?: string;
  /** Set for a screen manual: the help screen searches for this text. */
  helpQuery: string;
  /** Where the article's "open screen" button goes. */
  target: { tab: string; sub?: string };
}

export interface FigureSearchResult {
  report: string;
  reportTitle: string;
  periodLabel: string;
  startDate: string;
  endDate: string;
}

export interface ServerSearchHit {
  collection: string;
  id: string;
  type: string;
  title: string;
  subtitle?: string;
  field: string;
  line?: number;
  snippet: string;
  mark?: string;
  nav: { recordType?: string; tab?: string; sub?: string };
}

export interface ServerSearchAnswer {
  hits: ServerSearchHit[];
  count: number;
  terms: string[];
  incomplete?: boolean;
}

function termInText(term: string, text: string): boolean {
  const words = searchTokens(text);
  return words.some(word => Boolean(matchSearchWord(term, word)));
}

/** Plain words people use for an existing article, searched with the article but never shown as its text. */
const HELP_SEARCH_WORDS: Record<string, string> = {
  'howto-01-setup-books': 'change logo branding company details workspace settings',
  'howto-04-receive-payment': 'undo reverse refund wrong payment delete receipt',
  'howto-07-vendor-bills': 'undo revert delete wrong bill',
  'howto-10-reconcile-statement': 'undo wrong match unmatched reverse bank line',
  'howto-11-labels-dimensions': 'change logo label settings',
  'howto-15-month-end-close-reopen': 'reopen unlock undo period',
  'howto-18-inline-edit-shortcuts-pins': 'change logo branding appearance settings',
  'howto-03-first-invoice': 'change logo invoice template settings',
};

function scoreHelpText(query: string, title: string, body: string): number | null {
  const parsed = parseSearchQuery(query);
  if (!parsed.textTerms.length) return null;
  const titleText = foldSearchText(title);
  const allText = `${titleText} ${foldSearchText(body)}`;
  let score = 0;
  for (const term of parsed.textTerms) {
    if (!termInText(term, allText)) return null;
    score += termInText(term, titleText) ? 8 : 3;
  }
  if (titleText.includes(parsed.textTerms.join(' '))) score += 15;
  return score;
}

/** Help articles and screen manuals found with content words, simple plurals and small typos. */
export function searchHelp(query: string, language: string): HelpSearchResult[] {
  const hebrew = language === 'he';
  const results: Array<{ result: HelpSearchResult; score: number }> = [];
  for (const article of HOW_TO_ARTICLES) {
    const title = hebrew ? article.titleHe : article.titleEn;
    const summary = hebrew ? article.summaryHe : article.summaryEn;
    const body = [
      article.titleEn, article.titleHe, article.summaryEn, article.summaryHe,
      ...article.stepsEn, ...article.stepsHe, article.limitNoteEn || '', article.limitNoteHe || '',
      HELP_SEARCH_WORDS[article.id] || '',
    ].join(' ');
    const score = scoreHelpText(query, `${article.titleEn} ${article.titleHe}`, body);
    if (score === null) continue;
    results.push({
      score,
      result: { id: `help-${article.id}`, title, summary, articleId: article.id, helpQuery: title, target: article.target },
    });
  }
  return results
    .sort((a, b) => b.score - a.score || a.result.title.localeCompare(b.result.title, hebrew ? 'he' : 'en'))
    .slice(0, 6)
    .map(row => row.result);
}

/** A figure question opens the report for its period and never calculates a number here. */
export function figureQuestion(query: string, language: string, today: string = getLocalDateISO()): FigureSearchResult | null {
  const parsed = parseSearchQuery(query, today);
  if (!parsed.figure) return null;
  const report = REPORT_TABS_REGISTRY.find(entry => entry.id === parsed.figure!.report);
  if (!report) return null;
  const label = (report.label as Record<string, string>)[language] || report.label.en || report.id;
  const { startDate, endDate } = parsed.figure;
  const periodLabel = `${formatDate(startDate)} – ${formatDate(endDate)}`;
  return { report: report.id, reportTitle: label, periodLabel, startDate, endDate };
}

/** Fetches the server search. POST keeps typed words out of URLs and request logs. */
export async function runServerSearch(workspaceId: string, query: string, signal?: AbortSignal): Promise<ServerSearchAnswer> {
  return runCommand<ServerSearchAnswer>({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/search`,
    method: 'POST',
    body: { query },
    signal,
    timeoutMs: 8_000,
  });
}

/** Splits text around the found word so the screen can wrap it in <mark>. */
export function highlightParts(text: string, marks: string[]): Array<{ text: string; mark: boolean }> {
  const words = marks
    .map(m => foldSearchText(m))
    .filter(Boolean)
    .flatMap(m => m.split(' '))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (!words.length || !text) return [{ text, mark: false }];
  const { folded, startMap, endMap } = foldSearchTextWithOffsets(text);
  const ranges: Array<{ start: number; end: number }> = [];
  for (const word of new Set(words)) {
    let from = 0;
    while (from < folded.length) {
      const at = folded.indexOf(word, from);
      if (at < 0) break;
      const before = at === 0 ? ' ' : folded[at - 1];
      const after = at + word.length >= folded.length ? ' ' : folded[at + word.length];
      if (before === ' ' && after === ' ') ranges.push({
        start: startMap[at] ?? 0,
        end: endMap[at + word.length - 1] ?? text.length,
      });
      from = at + word.length;
    }
  }
  if (!ranges.length) {
    // Small typo: mark the whole closest word in the original text.
    const wordsInText = text.split(/(\s+)/);
    let offset = 0;
    for (const part of wordsInText) {
      const clean = foldSearchText(part);
      if (clean && words.some(word => matchSearchWord(word, clean, true))) {
        ranges.push({ start: offset, end: offset + part.length });
      }
      offset += part.length;
    }
  }
  if (!ranges.length) return [{ text, mark: false }];
  ranges.sort((a, b) => a.start - b.start);
  const merged: typeof ranges = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  const out: Array<{ text: string; mark: boolean }> = [];
  let at = 0;
  for (const range of merged) {
    if (range.start > at) out.push({ text: text.slice(at, range.start), mark: false });
    out.push({ text: text.slice(range.start, range.end), mark: true });
    at = range.end;
  }
  if (at < text.length) out.push({ text: text.slice(at), mark: false });
  return out;
}

export const SEARCH_FIELD_KEYS = [
  'line', 'note', 'address', 'phone', 'taxNumber', 'ocrText', 'title', 'name', 'number', 'email',
  'description', 'amount', 'status', 'date', 'contact', 'bankDetails', 'labels', 'tag', 'taskRecord',
  'amount', 'value',
] as const;
