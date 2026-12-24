/**
 * AI-assisted setup: what plain code reads from the files a person brings, before any model sees them.
 *
 * - `oldAccounts`: the accounts of the old system (a chart or trial balance), so the check knows every one has a place.
 * - `hidePrivateNames`: names of patients, students and the like are replaced ("Person 1"), so they never leave the app.
 */
import { setupFilesRows } from '../locales/both/setup-files';
import { parseCsv } from './csv';
import { plainWords, type OldAccount } from './setupPlan';

export interface SetupFile { name: string; text: string }

/** The words of both languages, as alternatives (`a|b`). */
const either = (row: keyof typeof setupFilesRows) => `(${setupFilesRows[row].en}|${setupFilesRows[row].he})`;
const words = (row: keyof typeof setupFilesRows, where: 'whole' | 'start' | 'anywhere' = 'anywhere') =>
  new RegExp(`${where === 'anywhere' ? '' : '^'}${either(row)}${where === 'whole' ? '$' : ''}`);

const NAME = words('columnName', 'whole');
const TYPE = words('columnType', 'whole');
const FIGURE = words('columnFigure');
const DATE = words('columnDate', 'start');
const PRIVATE = words('columnPrivate', 'whole');
const TOTAL = new RegExp(`^${either('totalRow')}( |$)`);

/** The type words of the usual accounting programs. An unknown word gives no type, never a guess. */
export function accountType(word: string): OldAccount['type'] {
  const w = plainWords(word);
  if (words('typeAsset', 'whole').test(w)) return 'asset';
  if (words('typeLiability', 'whole').test(w)) return 'liability';
  if (words('typeEquity', 'whole').test(w)) return 'equity';
  if (words('typeRevenue', 'whole').test(w)) return 'revenue';
  if (words('typeExpense', 'whole').test(w)) return 'expense';
  return undefined;
}

export function oldAccounts(files: readonly SetupFile[]): OldAccount[] {
  const found = new Map<string, OldAccount>();
  for (const file of files) {
    const [head = [], ...rows] = parseCsv(file.text);
    const columns = head.map(plainWords);
    const name = columns.findIndex(c => NAME.test(c)), type = columns.findIndex(c => TYPE.test(c));
    // a list of entries or of bank lines also has an account column: only a list of accounts has a type, or figures and no date
    if (name < 0 || (type < 0 && (!columns.some(c => FIGURE.test(c)) || columns.some(c => DATE.test(c))))) continue;
    for (const row of rows) {
      const text = row[name]?.trim();
      if (text && !TOTAL.test(plainWords(text)) && !found.has(plainWords(text))) found.set(plainWords(text), { name: text, ...(type >= 0 && accountType(row[type] ?? '') ? { type: accountType(row[type]) } : {}) });
    }
  }
  return [...found.values()];
}

const cell = (value: string) => (/[",\n;\t]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);

/** Each private person gets a number, the same one in every file; free text that names them is changed too. */
export function hidePrivateNames(files: readonly SetupFile[]): SetupFile[] {
  const numbers = new Map<string, string>();
  const read = files.map(file => {
    const rows = parseCsv(file.text), hidden = (rows[0] ?? []).flatMap((c, i) => (PRIVATE.test(plainWords(c)) ? [i] : []));
    for (const row of rows.slice(1)) for (const i of hidden) if (row[i]?.trim() && !numbers.has(row[i].trim())) numbers.set(row[i].trim(), `Person ${numbers.size + 1}`);
    return { file, rows, hidden };
  });
  // the longest name first, so "Ann Lee-Park" is not left as "Person 1-Park"
  const names = [...numbers.keys()].filter(n => n.length > 3).sort((a, b) => b.length - a.length);
  return read.map(({ file, rows, hidden }) => {
    const text = hidden.length ? rows.map((row, r) => row.map((value, i) => cell(r && hidden.includes(i) ? numbers.get(value.trim()) ?? '' : value)).join(',')).join('\n') : file.text;
    return { name: file.name, text: names.reduce((all, name) => all.replaceAll(name, numbers.get(name)!), text) };
  });
}
