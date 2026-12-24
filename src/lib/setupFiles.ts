/**
 * AI-assisted setup: what plain code reads from the files a person brings, before any model sees them.
 *
 * - `oldAccounts`: the accounts of the old system (a chart or trial balance), so the check knows every one has a place.
 * - `hidePrivateNames`: names of patients, students and the like are replaced ("Person 1"), so they never leave the app.
 */
import { parseCsv } from './csv';
import { plainWords, type OldAccount } from './setupPlan';

export interface SetupFile { name: string; text: string }

const NAME = /^(account|account name|name|ledger account|gl account|חשבון|שם חשבון|שם החשבון|כרטיס|שם כרטיס)$/;
const TYPE = /^(type|account type|class|סוג|סוג חשבון)$/;
const FIGURE = /balance|debit|credit|amount|יתרה|חובה|זכות/;
const DATE = /^(date|datum|תאריך)/;
const PRIVATE = /^(patient|patient name|student|student name|pupil|pupil name|resident|resident name|child|child name|donor|donor name|guest|guest name|member|member name|מטופל|מטופלת|שם מטופל|תלמיד|שם תלמיד|תורם|שם תורם)$/;

/** The type words of the usual accounting programs. An unknown word gives no type, never a guess. */
export function accountType(word: string): OldAccount['type'] {
  const w = plainWords(word);
  if (/^(asset|assets|bank|cash|accounts? receivable|a r|(other )?(current|fixed|non current) assets?|other assets?|inventory|prepayment|נכס|נכסים|בנק|מלאי)$/.test(w)) return 'asset';
  if (/^(liability|liabilities|accounts? payable|a p|credit card|(other )?(current|long term|non current) liabilit(y|ies)|other liabilit(y|ies)|loan|התחייבות|התחייבויות)$/.test(w)) return 'liability';
  if (/^(equity|capital|הון|הון עצמי)$/.test(w)) return 'equity';
  if (/^(revenue|revenues|income|sales|other income|הכנסה|הכנסות)$/.test(w)) return 'revenue';
  if (/^(expense|expenses|cost|costs|cost of goods( sold)?|cost of sales|direct costs|overhead|other expenses?|הוצאה|הוצאות|עלות המכר)$/.test(w)) return 'expense';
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
      if (text && !/^(total|totals|סה כ)( |$)/.test(plainWords(text)) && !found.has(plainWords(text))) found.set(plainWords(text), { name: text, ...(type >= 0 && accountType(row[type] ?? '') ? { type: accountType(row[type]) } : {}) });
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
