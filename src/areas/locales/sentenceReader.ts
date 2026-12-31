import { BASE_LANGUAGE, type Language } from './config';
import { bareSentence } from './serverSentence';
import { areaText, fillPlaceholders, type TextValues } from './table';

/**
 * Finds the row a sentence was written from. A row without places is the same text; a row with places (`{name} is
 * already disposed of`) is a pattern, and what stood in its places is put into the other language's sentence.
 *
 * The browser reads the server's answers with it (`serverAnswerMatch.ts`); the server reads the notices it also sends by
 * email (`src/server/services/noticeWords.ts`). Each gives its own areas, and has their columns in the table already.
 */
export type SentenceReader = (text: string, language: Language) => string;

interface Row { area: string; id: string }
interface Pattern extends Row { test: RegExp; names: string[]; words: string; own: number }
interface Rows { same: Map<string, Row>; patterns: Pattern[] }

/** Places that hold what a person typed or a code: never read as one of the server's own words. */
const AS_IT_IS = /name|email|id\d?$|uid|number|date|key|url|path|address|currency|amount|cents|country|state|line$|month|year|text|unknown|target$|title|who$|customer$/i;
const PLACE = /\{(\w+)\}/g;
const ANYTHING = '([\\s\\S]*?)';
/** `Forbidden: {sentence}`: read first, so what follows is found as the sentence it is. */
const START = /^[A-Z][\w -]*: \{\w+\}$/;
/** Rows that are only ever a part of a sentence (`draft`, `Invoice {number}`). */
const isWord = (id: string) => id.startsWith('aWord.');
/** What stands where a name would when there is none (`The customer`). */
const isNobody = (id: string) => id.startsWith('aNobody.');
const BETWEEN: Record<string, string> = { ', ': ', ', ' or ': ' או ', ' and ': ' ו', '; ': '; ' };

function readRows(areas: readonly string[]): Rows {
  const same = new Map<string, Row>();
  const starts: Pattern[] = [];
  const patterns: Pattern[] = [];
  for (const area of areas) {
    for (const [id, row] of Object.entries(areaText(BASE_LANGUAGE, area) ?? {})) {
      const english = bareSentence(row);
      if (!english.includes('{')) { if (!same.has(english)) same.set(english, { area, id }); continue; }
      const names = [...english.matchAll(PLACE)].map(place => place[1]);
      const between = english.split(/\{\w+\}/);
      // a row that is nearly all places would match anything
      if (between.join('').replace(/[^A-Za-z]/g, '').length < 4) continue;
      // `{done} entries` has one word of its own: only a count may stand before it, and only an id after `Invoice {id}`,
      // or it would match any text that ends or begins so
      const oneWord = between.join(' ').split(/[^A-Za-z]+/).filter(Boolean).length < 2;
      const place = (index: number) => {
        if (index === names.length) return '';
        if (oneWord && index === 0 && !between[0]) return '(\\d[\\d,.]*)';
        return oneWord && /^(?:number|index|\w*[iI]d)$/.test(names[index]) ? '(\\S+)' : ANYTHING;
      };
      const plain = between.map((part, index) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + place(index)).join('');
      (START.test(english) ? starts : patterns).push({
        area, id, names, test: new RegExp(`^${plain}$`), own: between.join('').length,
        words: between.reduce((longest, part) => part.length > longest.length ? part : longest, ''),
      });
    }
  }
  // the row that says the most itself is the one the text was written from
  return { same, patterns: [...starts, ...patterns.sort((a, b) => b.own - a.own)] };
}

export function sentenceReader(areas: readonly string[]): SentenceReader {
  let read: Rows | undefined;
  const rows = () => (read ??= readRows(areas));

  return (text, language) => {
    const textOf = (row: Row): string | undefined => {
      const other = areaText(language, row.area)?.[row.id];
      return other?.trim() ? other : undefined;
    };

    /** The row that is this text, word for word. */
    const sameText = (part: string): string | undefined => {
      const row = rows().same.get(bareSentence(part)) ?? rows().same.get(part);
      return row ? bareSentence(textOf(row) ?? '') || undefined : undefined;
    };

    /** `owner or accountant`, `2 bills and 1 payment`: every part has to be known, or the list stays as it is. */
    const listText = (list: string, read: (part: string) => string | undefined): string | undefined => {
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
    };

    /** One value of a sentence: another sentence, one of the server's words (`draft`), a count (`2 bills`) or a list of them. */
    const valueText = (name: string, value: string, depth: number): string => {
      const whole = value.trim();
      if (AS_IT_IS.test(name)) {
        const nobody = rows().same.get(whole);
        return nobody && isNobody(nobody.id) ? textOf(nobody) ?? value : value;
      }
      if (!/[a-z]/i.test(value)) return value;
      const said = sameText(whole) ?? listText(whole, sameText) ?? sentenceText(whole, depth + 1) ?? listText(whole, part => sentenceText(part, depth + 1));
      return said === undefined ? value : value.slice(0, value.length - value.trimStart().length) + said + (/[^.]\.$/.test(whole) ? '.' : '');
    };

    /** `currency: Required, lines.0.amount: Invalid input`: the checks of a form, each with the field it is about. */
    const checksText = (issues: string, depth: number): string => issues.split(/, (?=[\w.[\]]+: )/).map(issue => {
      const [, field, problem] = /^([\w.[\]]+): ([\s\S]*)$/.exec(issue) ?? [];
      return field ? `${field}: ${sentenceText(problem, depth + 1) ?? problem}` : sentenceText(issue, depth + 1) ?? issue;
    }).join(', ');

    function sentenceText(part: string, depth: number): string | undefined {
      if (depth > 4) return undefined;
      const same = sameText(part);
      if (same !== undefined) return same;
      const sentence = bareSentence(part);
      for (const row of rows().patterns) {
        if (!sentence.includes(row.words) || (depth === 0 && isWord(row.id))) continue;
        const values = row.test.exec(sentence)?.slice(1);
        const other = values && textOf(row);
        if (!values || !other) continue;
        const filled: TextValues = {};
        row.names.forEach((name, index) => { filled[name] ??= name === 'issues' ? checksText(values[index], depth) : valueText(name, values[index], depth); });
        return bareSentence(fillPlaceholders(other, filled));
      }
      return undefined;
    }

    const whole = text.trim();
    const stop = /[^.]\.$/.test(whole) ? '.' : '';
    /** Two rows written one after the other: `end` reads the second one (a row, word for word, unless told otherwise). */
    const pairText = (end: (part: string) => string | undefined): string | undefined => {
      for (const gap of [...whole.matchAll(/(?<=[a-z0-9)"”]\.) (?=[A-Z"“])/g)].reverse()) {
        const second = end(whole.slice(gap.index + 1));
        const first = second === undefined ? undefined : sentenceText(whole.slice(0, gap.index), 0);
        if (first !== undefined) return `${first}. ${second}`;
      }
      return undefined;
    };
    const said = sameText(whole) ?? pairText(sameText) ?? sentenceText(whole, 0) ?? pairText(part => sentenceText(part, 0));
    return said === undefined ? text : said + stop;
  };
}
