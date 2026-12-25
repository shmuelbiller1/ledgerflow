import { BASE_LANGUAGE, type Language } from './config';
import { serverAnswersReady } from './serverAnswer';
import { areaText, chosenLanguage, definedAreas, onAreaDefined, putAreaText, textChanged, type TextTable } from './table';

/**
 * Downloads one area's text for one language (I18N-1: "only the chosen language is downloaded").
 *
 * The whole app's text is at its bundle budget, so a language is fetched per area, when a screen
 * needs it, and never as one big file: a Hebrew reader who opens Purchases downloads
 * `he/purchases.json` and not the reports, help centre or onboarding columns. English is never
 * fetched — its column is registered by the area module that the screen already imports.
 *
 * This is the only place a language file is imported. Each line of `COLUMNS` is a template, so the bundler emits one
 * file per area of that language and lists only those: English must not be among them, because its columns are in the
 * page already and the list travels with the first screen. A new language is one more line, and the compiler asks for it.
 *
 * The server does not use this (a `require` of a computed path is not bundleable): it imports the
 * columns it needs statically and registers them with `registerAreaText` (see `docs/I18N.md`).
 */

type Column = TextTable & { default?: TextTable };

/** Vite's list of Spanish files: one lazy chunk per file, empty while Spanish has no file yet. */
function spanishFiles(): Record<string, () => Promise<Column>> {
  try {
    return import.meta.glob<Column>('./es/*.json');
  } catch {
    // Node tests (tsx) do not transform import.meta.glob; the loader reads the file directly below.
    return {};
  }
}
const ES_FILES = spanishFiles();

const COLUMNS: Record<Exclude<Language, typeof BASE_LANGUAGE>, (area: string) => Promise<Column>> = {
  he: area => import(`./he/${area}.json`) as Promise<Column>,
  es: area => {
    const found = ES_FILES[`./es/${area}.json`];
    if (found) return found();
    if (typeof process === 'undefined') return Promise.reject(new Error(`No es/${area}.json yet`));
    // A Node bundle has no Vite glob: read the shipped columns embedded in the build.
    return import(/* @vite-ignore */ './es/embedded').then(({ ES_EMBEDDED_COLUMNS }) => {
      const embedded = ES_EMBEDDED_COLUMNS[area];
      if (embedded) return embedded;
      const specifier = ['./es/', `${area}.json`].join('');
      return import(/* @vite-ignore */ specifier) as Promise<Column>;
    });
  },
};

const pending = new Map<string, Promise<void>>();

/** True when `language`'s column for `area` is in the page and can be read synchronously. */
export function isAreaLoaded(language: Language, area: string): boolean {
  return language === BASE_LANGUAGE || areaText(language, area) !== undefined;
}

/**
 * A first screen asks for a dozen files at once. Each re-draw is one of the whole page, so they share it: the last one in
 * draws, and a slow connection sees what has arrived so far a few times a second.
 */
const REDRAW_EVERY = 250;
let redraw: ReturnType<typeof setTimeout> | undefined;
function arrived(): void {
  if (pending.size > 0) { redraw ??= setTimeout(draw, REDRAW_EVERY); return; }
  draw();
}
function draw(): void {
  clearTimeout(redraw);
  redraw = undefined;
  textChanged();
}

/** Downloads `language`'s column for `area` once; a second call while it is in flight joins the first. */
export async function loadAreaText(language: Language, area: string): Promise<void> {
  if (language === BASE_LANGUAGE || isAreaLoaded(language, area)) return;
  const key = `${language}/${area}`;
  const inFlight = pending.get(key);
  if (inFlight) return inFlight;
  const task = (async () => {
    try {
      const module = await COLUMNS[language](area);
      putAreaText(language, area, module.default ?? module);
    } catch {
      // An area this language has no file for yet keeps showing English; the format test requires
      // every file only for a language offered in the menu.
    } finally {
      pending.delete(key);
      // also after a file that failed: the ones before it may be waiting for the last
      arrived();
    }
  })();
  pending.set(key, task);
  return task;
}

/** How long a screen waits for its words; after that it shows English and changes when they come. */
const WORDS_PATIENCE_MS = 3_000;

/** Resolves when the text of every area in the page has arrived (at once in English, and never later than the patience). */
export async function wordsReady(language: Language = chosenLanguage()): Promise<void> {
  if (language === BASE_LANGUAGE) return;
  const coming = Promise.all(definedAreas().map(area => loadAreaText(language, area)));
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([coming, new Promise(done => { timer = setTimeout(done, WORDS_PATIENCE_MS); })]);
  clearTimeout(timer);
}

/** The server's answers come once the screen has settled, so the first refusal is already in the reader's language. */
let answersAsked = false;
function serverAnswersSoon(): void {
  if (answersAsked || typeof window === 'undefined') return;
  answersAsked = true;
  const timer: { unref?: () => void } | number = setTimeout(() => void serverAnswersReady(), 3_000);
  if (typeof timer === 'object') timer.unref?.(); // a test that has finished does not wait for it
}

/**
 * Fetches the chosen language's column for every area whose module is in the page, and for each one that arrives
 * later. A screen's own area is asked for by `useArea`; this is for the text nothing draws with a hook — a message a
 * handler shows, a label a helper returns — which would otherwise stay English for a Hebrew reader.
 */
export function loadDefinedAreas(language: Language): void {
  if (language === BASE_LANGUAGE) return;
  for (const area of definedAreas()) void loadAreaText(language, area);
  serverAnswersSoon();
}

onAreaDefined(area => { void loadAreaText(chosenLanguage(), area); });
