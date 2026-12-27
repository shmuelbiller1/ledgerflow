/**
 * A request for an action in Hebrew or Spanish, in the English words the search knows. The words are rows of the word table
 * (action-words.json), so another language or another way to say a thing is a row and not code.
 */
import { actionWordsRows } from '../../../locales/both/action-words';

/** Without accents: people leave them out when they type. */
const wordsIn = (text: string): string[] => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').match(/[\p{L}\p{N}]+/gu) ?? [];
const LONGEST = 5;
const HEBREW = /[\u05d0-\u05ea]/;
/** Small words Hebrew writes together with the next one: "to the customer" is one word. */
const JOINED = /^[\u05d5\u05d4\u05dc\u05d1\u05de\u05e9\u05db]{1,2}(?=[\u05d0-\u05ea]{2,})/;
/** The joined letter that means "for" or "to". */
const FOR = /^\u05dc/;
/** "The", which Hebrew puts on the last word of a phrase. */
const THE = /^\u05d4(?=[\u05d0-\u05ea]{2,})/;

let known: Map<string, string> | undefined;
function phrases(): Map<string, string> {
  if (known) return known;
  known = new Map();
  for (const { en, he, es } of Object.values(actionWordsRows)) {
    for (const phrase of `${he},${es}`.split(',')) known.set(wordsIn(phrase).join(' '), en);
  }
  return known;
}

/** The phrase as it is, else without the small words joined to its words. */
function meaning(said: string[]): string | undefined {
  const all = phrases(), [first, ...rest] = said;
  const bare = (word: string, letters: number) => { const joined = JOINED.exec(word)?.[0]; return joined && joined.length >= letters ? word.slice(letters) : word; };
  const plain = rest.map(word => word.replace(THE, ''));
  for (const tail of [rest, plain, rest.map(word => bare(word, 1)), rest.map(word => bare(word, 2)), rest.map(word => bare(word, 1).replace(THE, ''))]) for (const letters of [0, 1, 2]) {
    const word = all.get([letters ? bare(first, letters) : first, ...tail].join(' '));
    if (word) return word;
  }
  return undefined;
}

/**
 * English is left as it is, also around a name in another language: `isEnglish` says which words the search knows itself. What
 * is not known in the other languages, such as a name, is left out: it would only hide the action.
 */
export function inSearchWords(text: string, isEnglish: (word: string) => boolean): string {
  const said = wordsIn(text), english = said.filter(isEnglish).length;
  if (!said.some(word => HEBREW.test(word)) && english) return text;
  if (english > 1) return said.filter(word => !HEBREW.test(word)).join(' ');
  const found: string[] = [];
  let translated = false;
  for (let i = 0; i < said.length;) {
    let size = Math.min(LONGEST, said.length - i), word: string | undefined;
    while (size > 0 && !(word = meaning(said.slice(i, i + size)))) size -= 1;
    // "for the customer" says who it is for, not what is wanted
    if (word && found.length && FOR.test(said[i]) && !phrases().has(said.slice(i, i + size).join(' '))) found.push('for');
    // "rename cuenta bancaria": the English word says what to do, so the phrase only says to what
    if (word) { found.push(english ? word.replace(/^(?:add|create|new) /, '') : word); translated = true; } else if (isEnglish(said[i])) found.push(said[i]);
    i += Math.max(1, size);
  }
  return translated ? found.join(' ') : text;
}
