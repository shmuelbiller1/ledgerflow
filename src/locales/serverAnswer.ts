import { BASE_LANGUAGE } from './config';
import { chosenLanguage } from './table';

/**
 * What the server answered, in the language of the screen.
 *
 * The server always answers in English: its codes, its logs, other programs and the tests read that text, and it does
 * not know who is reading. A person who reads the app in Hebrew gets the row of `server-answers` that holds the same
 * sentence. The rows are a large file that is needed only when something is refused, so nobody who reads English ever
 * downloads it; until it is here, or when the server says something no row holds, the English is shown as it came.
 *
 * The server must never import this file, not even through a helper: its build would carry both columns of the table.
 *
 * Give this the text where an answer is taken in (`runCommand` does so for every call that goes through it), not where
 * it is shown. Code that decides something by the wording asks `serverWords` for the English.
 */

type Reader = (text: string) => string;
let reader: Reader | undefined;
let coming: Promise<void> | undefined;

/** The English behind each answer that was turned, newest last. */
const english = new Map<string, string>();
const MOST_KEPT = 200;

/** A slow connection must not hold back the news that something was refused. */
const LONGEST_WAIT_MS = 4_000;

/** Resolves when an answer can be read in the language of the screen (at once for English). It never rejects. */
export async function serverAnswersReady(): Promise<void> {
  if (chosenLanguage() === BASE_LANGUAGE) return;
  coming ??= import('./serverAnswerMatch').then(
    async match => { reader = match.readServerAnswer; await match.serverAnswerRows(chosenLanguage()); },
    () => { coming = undefined; }, // offline: the next refusal asks again
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([coming, new Promise<void>(resolve => { timer = setTimeout(resolve, LONGEST_WAIT_MS); })]);
  clearTimeout(timer);
}

/** The answer in the language of the screen; `''` when there is none, so `serverAnswer(body.message) || fallback` reads as it did. */
export function serverAnswer(text: unknown): string {
  if (typeof text !== 'string' || !text.trim()) return '';
  if (chosenLanguage() === BASE_LANGUAGE) return text;
  if (!reader) { void serverAnswersReady(); return text; }
  const said = reader(text);
  if (said === text) return text;
  english.delete(said);
  english.set(said, text);
  if (english.size > MOST_KEPT) english.delete(english.keys().next().value ?? '');
  return said;
}

/** The server's own English for a text `serverAnswer` gave; any other text as it is. */
export function serverWords(text: string): string {
  return english.get(text) ?? text;
}
