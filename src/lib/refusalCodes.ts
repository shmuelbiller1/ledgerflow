/**
 * N-3: the server's refusal codes in plain words, English and Hebrew: what happened, and what to do.
 *
 * The 30 codes the server uses most (counted in `src/server`; `refusal-codes.test.ts` recounts them and fails when
 * one of the 30 has no entry in refusalCodeWords.ts, which is loaded in the background to keep the first bundle small). A code tells *which kind* of refusal it is; for some kinds the server's own
 * sentence is the fact the person needs ("Amount must be more than zero"), so those keep that sentence and add the
 * remedy after it (`keepsServerWords`).
 */
import { isRtl, localized, type Language, type Localized } from '../locales/config';

export type RefusalScope = 'live' | 'sandbox';
export interface RefusalWords { title: string; remedy: string }
export interface RefusalEntry {
  en: RefusalWords;
  he: RefusalWords;
  es: RefusalWords;
  keepsServerWords?: boolean;
  /** Optional scope-specific overrides (e.g. TURN_UNCERTAIN in sandbox vs live turns). */
  byScope?: Partial<Record<RefusalScope, Localized<RefusalWords>>>;
}

let table: Readonly<Record<string, RefusalEntry>> | null = null;
let loading: Promise<void> | null = null;
/** Loads the words (once). Errors before they arrive use the older wording rules; tests await this. */
export function loadRefusalWords(): Promise<void> {
  loading ??= import('./refusalCodeWords').then(m => { table = m.REFUSAL_CODES; }).catch(() => { loading = null; });
  return loading;
}
const LONGEST_WAIT_MS = 4_000;
/** Before a refusal is shown: resolves when its words are here, or after a short wait on a slow line. It never rejects. */
export async function refusalWordsReady(error: { body?: unknown }): Promise<void> {
  if (table || !refusalCodeOf(error)) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([loadRefusalWords(), new Promise<void>(resolve => { timer = setTimeout(resolve, LONGEST_WAIT_MS); })]);
  clearTimeout(timer);
}
/** The words for a code, once loaded */
export function refusalEntry(code: string | null): RefusalEntry | null {
  if (!table) { void loadRefusalWords(); return null; }
  return code ? table[code] ?? null : null;
}

/** The refusal code on an error's body (`{ code: 'PERIOD_LOCKED', … }`), when there is one. */
export function refusalCodeOf(error: unknown): string | null {
  const body = error && typeof error === 'object' ? (error as { body?: unknown }).body : undefined;
  const code = body && typeof body === 'object' ? (body as { code?: unknown }).code : undefined;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{2,}$/.test(code) ? code : null;
}

/** The execution scope on an error's body (`{ scope: 'live' | 'sandbox' }`), when there is one. */
export function refusalScopeOf(error: unknown): RefusalScope | undefined {
  const body = error && typeof error === 'object' ? (error as { body?: unknown }).body : undefined;
  const scope = body && typeof body === 'object' ? (body as { scope?: unknown }).scope : undefined;
  if (scope === 'live' || scope === 'sandbox') return scope;
  return undefined;
}

/** U+2068 … U+2069: the server's own words keep their reading order inside a Hebrew sentence. */
const isolate = (value: string) => `\u2068${value}\u2069`;

/**
 * The plain words for a coded refusal, or null when the code is not in the table. For a kind where the server's
 * sentence is the fact itself, that sentence leads and the remedy follows it. When the refusal carries a scope
 * (such as `TURN_UNCERTAIN` for a sandbox turn vs a live-read turn), the scope-specific wording wins.
 */
export function describeRefusalCode(code: string | null, serverWords: string, language: Language = 'en', scope?: RefusalScope): RefusalWords | null {
  const entry = refusalEntry(code);
  if (!entry) return null;
  const scopeWords = scope ? entry.byScope?.[scope] : undefined;
  const scoped = scopeWords ? localized(scopeWords, language) : undefined;
  const words = scoped || localized(entry, language);
  const said = serverWords.trim().slice(0, 160);
  if (!entry.keepsServerWords || !said) return { ...words };
  return isRtl(language)
    ? { title: words.title, remedy: `${isolate(said)} — ${words.remedy}` }
    : { title: words.title, remedy: `${said.replace(/[.!]?$/, '.')} ${words.remedy}` };
}
