/**
 * Finding entries by label, for the search box, the command search and saved views (#1319 LAB-1..4, 7). It asks the
 * same three questions the reports' filter does (labelExpression.ts) and with the same helpers: which value a line
 * carries (`storedLineDimension`), the parts of a line split over values (`linePartDimensions`), and the values beneath
 * one in the label's tree (`withDescendants`). A new screen that looks for a label uses this, never its own reading.
 *
 * It differs from a report's filter in one way: a report refuses what it cannot answer exactly, a search shows what it finds.
 */
import type { DimensionNode, Transaction, TransactionLine } from '../types';
import { DEFAULT_WORKSPACE_DIMENSIONS, labelName, labelValueNodes, stableLabelValue, storedLineDimension } from './dimensionUtils';
import {
  formatLabelExpression, LABEL_UNASSIGNED, LabelExpressionError, parseLabelExpression, resolveLabelExpression, scopeCashEntriesToExpression,
  type LabelCatalog, type LabelClause, type ResolvedLabelExpression,
} from './labelExpression';
import { lineAllocationParts, linePartDimensions } from './labelShares';
import { ancestors, withDescendants } from './labelTree';
import { lineAmount } from './txFilters';
import { normalizeSearchText, unquoteSearchValue } from './textNormalization';

type Entry = { lines?: readonly TransactionLine[] };
/** the value a line carries for a label; an old entry may name its project on the entry itself */
const valueOn = (part: TransactionLine, tx: Transaction, dimensionId: string) =>
  storedLineDimension(part, tx, dimensionId) || (dimensionId === 'project' && tx.project) || null;
const LINE_FIELDS = ['class', 'location', 'project', 'department'] as const;
const key = (dimensionId: string) => normalizeSearchText(dimensionId).trim();

/** Whether a name holds the words typed. A number typed is a whole number: "house-1" is not "house-10". */
export function labelTextMatches(name: string, typed: string): boolean {
  const text = normalizeSearchText(name);
  const wanted = normalizeSearchText(typed).trim();
  if (!wanted) return false;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    const cutsAhead = /\d$/.test(wanted) && /\d/.test(text[at + wanted.length] || '');
    const cutsBefore = /^\d/.test(wanted) && /\d/.test(text[at - 1] || '');
    if (!cutsAhead && !cutsBefore) return true;
  }
  return false;
}

type KnownValue = { id: string; name: string };
/** What each stored value is (its id and the name people read), remembered per list of values: a list is replaced, never changed in place. */
const knownValues = new WeakMap<readonly DimensionNode[], (raw: string, label: string) => KnownValue>();
function valueReader(nodes: readonly DimensionNode[]): (raw: string, label: string) => KnownValue {
  const ready = knownValues.get(nodes);
  if (ready) return ready;
  const byId = new Map<string, DimensionNode>();
  for (const n of nodes) { const at = JSON.stringify([key(n.dimensionId), n.id]); if (!byId.has(at)) byId.set(at, n); }
  const seen = new Map<string, KnownValue>();
  const read = (raw: string, label: string): KnownValue => {
    const at = JSON.stringify([label, raw]);
    let value = seen.get(at);
    if (!value) {
      const node = byId.get(at);
      // an id is that value; anything else (a name, an alias, a path) goes through the shared, slower reading
      value = node ? { id: node.id, name: node.description || node.id } : { id: stableLabelValue(raw, label, nodes), name: labelName(nodes, label, raw) };
      seen.set(at, value);
    }
    return value;
  };
  knownValues.set(nodes, read);
  return read;
}

/** One label asked for in the search box: `property:house-1`, or `-property:house-1` to leave it out. */
export interface LabelAsk { dimensionId: string; text: string; exclude: boolean }

export interface LabelSearch {
  /** does the entry carry a value with these words in its name (or one beneath it), on this label or on any? */
  finds(entry: Entry, text: string, dimensionId?: string): boolean;
  /** does it meet every label asked for? Two values of one label: either; two labels: both on the same line (or part) */
  meets(entry: Entry, asks: readonly LabelAsk[]): boolean;
}

/** `near`: how a misspelt name is told, tried only when no value has the words and they hold no number. */
export function createLabelSearch(nodes: readonly DimensionNode[], near?: (typed: string, name: string) => boolean): LabelSearch {
  const answers = new Map<string, Map<string, Set<string>>>();
  /** per label, the ids of the values that answer the words, with everything beneath them */
  const idsFor = (text: string) => {
    const known = answers.get(text);
    if (known) return known;
    const names = (n: DimensionNode) => [n.description || '', ...(n.aliases || [])];
    let hits = nodes.filter(n => key(n.id || '') === text || names(n).some(name => labelTextMatches(name, text)));
    if (!hits.length && near && !/\d/.test(text)) hits = nodes.filter(n => near(text, normalizeSearchText(n.description || '')));
    const byLabel = new Map<string, Set<string>>();
    for (const n of hits) byLabel.set(n.dimensionId, (byLabel.get(n.dimensionId) || new Set()).add(n.id));
    const found = new Map([...byLabel].map(([dimensionId, ids]) => [key(dimensionId), withDescendants(nodes, dimensionId, ids)]));
    answers.set(text, found);
    return found;
  };
  const known = new Set(nodes.map(n => n.id));
  const read = valueReader(nodes);
  /** the answer for each value, per label and words: a search asks for the same few values at every entry */
  const verdicts = new Map<string, Map<string, Map<string, boolean>>>();
  const answersTo = (raw: string, dimensionId: string, text: string): boolean => {
    let byLabel = verdicts.get(text);
    if (!byLabel) verdicts.set(text, byLabel = new Map());
    let byValue = byLabel.get(dimensionId);
    if (!byValue) byLabel.set(dimensionId, byValue = new Map());
    let verdict = byValue.get(raw);
    if (verdict === undefined) {
      const label = key(dimensionId);
      const { id, name } = read(raw, label);
      const ids = idsFor(text).get(label);
      // a path under a value ("C1/Shoes") is beneath it too
      verdict = Boolean(ids && (ids.has(id) || (!known.has(id) && [...ids].some(parent => id.startsWith(`${parent}/`))))) || labelTextMatches(name, text);
      byValue.set(raw, verdict);
    }
    return verdict;
  };
  const carries = (part: TransactionLine, tx: Transaction, dimensionId: string, text: string): boolean => {
    const raw = valueOn(part, tx, dimensionId);
    return raw ? answersTo(raw, dimensionId, text) : text === key(LABEL_UNASSIGNED);
  };
  /** a label written as a tag, `property:house-1`; the line's own value for that label comes first */
  const tagAnswers = (tag: string, own: Record<string, string> | undefined, text: string): boolean => {
    const at = tag ? tag.indexOf(':') : -1;
    if (at < 1) return false;
    const label = key(tag.slice(0, at));
    return !own?.[label] && Boolean(tag.slice(at + 1).trim()) && answersTo(tag.slice(at + 1).trim(), label, text);
  };
  /** any label of the line: its own values, a split one's shares in place of those they name, else the entry's */
  const lineAnswers = (line: TransactionLine, entryLabels: Record<string, string> | undefined, text: string): boolean => {
    const own = line.dimensions;
    const split = Array.isArray(line.splitAllocations) && line.splitAllocations.length ? line.splitAllocations : null;
    // weights that share nothing out leave the line whole (labelShares.ts)
    const weights = split?.map(a => Number(a?.weight) || 0);
    const shares = weights?.every(w => w >= 0) && weights.some(w => w > 0) ? split : null;
    // the line's own value stands for every share that names none
    const shared = (label: string) => Boolean(shares?.every(a => a?.dimensions?.[label]));
    if (shares) for (const share of shares) for (const label in share?.dimensions) if (share.dimensions[label] && answersTo(share.dimensions[label], label, text)) return true;
    if (own) for (const label in own) if (own[label] && !shared(label) && answersTo(own[label], label, text)) return true;
    for (const label of LINE_FIELDS) if (line[label] && !own?.[label] && !shared(label) && answersTo(line[label]!, label, text)) return true;
    if (line.tags) for (const tag of line.tags) if (tagAnswers(tag, own, text)) return true;
    if (entryLabels) for (const label in entryLabels) {
      if (entryLabels[label] && !own?.[label] && !(line as unknown as Record<string, unknown>)[label] && !shared(label) && answersTo(entryLabels[label], label, text)) return true;
    }
    return false;
  };

  return {
    finds(entry, typed, dimensionId) {
      const text = normalizeSearchText(typed).trim();
      if (!text || !entry.lines) return false;
      const tx = entry as Transaction;
      if (dimensionId) {
        const label = key(dimensionId);
        return entry.lines.some(line => linePartDimensions(line, [label]).some(part => carries(part, tx, label, text)));
      }
      const entryLabels = (tx as { dimensions?: Record<string, string> }).dimensions;
      for (const line of entry.lines) if (lineAnswers(line, entryLabels, text)) return true;
      if (tx.tags?.some(tag => tagAnswers(tag, undefined, text))) return true;
      return LINE_FIELDS.some(f => { const raw = tx[`${f}Id` as 'projectId']; return Boolean(raw) && answersTo(raw!, f, text); });
    },
    meets(entry, asks) {
      const tx = entry as Transaction;
      const wanted = new Map<string, string[]>();
      for (const a of asks) if (!a.exclude) wanted.set(key(a.dimensionId), [...(wanted.get(key(a.dimensionId)) || []), normalizeSearchText(a.text).trim()]);
      if (asks.some(a => a.exclude && this.finds(entry, a.text, a.dimensionId))) return false;
      const labels = [...wanted.keys()];
      return !labels.length || (entry.lines || []).some(line => linePartDimensions(line, labels)
        .some(part => labels.every(label => wanted.get(label)!.some(text => carries(part, tx, label, text)))));
    },
  };
}

export type SearchLabels = ReadonlyArray<{ id: string; name?: string }>;
/** The labels a search understands: the workspace's own, and the usual ones an entry may carry before any is set up. */
export function searchLabelsOf(own: SearchLabels | null | undefined): SearchLabels {
  // a label the workspace named "Project" is its own, whatever its id
  const taken = new Set((own || []).flatMap(d => [key(d.id), key(d.name || '')]));
  return [...[...DEFAULT_WORKSPACE_DIMENSIONS, { id: 'department', name: 'Department' }].filter(d => !taken.has(d.id)), ...(own || [])];
}
/** The search box's own words before a colon: a label of the same name does not take them over. */
export const SEARCH_WORDS: ReadonlySet<string> = new Set(['category', 'account', 'type', 'status', 'payee', 'vendor', 'customer', 'tag', 'code', 'id', 'min', 'max', 'is']);
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Takes the labels out of what was typed: `property:house-1 gas` asks for the label Property and leaves "gas". A label is
 * named by its id or its name in the workspace ("Cost center" also as cost-center). `reserved` are the search box's own
 * words (type:, status:, …), which keep their meaning when a label has the same name.
 */
export function readLabelAsks(typed: string, labels: SearchLabels, reserved: ReadonlySet<string> = SEARCH_WORDS): { asks: LabelAsk[]; rest: string } {
  const names = new Map<string, string>();
  const spoken = (s: string) => key(s).split(/[\s_-]+/).filter(Boolean).join(' ');
  for (const d of labels) if (d.name && !names.has(spoken(d.name))) names.set(spoken(d.name), d.id);
  for (const d of labels) names.set(spoken(d.id), d.id);
  for (const word of [...names.keys()]) if (!word || reserved.has(word)) names.delete(word);
  if (!names.size || !typed.includes(':')) return { asks: [], rest: typed };
  const words = [...names.keys()].sort((a, b) => b.length - a.length).map(w => escaped(w).split(' ').join('[\\s_-]+'));
  const ask = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}_])(-?)(${words.join('|')}):\\s*("[^"]*"|'[^']*'|[\\p{L}\\p{M}\\p{N}_./*#&-]+)`, 'giu');
  const asks: LabelAsk[] = [];
  const rest = typed.replace(ask, (_all, minus: string, name: string, value: string) => {
    // "homes/*" is what the box used to suggest: everything beneath a value is always taken in
    const text = unquoteSearchValue(value).replace(/\/?\*$/, '').trim();
    if (text) asks.push({ dimensionId: names.get(spoken(name))!, text, exclude: Boolean(minus) });
    return ' ';
  });
  return { asks, rest: rest.replace(/\s+/g, ' ').trim() };
}

/**
 * What a saved view keeps of a typed search: the labels in the reports' own text form, by value id, so a renamed value is
 * still found; and the other words. A label whose value is not in the workspace's list stays in the words.
 */
export function savedLabelsOf(typed: string, catalog: LabelCatalog, reserved?: ReadonlySet<string>): { labels?: string; searchTerm: string } {
  const { asks, rest } = readLabelAsks(typed, catalog.dimensions, reserved);
  const clauses = new Map<string, LabelClause>();
  for (const a of asks) {
    const text = normalizeSearchText(a.text);
    const own = catalog.nodes.filter(n => key(n.dimensionId) === key(a.dimensionId));
    const values = own.filter(n => key(n.id) === text || [n.description || '', ...(n.aliases || [])].some(name => labelTextMatches(name, text))).map(n => n.id);
    if (!values.length) return { searchTerm: typed.trim() };
    // a value beneath another that answered is taken in with it, and need not be named
    const under = new Set(values.flatMap(v => [...withDescendants(own, own[0].dimensionId, [v])].filter(id => id !== v)));
    const id = `${key(a.dimensionId)}:${a.exclude}`;
    const before = clauses.get(id)?.values || [];
    clauses.set(id, { dimensionId: a.dimensionId, values: [...new Set([...before, ...values.filter(v => !under.has(v))])], beneath: true, ...(a.exclude ? { exclude: true } : {}) });
  }
  if (!clauses.size) return { searchTerm: typed.trim() };
  const labels = formatLabelExpression({ clauses: [...clauses.values()] });
  // more values than one filter may name: the view keeps the words, which it reads as the search box does
  return resolveSavedLabels(labels, catalog).problem ? { searchTerm: typed.trim() } : { labels, searchTerm: rest };
}

/** The text a saved view keeps for labels picked by name: by value id where the workspace knows the value. */
export function savedLabelsText(rows: ReadonlyArray<{ dimensionId: string; value: string; beneath?: boolean }>, nodes: readonly DimensionNode[]): string | undefined {
  const clauses = rows.filter(r => r.dimensionId && r.value.trim()).map((r): LabelClause => {
    const { byId, byName } = labelValueNodes(r.value, r.dimensionId, nodes);
    const node = byId || (byName.length === 1 ? byName[0] : null);
    return { dimensionId: r.dimensionId, values: [node?.id || r.value.trim()], ...(node && r.beneath !== false ? { beneath: true } : {}) };
  });
  return clauses.length ? formatLabelExpression({ clauses }) : undefined;
}

/** A saved view's labels against the workspace as it is now; `problem` says why they can no longer be read. */
export function resolveSavedLabels(labels: string | undefined, catalog: LabelCatalog): { expr: ResolvedLabelExpression | null; problem?: string } {
  if (!labels) return { expr: null };
  try {
    return { expr: resolveLabelExpression(parseLabelExpression(labels), catalog) };
  } catch (error) {
    if (error instanceof LabelExpressionError) return { expr: null, problem: error.message };
    throw error;
  }
}

/** Whether an entry has a line (or part of one) that meets a saved view's labels, and none that it leaves out. */
export function entryMeetsLabels(entry: Entry, expr: ResolvedLabelExpression): boolean {
  const labels = expr.clauses.map(c => key(c.dimensionId));
  const covered = coverage(entry as Transaction, expr, labels);
  const parts = (entry.lines || []).flatMap(line => linePartDimensions(line, labels));
  if (expr.clauses.some((c, i) => c.exclude && parts.some(part => covered(part, i)))) return false;
  return expr.clauses.every(c => c.exclude) || parts.some(part => expr.clauses.every((c, i) => c.exclude || covered(part, i)));
}

/** The line's parts, with their share of its amounts, that meet a saved view's labels. */
export function labelledParts(line: TransactionLine, tx: Transaction, expr: ResolvedLabelExpression): TransactionLine[] {
  const labels = expr.clauses.map(c => key(c.dimensionId));
  const covered = coverage(tx, expr, labels);
  return lineAllocationParts(line, labels, expr.homeCurrency ? lineAmount(line, tx, expr.homeCurrency) : undefined)
    .filter(part => expr.clauses.every((c, i) => covered(part, i) !== c.exclude));
}

/** The lines of an entry whose cash is the view's: the Cash flow report's rule, and where that cannot say, only the lines labelled so. */
export function labelledCash(tx: Transaction, expr: ResolvedLabelExpression): TransactionLine[] {
  try {
    return scopeCashEntriesToExpression([tx], expr)[0]?.lines || [];
  } catch (error) {
    if (error instanceof LabelExpressionError) return (tx.lines || []).flatMap(line => labelledParts(line, tx, expr));
    throw error;
  }
}

/** Whether a line part's value is one a clause covers. */
function coverage(tx: Transaction, expr: ResolvedLabelExpression, labels: readonly string[]) {
  const read = valueReader(expr.nodes);
  return (part: TransactionLine, i: number) => {
    const raw = valueOn(part, tx, labels[i]);
    const { keys, beneath } = expr.clauses[i];
    if (!raw) return keys.has('');
    const id = read(raw, labels[i]).id.normalize('NFC').toLowerCase().trim();
    // "Unassigned" written on a line is no value, unless the workspace has one of that name
    if (keys.has(id) || (raw === LABEL_UNASSIGNED && keys.has('') && !expr.nodes.some(n => n.id === raw))) return true;
    return beneath && id.includes('/') && [...keys].some(parent => parent && id.startsWith(`${parent}/`));
  };
}

/** For a table by label: the names of the values above the one a line carries, nearest first, remembered per value. */
export function levelsAbove(nodes: readonly DimensionNode[]): (tx: Transaction, line: TransactionLine, dimensionId: string) => string[] {
  const known = new Map<string, string[]>();
  return (tx, line, dimensionId) => {
    const raw = storedLineDimension(line, tx, dimensionId);
    if (!raw) return [];
    const memo = JSON.stringify([dimensionId, raw]);
    const above = known.get(memo) ?? ancestors(nodes, dimensionId, stableLabelValue(raw, dimensionId, nodes)).map(n => n.description || n.id);
    known.set(memo, above);
    return above;
  };
}
