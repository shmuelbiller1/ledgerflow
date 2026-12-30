/**
 * Finds an action by the words a person or an assistant uses for it. Flo and connected assistants share it.
 * "Add a supplier" is vendor.create: people have their own names for things, and a word such as "add" or
 * "record" says that something new is wanted, not what.
 */
import type { AnyCommandDefinition } from '../commands/types';
import { byCodeUnit } from '../../lib/codeUnitOrder';
import { inSearchWords } from '../../areas/assistant/server/actionWords';

const wordsIn = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/** A plain-word spelling slip: one extra, missing or changed letter, or two letters swapped. */
function editDistanceAtMost(a: string, b: string, max: number): boolean {
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, prev2[j - 2] + 1);
      cur[j] = value;
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > max) return false;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length] <= max;
}

/** Close enough for plain words, not so loose that any word matches any other. */
function closeWord(a: string, b: string): boolean {
  if (a === b) return true;
  // English plain words only: other scripts and very short words are too easy to mistake for another.
  if (!/^[a-z]{5,}$/.test(a) || !/^[a-z]{5,}$/.test(b)) return false;
  if (Math.abs(a.length - b.length) > 1) return false;
  return editDistanceAtMost(a, b, 1);
}
const filler = new Set(['a', 'an', 'the', 'to', 'for', 'of', 'with', 'and', 'or', 'in', 'on', 'by', 'at', 'how', 'i', 'we', 'can', 'all', 'my', 'our', 'from', 'into', 'set', 'up', 'please', 'existing', 'wrong', 'between', 'across', 'two', 'it', 'is', 'that', 'this']);
/** Something new is wanted. Left out of what must match; puts the action that makes one first. */
const makingWords = new Set(['add', 'create', 'make', 'enter', 'record', 'register', 'new', 'write', 'start', 'open', 'give', 'put', 'buy', 'take', 'out']);
const MAKES = /\.(create|save|log|receive|request|placeservice)$/;

/** What people keep apart in their books. Each is a value of a label here ("dimension"), never an account or a set of books. */
const keptApart = new Set(['axis', 'axes', 'company', 'companies', 'entity', 'entities', 'world', 'branch', 'branches', 'property', 'properties', 'department', 'departments',
  'vehicle', 'vehicles', 'region', 'regions', 'class', 'classes', 'segment', 'segments', 'fund', 'funds', 'house', 'houses', 'label', 'labels']);
/** Something is to be taken back: an action that does not do that is the opposite of what was asked, however well the rest fits. */
const takingBack = new Set(['undo', 'undoing', 'void', 'cancel', 'delete', 'remove', 'reverse', 'unmatch', 'reopen']);

const synonyms = new Map<string, string[]>(Object.entries({
  move: ['recategorize', 'change'], reclassify: ['recategorize', 'change'], reassign: ['change'], assign: ['change'],
  project: ['dimension', 'label'], projects: ['dimension', 'label'], tag: ['label'], transactions: ['entries'],
  monthly: ['recurring'], repeat: ['recurring'], repeating: ['recurring'], schedule: ['recurring'],
  cancel: ['void'], remove: ['delete'],
  undo: ['reverse', 'void'], undoing: ['undo', 'reverse', 'void'], unmatch: ['reconcile'], reopen: ['undo'], allocating: ['allocate'], correct: ['edit', 'recategorize', 'update'], fix: ['edit', 'recategorize'],
  client: ['customer'], clients: ['customer'], supplier: ['vendor'], suppliers: ['vendor'],
  quote: ['estimate'], quotation: ['estimate'], sale: ['invoice'], sales: ['invoice'],
  expense: ['bill', 'journal'], expenses: ['bill', 'journal'], purchase: ['bill'], spent: ['bill', 'journal'], paid: ['payment'], pay: ['payment'], account: ['chartaccount'],
  entry: ['journal'], entries: ['journal'], product: ['inventoryitem'], products: ['inventoryitem'], item: ['inventoryitem'], stock: ['inventory'], goods: ['inventory'],
  hours: ['time'], staff: ['employee'], worker: ['employee'], equipment: ['asset'], refund: ['creditrefund'],
  memo: ['creditnote'], timesheet: ['time'], timesheets: ['time'], job: ['project'], reminder: ['tasks'], reminders: ['tasks'], split: ['spread', 'banklinesplit'], prepaid: ['spread'],
}));

/** What people also say for the actions used most, where the action's own sentence does not. */
const alsoKnownAs: Record<string, string> = {
  'bill.create': 'vendor expense purchase card cash bank branch property house label',
  'invoice.create': 'customer bill charge sell',
  'journal.create': 'manual contribution petty cash',
  'bill.spread': 'prepaid expense insurance split allocate months',
  'chartaccount.update': 'rename account',
  'document.save': 'receipt',
  'estimate.status': 'send quote',
  'invoice.email': 'send remind chase overdue late payment',
  'estimate.save': 'customer',
  'reconciliations.reconcile': 'undo match',
  'reconciliations.clear': 'undo',
  'chartaccount.create': 'bank checking savings category',
  'payment.receive': 'pay vendor bill customer invoice',
  'reconciliations.banklinesplit': 'transaction',
  'reconciliations.banklinedeposit': 'payout payouts shopify paypal square processor batch',
  'payment.creditrefund': 'customer money back',
  'creditnote.create': 'customer refund money back',
  'vendorcredit.create': 'vendor refund return debit note',
  'asset.placeservice': 'fixed equipment',
  'record.save': 'recurring monthly invoice bill customer',
  'invoice.delete': 'void', 'bill.delete': 'void',
};
const connecting = new Set(['from', 'for', 'to', 'of', 'with', 'by', 'in', 'on', 'at', 'i', 'we', 'that', 'between']);

/** "A supplier bill from March" is about a bill: the last thing named before a connecting word. */
function mainThing(words: string[], things: readonly string[]): string | undefined {
  const first = words.findIndex(word => things.includes(word));
  const stop = words.findIndex((word, i) => i > first && connecting.has(word));
  return words.slice(first, stop < 0 ? undefined : stop).filter(word => things.includes(word)).at(-1);
}

/** "Do not use it for a payment" says what the action is not for: those words must not find it. */
const whatItDoes = (sentence: string): string => sentence.replace(/\b(do not|don't|never) use\b[^.;]*/gi, ' ');

function search(commands: readonly AnyCommandDefinition[], words: string, options: { strict?: boolean } = {}): AnyCommandDefinition[] {
  const asked = [...new Set(wordsIn(words).filter(word => !filler.has(word)))];
  const things = asked.filter(word => !makingWords.has(word));
  const terms = things.length ? things : asked;
  const wantsNew = asked.some(word => makingWords.has(word)) || words.trim().toLowerCase().startsWith('new ');
  if (!terms.length) return [];
  // "pay a supplier": without a making word the first word says what to do
  const main = wantsNew ? terms.indexOf(mainThing(wordsIn(words), terms) ?? '') : 0;
  const scored = commands.map(command => {
    const name = wordsIn(command.name);
    const description = wordsIn(`${whatItDoes(command.describe.sentence)} ${alsoKnownAs[command.name] ?? ''}`);
    const score = terms.map(term => {
      const also = [...(synonyms.get(term) ?? [])];
      if (!synonyms.has(term)) for (const [key, values] of synonyms) if (closeWord(term, key)) { also.push(...values); break; }
      return Math.max(...[term, ...also].map(t => {
        const stem = t.length > 4 ? t.replace(/s$/, '') : t;
        if (name.includes(t)) return 8;
        if (name.some(word => word.startsWith(stem))) return 4;
        if (name.some(word => closeWord(t, word))) return 3;
        if (description.some(word => word.startsWith(stem))) return 1;
        if (description.some(word => closeWord(t, word))) return 1;
        return 0;
      }));
    });
    return { command, matched: score.filter(n => n > 0).length, score, total: 0 };
  }).filter(hit => terms.every((term, i) => !takingBack.has(term) || hit.score[i] > 0));
  const weight = terms.map((_, i) => Math.log(commands.length + 1) - Math.log(scored.filter(hit => hit.score[i] > 0).length + 1));
  for (const hit of scored) hit.total = hit.score.reduce((sum, n, i) => sum + n * weight[i], 0);
  const named = (hit: typeof scored[number]) => Number((hit.score[main] ?? 0) >= 4);
  const makes = (hit: typeof scored[number]) => Number(MAKES.test(hit.command.name));
  const rank = (hits: typeof scored) => hits.sort((a, b) => b.matched - a.matched
    || named(b) * (wantsNew ? makes(b) : 1) - named(a) * (wantsNew ? makes(a) : 1)
    || b.total - a.total || makes(b) - makes(a) || byCodeUnit(a.command.name, b.command.name));
  const exact = scored.filter(hit => hit.matched === terms.length);
  const loose = !exact.length && !options.strict && terms.length >= 3
    ? scored.filter(hit => hit.matched >= Math.min(3, Math.ceil(terms.length / 2))) : [];
  return rank(exact.length ? exact : loose).map(({ command }) => command);
}

const FOLLOWS = /\b(track|tracking|follow|keep apart)\b/;
const LABELS = 'dimension';

/** "Add a branch", "cost center", "track expenses by property and by project": these ask for a label or a value of one. */
function asksForLabel(words: string): boolean {
  const said = wordsIn(words.toLowerCase().replace(/\bcost cent(er|re)s?\b/g, 'department'));
  const things = said.filter(word => !filler.has(word) && !makingWords.has(word));
  if (things.length > 0 && things.every(word => keptApart.has(word))) return true;
  return FOLLOWS.test(words.toLowerCase()) && said.some((word, i) => (word === 'by' || word === 'per') && (keptApart.has(said[i + 1]) || /^projects?$/.test(said[i + 1] ?? '')));
}

const SHARES = /\b(split|divide|allocat\w*|share)\b/i;
/**
 * "Split the electricity bill between my houses": one document with a label on each line, not one spread over months. A request
 * that takes something back, or that names another kind of record ("split a payment"), is looked for as it was said.
 */
function sharedOverLabels(words: string, names: ReadonlySet<string>): string | undefined {
  const said = wordsIn(words);
  if (!SHARES.test(words) || !said.some(word => keptApart.has(word)) || /\b(bank|transactions?|deposits?|months?)\b/i.test(words) || said.some(word => takingBack.has(word))) return undefined;
  const isInvoice = (word: string) => /^invoices?$/.test(word), isBill = (word: string) => /^(bills?|expenses?|suppliers?|vendors?)$/.test(word);
  const another = said.some(word => (names.has(word) || names.has(word.replace(/s$/, ''))) && !isInvoice(word) && !isBill(word) && !SHARES.test(word) && !keptApart.has(word) && !makingWords.has(word) && !filler.has(word));
  if (another) return undefined;
  return said.some(isInvoice) && !said.some(isBill) ? 'create invoice' : 'create bill';
}

const alsoSaid = new Set(Object.values(alsoKnownAs).flatMap(wordsIn));

export function findActions(commands: readonly AnyCommandDefinition[], said: string, options: { strict?: boolean } = {}): AnyCommandDefinition[] {
  const names = new Set(commands.flatMap(command => wordsIn(command.name)));
  const words = inSearchWords(said, word => makingWords.has(word) || synonyms.has(word) || takingBack.has(word) || names.has(word) || alsoSaid.has(word));
  return search(commands, asksForLabel(words) ? LABELS : sharedOverLabels(words, names) ?? words, options);
}
