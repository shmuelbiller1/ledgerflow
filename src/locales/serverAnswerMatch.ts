import { BASE_LANGUAGE, type Language } from './config';
import { loadAreaText } from './load';
import { bareSentence } from './serverSentence';
import { areaText, chosenLanguage, fillPlaceholders, type TextValues } from './table';
import { appShared } from './areas/app-shared';
import { booksShared } from './areas/books-shared';
import { importShared } from './areas/import-shared';
import { insightShared } from './areas/insight-shared';
import { peopleShared } from './areas/people-shared';
import { recordShared } from './areas/record-shared';
import { serverAnswersWords } from './areas/server-answers';
import { startupWords } from './areas/startup';
import { stockShared } from './areas/stock-shared';
import { taxShared } from './areas/tax-shared';
import { tradeShared } from './areas/trade-shared';

/**
 * Finds the row an answer was written from. A row without places is the same text; a row with places (`{name} is
 * already disposed of`) is a pattern, and what stood in its places is put into the other language's sentence.
 *
 * The `*-shared` areas are here because the server answers with them too: helpers it shares with the screens read their
 * sentences from those rows, in English on the server.
 */
const AREAS = [serverAnswersWords, appShared, booksShared, recordShared, tradeShared, stockShared, importShared, taxShared, insightShared, peopleShared, startupWords].map(area => area.name);

/** Brings the rows of `language` into the page. */
export async function serverAnswerRows(language: Language): Promise<void> {
  await Promise.all(AREAS.map(area => loadAreaText(language, area)));
}

interface Pattern { area: string; id: string; test: RegExp; names: string[]; words: string }

/** Places that hold what a person typed or a code: never read as one of the server's own words. */
const AS_IT_IS = /name|email|id\d?$|uid|number|date|key|url|path|address|currency|amount|cents|country|state|line$|month|year|text|unknown|target$/i;
const PLACE = /\{(\w+)\}/g;
const ANYTHING = '([\\s\\S]*?)';

let exact: Map<string, { area: string; id: string }> | undefined;
let patterns: Pattern[] = [];
/** `Forbidden: {sentence}`: read first, so what follows is found as the sentence it is. */
const starts: Pattern[] = [];
const START = /^[A-Z][\w -]*: \{\w+\}$/;
/** Rows that are only ever a part of a sentence (`draft`, `Invoice {number}`). */
const isWord = (id: string) => id.startsWith('aWord.');

function readRows(): Map<string, { area: string; id: string }> {
  if (exact) return exact;
  const found = new Map<string, { area: string; id: string }>();
  for (const area of AREAS) {
    for (const [id, row] of Object.entries(areaText(BASE_LANGUAGE, area) ?? {})) {
      const english = bareSentence(row);
      if (!english.includes('{')) { if (!found.has(english)) found.set(english, { area, id }); continue; }
      const names = [...english.matchAll(PLACE)].map(place => place[1]);
      const between = english.split(/\{\w+\}/);
      const words = between.reduce((longest, part) => part.length > longest.length ? part : longest, '');
      // a row that is nearly all places would match anything
      if (between.join('').replace(/[^A-Za-z]/g, '').length < 4) continue;
      // `{done} entries` has one word of its own: only a count may stand before it (and only an id after `Invoice {id}`), or it would match any text that ends so
      const oneWord = between.join(' ').split(/[^A-Za-z]+/).filter(Boolean).length < 2;
      const place = (index: number) => {
        if (index === names.length) return '';
        if (oneWord && index === 0 && !between[0]) return '(\\d[\\d,.]*)';
        return oneWord && /^(?:number|index|\w*[iI]d)$/.test(names[index]) ? '(\\S+)' : ANYTHING;
      };
      const plain = between.map((part, index) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + place(index));
      (START.test(english) ? starts : patterns).push({ area, id, names, words, test: new RegExp(`^${plain.join('')}$`) });
    }
  }
  // the row that says the most itself is the one the answer was written from
  const said = (row: Pattern) => row.test.source.replaceAll(ANYTHING, '').length;
  patterns = patterns.sort((a, b) => said(b) - said(a));
  exact = found;
  return found;
}

function textOf(area: string, id: string): string | undefined {
  const text = areaText(chosenLanguage(), area)?.[id];
  return text?.trim() ? text : undefined;
}

/** One value of a sentence: another sentence of the server, one of its words (`draft`), a count (`2 bills`) or a list of them. */
function valueText(name: string, value: string, depth: number): string {
  if (AS_IT_IS.test(name) || !/[a-z]/i.test(value)) return value;
  const start = /^\s*/.exec(value)?.[0] ?? '';
  const whole = value.trim();
  const said = sameText(whole) ?? listText(whole, sameText) ?? sentenceText(whole, depth + 1) ?? listText(whole, part => sentenceText(part, depth + 1));
  return said === undefined ? value : start + said + (/[^.]\.$/.test(whole) ? '.' : '');
}

const BETWEEN: Record<string, string> = { ', ': ', ', ' or ': ' או ', ' and ': ' ו', '; ': '; ' };

/** `owner or accountant`, `2 bills and 1 payment`: every part has to be known, or the list stays as it is. */
function listText(list: string, read: (part: string) => string | undefined): string | undefined {
  let out = '';
  for (const [index, part] of list.split(/(, | or | and |; )/).entries()) {
    if (index % 2) { out += BETWEEN[part]; continue; }
    const [, count, counted] = /^(\d[\d,]*) (\D.*)$/.exec(part) ?? [];
    const said = read(counted ?? part);
    if (said === undefined) return undefined;
    const words = !count ? said : count === '1' ? `${said} 1` : `${count} ${said}`;
    out += out.endsWith(' ו') && /^[\dA-Za-z]/.test(words) ? `-${words}` : words;
  }
  return out;
}

/** The row that is this text, word for word. */
function sameText(text: string): string | undefined {
  const rows = readRows();
  const same = rows.get(bareSentence(text)) ?? rows.get(text);
  return same ? bareSentence(textOf(same.area, same.id) ?? '') || undefined : undefined;
}

/** `currency: Required, lines.0.amount: Invalid input`: the checks of a form, each with the field it is about. */
function checksText(issues: string, depth: number): string {
  return issues.split(/, (?=[\w.[\]]+: )/).map(issue => {
    const [, field, problem] = /^([\w.[\]]+): ([\s\S]*)$/.exec(issue) ?? [];
    return field ? `${field}: ${sentenceText(problem, depth + 1) ?? problem}` : sentenceText(issue, depth + 1) ?? issue;
  }).join(', ');
}

function sentenceText(text: string, depth: number): string | undefined {
  if (depth > 4) return undefined;
  const same = sameText(text);
  if (same !== undefined) return same;
  const sentence = bareSentence(text);
  for (const row of [...starts, ...patterns]) {
    if (!sentence.includes(row.words) || (depth === 0 && isWord(row.id))) continue;
    const values = row.test.exec(sentence)?.slice(1);
    if (!values) continue;
    const other = textOf(row.area, row.id);
    if (!other) continue;
    const filled: TextValues = {};
    row.names.forEach((name, index) => { filled[name] ??= name === 'issues' ? checksText(values[index], depth) : valueText(name, values[index], depth); });
    return bareSentence(fillPlaceholders(other, filled));
  }
  return undefined;
}

/** The answer in the chosen language, or the same text when no row holds it. */
export function readServerAnswer(text: string): string {
  const said = sentenceText(text.trim(), 0);
  if (said === undefined) return text;
  return /[^.]\.$/.test(text.trim()) ? `${said}.` : said;
}
