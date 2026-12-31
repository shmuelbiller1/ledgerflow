import { redactForLogs } from '../../lib/logRedaction';
import { safeRequestTarget } from '../http/safeRequestTarget';

/**
 * A request-supplied value made safe to write into a log line: control characters (line breaks above all) become
 * spaces so a caller cannot forge extra log lines, and the value is cut at `max` characters.
 */
const isControl = (code: number) => code < 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029;

export function logSafe(value: unknown, max = 500): string {
  let out = '';
  for (const ch of String(value ?? '').slice(0, max)) out += isControl(ch.charCodeAt(0)) ? ' ' : ch;
  return out;
}

/**
 * The data other people's errors quote, taken out (#1456): Postgres puts the whole refused row or the clashing value in its
 * detail, and Node quotes the text that was not JSON, which can be a model's answer. What happened and where stays readable.
 */
export function withoutQuotedData(text: string): string {
  return redactForLogs(text)
    .replace(/Failing row contains \([^]*\)/g, 'Failing row contains (…)')
    .replace(/(\bkey \([^\n]*?\))=\([^\n]*?\)(?= (?:already|is |conflicts)|\.|$)/gim, '$1=(…)')
    .replace(/((?:invalid input (?:syntax|value) for|value out of range)[^:\n]*: )"[^\n]*"/g, '$1"…"')
    .replace(/\bvalue "[^\n]*" is out of range/g, 'value "…" is out of range')
    .replace(/Unexpected (?:token|non-whitespace)[^]*? is not valid JSON/g, 'Unexpected text is not valid JSON');
}

/** A refusal in the app's own words, for a log line: names in quotes and amounts of money are the customer's, not ours to keep. */
export function logSafeMessage(value: unknown, max = 500): string {
  return logSafe(withoutQuotedData(String(value ?? ''))
    .replace(/"[^"\n]*"/g, '"…"')
    .replace(/(?<![\d.])-?(?:\p{Sc}\s?)?\d[\d,]*\.\d{2,3}(?![\d.])/gu, '[amount]')
    .replace(/\p{Sc}\s?\d[\d,]*/gu, '[amount]'), max);
}

/** The details of a refusal: which fields it is about, never what is in them. */
export function logSafeFields(details: unknown): string {
  if (details === undefined || details === null || details === '') return '';
  if (typeof details !== 'object') return logSafeMessage(details);
  if (details instanceof Error) return logSafeDetail(details);
  const rows = Array.isArray(details) ? details.slice(0, 20).map(row => {
    const { code, path } = (row ?? {}) as { code?: unknown; path?: unknown };
    return [code, Array.isArray(path) ? path.join('.') : path].filter(part => typeof part === 'string' && part).join(' ');
  }).filter(Boolean) : Object.keys(details);
  return logSafe(`fields: ${rows.join(', ')}`);
}

/** What a database or provider error says about itself in short, safe words; its request, headers and row stay out. */
const ABOUT = ['code', 'status', 'table', 'column', 'constraint'] as const;
function aboutError(error: Error): string {
  const fields = error as unknown as Record<string, unknown>;
  const said = ABOUT.filter(key => ['string', 'number'].includes(typeof fields[key]) && fields[key] !== '').map(key => `${key}=${String(fields[key])}`);
  if (typeof fields.detail === 'string' && fields.detail) said.push(fields.detail);
  return said.length ? ` [${said.join(' | ')}]` : '';
}

/** An error or details object for a log line: its stack (or JSON) through logSafe, so it cannot forge lines either. */
export function logSafeDetail(value: unknown, max = 2000): string {
  if (value === undefined || value === null || value === '') return '';
  if (value instanceof Error) {
    // a wrapped database error keeps its cause (SQLSTATE, detail), as console.error(error) showed before
    const cause = value.cause as { message?: unknown; code?: unknown; detail?: unknown } | undefined;
    const why = cause && typeof cause === 'object'
      ? ` [cause: ${[cause.code, cause.message, cause.detail].filter(v => v !== undefined && v !== '').map(String).join(' | ')}]` : '';
    return logSafe(withoutQuotedData(`${value.stack || value.message}${aboutError(value)}${why}`), max);
  }
  if (typeof value === 'string') return logSafe(withoutQuotedData(value), max);
  try { return logSafe(withoutQuotedData(JSON.stringify(value)), max); } catch { return logSafe(Object.prototype.toString.call(value), max); }
}

/** The one log line for an answer that is an error: status, what went wrong and where, never what the person sent. */
export function logApiError(status: number, message: unknown, target: string | undefined, details?: unknown): void {
  console.error('[API Error] %s: %s (Path: %s)', status, logSafeMessage(message), logSafe(safeRequestTarget(target || 'unknown')), logSafeFields(details));
}
