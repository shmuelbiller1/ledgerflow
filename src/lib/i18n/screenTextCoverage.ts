import { fetchWithTimeout } from '../fetchWithTimeout';

/**
 * G-22: the English each screen still writes straight into its code instead of reading it from the EN/HE table.
 * `scripts/screen-text-coverage.ts` scans every registered screen and the files it reaches; the build writes the
 * result beside the app as `screen-text-coverage.json` (vite.config.ts), and Help → Accessibility & language
 * reads it. This file holds only the shape and the arithmetic, so the app never ships the scanner.
 */

/** Each file's findings once, and each screen as the files it reaches (many screens share a dialog). */
export interface CompactScreenTextReport {
  version: 1;
  files: string[];
  /** per file, in the order of `files`: `[line, text]` for each untranslated string */
  findings: Array<Array<[number, string]>>;
  screens: Array<{ screenId: string; entry: string; files: number[]; inline: number }>;
}

export interface ScreenCoverageRow {
  screenId: string;
  entry: string;
  /** files this screen reaches that still hold English of their own */
  filesWithText: number;
  untranslated: number;
  /** untranslated strings in the screen's own file (the rest are in components it shares) */
  inEntry: number;
  /** English strings translated where they are written (`language === 'he' ? 'שמירה' : 'Save'`), not by the table */
  inline: number;
}

export interface ScreenCoverageFinding {
  file: string;
  line: number;
  text: string;
}

/** Plain code-unit order, the same on every machine (no locale). */
export function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

export function isCompactScreenTextReport(value: unknown): value is CompactScreenTextReport {
  if (!value || typeof value !== 'object') return false;
  const report = value as Partial<CompactScreenTextReport>;
  return report.version === 1 && Array.isArray(report.files) && Array.isArray(report.findings) && Array.isArray(report.screens)
    && report.files.length === report.findings.length;
}

/** One row per screen, the most English first (ties by screen id, so the order is stable between builds). */
export function screenCoverageRows(report: CompactScreenTextReport): ScreenCoverageRow[] {
  const entryIndex = new Map(report.files.map((file, index) => [file, index]));
  return report.screens.map(screen => {
    const counts = screen.files.map(id => report.findings[id]?.length ?? 0);
    const entryId = entryIndex.get(screen.entry);
    return {
      screenId: screen.screenId,
      entry: screen.entry,
      filesWithText: counts.filter(count => count > 0).length,
      untranslated: counts.reduce((sum, count) => sum + count, 0),
      inEntry: entryId === undefined ? 0 : report.findings[entryId]?.length ?? 0,
      inline: screen.inline,
    };
  }).sort((a, b) => b.untranslated - a.untranslated || byCodeUnit(a.screenId, b.screenId));
}

/** Every untranslated string a screen shows, its own file first. */
export function screenCoverageFindings(report: CompactScreenTextReport, screenId: string): ScreenCoverageFinding[] {
  const screen = report.screens.find(item => item.screenId === screenId);
  if (!screen) return [];
  const ordered = [...screen.files].sort((a, b) => Number(report.files[b] === screen.entry) - Number(report.files[a] === screen.entry) || a - b);
  return ordered.flatMap(id => (report.findings[id] ?? []).map(([line, text]) => ({ file: report.files[id], line, text })));
}

/** The list is a static file of about 100 KB beside the app; 20 s covers a slow phone, and the panel says so if it fails. */
const REPORT_TIMEOUT_MS = 20_000;

export async function fetchScreenTextReport(): Promise<CompactScreenTextReport> {
  const response = await fetchWithTimeout('/screen-text-coverage.json', { cache: 'no-store' }, REPORT_TIMEOUT_MS);
  if (!response.ok) throw new Error(`screen-text-coverage.json: ${response.status}`);
  const body: unknown = await response.json();
  if (!isCompactScreenTextReport(body)) throw new Error('screen-text-coverage.json: unexpected shape');
  return body;
}
