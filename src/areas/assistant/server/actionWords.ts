/**
 * A request for an action in Hebrew or Spanish, in the English words the search knows. The words are rows of the word table
 * (action-words.json), so another language or another way to say a thing is a row and not code.
 */
import { actionWordsRows } from '../../../locales/both/action-words';

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const LONGEST = 3;
/** Small words Hebrew writes together with the next one: "to the customer" is one word. */
const JOINED = /^[\u05d5\u05d4\u05dc\u05d1\u05de\u05e9\u05db]{1,2}(?=[\u05d0-\u05ea]{2,})/;
/** The joined letter that means "for" or "to". */
const FOR = /^\u05dc/;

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
  const all = phrases();
  const bare = (word: string, letters: number) => { const joined = JOINED.exec(word)?.[0]; return joined && joined.length >= letters ? word.slice(letters) : word; };
  return all.get(said.join(' ')) ?? all.get([bare(said[0], 1), ...said.slice(1)].join(' ')) ?? all.get(said.map(word => bare(word, 1)).join(' ')) ?? all.get(said.map(word => bare(word, 2)).join(' '));
}

/** English is left as it is. What is not known in the other languages, such as a name, is left out: it would only hide the action. */
export function inSearchWords(text: string): string {
  const said = wordsIn(text), found: string[] = [];
  for (let i = 0; i < said.length;) {
    let size = Math.min(LONGEST, said.length - i), word: string | undefined;
    while (size > 0 && !(word = meaning(said.slice(i, i + size)))) size -= 1;
    // "for the customer" says who it is for, not what is wanted
    if (word && found.length && FOR.test(said[i]) && !phrases().has(said.slice(i, i + size).join(' '))) found.push('for');
    if (word) found.push(word);
    i += Math.max(1, size);
  }
  return found.length ? found.join(' ') : text;
}
