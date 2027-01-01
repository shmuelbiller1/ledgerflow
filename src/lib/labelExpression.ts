/**
 * RCC-1 (report-consumer contract): one label filter for every report, screen, export and Flo answer.
 *
 * A filter is a list of clauses that must all hold (an intersection). Each clause names one label and one or
 * more of its values: a line that carries any of them meets it (a union), or — for an exclusion — a line that
 * carries none of them does. A value written with a trailing `*` also takes in every value beneath it in the
 * label's tree (labelTree.ts `descendants`). A line split across values (`splitAllocations`) is first cut into
 * its allocation parts in whole cents (labelShares.ts `lineAllocationParts`), and each part is tested on its own,
 * so a split line contributes exactly the share of the values the filter covers and never more.
 *
 * Text form, as the `labels` query parameter takes it (clauses separated by `;`, values by `|`):
 *
 *   vehicle=V1|V2;project=LAUNCH;department!=SALES;region=NORTH*
 *
 * `\` escapes any of `; | = ! * \` inside a name or value.
 *
 * Whatever cannot be computed correctly is refused, never approximated: an unknown label, a value the label
 * does not have, two separate clauses on one label (a line carries one value per label, so "P1 and P2" as an
 * intersection is always empty — the caller must say whether they meant either of them), `*` on a value with
 * nothing to expand from, or a form a report has declared it cannot honour.
 */
import type { DimensionNode, Transaction, TransactionLine } from '../types';
import { stableLabelValue, storedLineDimension, valuesSharingName } from './dimensionUtils';
import { isPostable, lineAmount } from './txFilters';
import { lineAllocationParts } from './labelShares';
import { allocateCents } from './Allocation';
import { descendants } from './labelTree';
import { recordShared } from '../locales/areas/record-shared';

export interface LabelClause {
  dimensionId: string;
  values: string[];
  /** a line meets the clause when it carries none of the values */
  exclude?: boolean;
  /** each value also takes in every value beneath it */
  beneath?: boolean;
}

export interface LabelExpression { clauses: LabelClause[] }

/** What a report can honour; anything outside it is refused with LABEL_UNSUPPORTED. */
export interface LabelSupport {
  /** more than one clause (an intersection across labels) */
  intersection: boolean;
  /** more than one value in a clause */
  union: boolean;
  exclusion: boolean;
  /** `*`: a value and every value beneath it */
  hierarchy: boolean;
  /** split lines count only the covered share (always true for the line-based engine below) */
  allocations: boolean;
}

export const FULL_LABEL_SUPPORT: LabelSupport = { intersection: true, union: true, exclusion: true, hierarchy: true, allocations: true };
export const SINGLE_LABEL_SUPPORT: LabelSupport = { intersection: false, union: false, exclusion: false, hierarchy: false, allocations: true };

export type LabelExpressionErrorCode = 'LABEL_SYNTAX' | 'LABEL_UNKNOWN' | 'LABEL_AMBIGUOUS' | 'LABEL_UNSUPPORTED';

export class LabelExpressionError extends Error {
  constructor(readonly code: LabelExpressionErrorCode, message: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'LabelExpressionError';
  }
}

export const LABEL_LIMITS = { clauses: 8, values: 50, text: 2000 } as const;

const SPECIAL = new Set([';', '|', '=', '!', '*', '\\']);

function splitEscaped(text: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) { cur += ch + text[i + 1]; i++; continue; }
    if (ch === sep) { out.push(cur); cur = ''; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

const unescape = (s: string) => s.replace(/\\(.)/g, '$1');
const escape = (s: string) => [...s].map(ch => (SPECIAL.has(ch) ? `\\${ch}` : ch)).join('');

/**
 * Is the character at `index` escaped? Only an odd run of backslashes before it escapes it: `\\` is a literal
 * backslash, so in `Dept\\!=` (the label `Dept\` excluded) the `!` is the operator's (owner review on #1349: the
 * check looked at one character, read that as `\!` and turned the exclusion into an include of label `Dept\!`).
 */
function escapedAt(text: string, index: number): boolean {
  let run = 0;
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) run++;
  return run % 2 === 1;
}

/** The first unescaped `=` (or `!=`) in a clause. */
function operatorAt(clause: string): { at: number; exclude: boolean } | null {
  for (let i = 0; i < clause.length; i++) {
    if (clause[i] === '\\') { i++; continue; }
    if (clause[i] === '=') return clause[i - 1] === '!' && !escapedAt(clause, i - 1) ? { at: i - 1, exclude: true } : { at: i, exclude: false };
  }
  return null;
}

/** Reads the text form. Syntax only: whether the labels exist is `resolveLabelExpression`'s job. */
export function parseLabelExpression(text: string): LabelExpression {
  if (typeof text !== 'string' || !text.trim()) throw new LabelExpressionError('LABEL_SYNTAX', 'The label filter is empty');
  if (text.length > LABEL_LIMITS.text) throw new LabelExpressionError('LABEL_SYNTAX', `The label filter is longer than ${LABEL_LIMITS.text} characters`);
  const clauses: LabelClause[] = [];
  for (const raw of splitEscaped(text, ';')) {
    const clause = raw.trim();
    if (!clause) continue;
    const op = operatorAt(clause);
    if (!op) throw new LabelExpressionError('LABEL_SYNTAX', `"${clause}" needs label=value or label!=value`);
    const name = unescape(clause.slice(0, op.at)).trim();
    const right = clause.slice(op.at + (op.exclude ? 2 : 1));
    if (!name) throw new LabelExpressionError('LABEL_SYNTAX', `"${clause}" does not name a label`);
    const parts = splitEscaped(right, '|').map(v => v.trim());
    if (!parts.some(Boolean)) throw new LabelExpressionError('LABEL_SYNTAX', `"${clause}" does not name a value`);
    // `P1|` or `P1||P2`: a value went missing on the way, so the filter is refused rather than read without it
    if (!parts.every(Boolean)) throw new LabelExpressionError('LABEL_SYNTAX', `"${clause}" has an empty value`);
    // `*` at the end (unescaped) of every value, or of none: a mixed clause is two clauses
    const starred = parts.map(v => v.endsWith('*') && !escapedAt(v, v.length - 1));
    if (starred.some(Boolean) && !starred.every(Boolean)) {
      throw new LabelExpressionError('LABEL_SYNTAX', `"${clause}": put * on every value of the clause or on none (write the others as their own clause)`);
    }
    const values = parts.map((v, i) => unescape(starred[i] ? v.slice(0, -1) : v).trim()).filter(Boolean);
    if (values.length !== parts.length) throw new LabelExpressionError('LABEL_SYNTAX', `"${clause}" has an empty value`);
    clauses.push({ dimensionId: name, values, ...(op.exclude ? { exclude: true } : {}), ...(starred[0] ? { beneath: true } : {}) });
  }
  if (!clauses.length) throw new LabelExpressionError('LABEL_SYNTAX', 'The label filter is empty');
  if (clauses.length > LABEL_LIMITS.clauses) throw new LabelExpressionError('LABEL_SYNTAX', `At most ${LABEL_LIMITS.clauses} label clauses`);
  if (clauses.reduce((n, c) => n + c.values.length, 0) > LABEL_LIMITS.values) throw new LabelExpressionError('LABEL_SYNTAX', `At most ${LABEL_LIMITS.values} label values`);
  return { clauses };
}

/** The text form, canonical: the same filter always gives the same text (cache keys, scope rows). */
export function formatLabelExpression(expr: LabelExpression): string {
  return expr.clauses
    .map(c => `${escape(c.dimensionId)}${c.exclude ? '!=' : '='}${c.values.map(v => `${escape(v)}${c.beneath ? '*' : ''}`).join('|')}`)
    .join(';');
}

type ScreenLabel = { dimensionId: string; value: string; beneath?: boolean };
/** The screens' filter (`labelDimension` + `labelValue`, and the labels a person added beside it) as an expression. */
export function singleLabelExpression(filter: (ScreenLabel & { and?: readonly ScreenLabel[] }) | null | undefined): LabelExpression | null {
  if (!filter || !filter.dimensionId || !filter.value) return null;
  return { clauses: [filter, ...(filter.and || [])].map(f => ({ dimensionId: f.dimensionId, values: [f.value], ...(f.beneath ? { beneath: true } : {}) })) };
}

export interface LabelCatalog {
  dimensions: ReadonlyArray<{ id: string; name?: string; isWorld?: boolean }>;
  nodes: readonly DimensionNode[];
  /**
   * The books' currency. A split line with no stored home amount is split after conversion in it, so its parts add
   * back to the whole line's converted amount (lineAllocationParts). Without it, parts are converted one by one.
   */
  homeCurrency?: string;
  /** labels without a list of values of their own: `nodes` may name some (the projects), and other text is a value too */
  free?: readonly string[];
}

export interface ResolvedClause {
  dimensionId: string;
  dimensionName: string;
  /** the company (world) label: its cash filter narrows by labelled cash and never refuses the report */
  isWorld?: boolean;
  /** the values as written, resolved to node ids where a node knows them */
  values: string[];
  /** every value the clause covers (beneath included), compared NFC-lowercased */
  keys: ReadonlySet<string>;
  exclude: boolean;
  beneath: boolean;
  /** how many values `*` added */
  expandedCount: number;
}

export interface ResolvedLabelExpression {
  clauses: ResolvedClause[];
  /** canonical text form */
  text: string;
  /** in words, e.g. "Property is P1 or P2; Department is not Sales" */
  description: string;
  nodes: readonly DimensionNode[];
  /** the books' currency the filter was resolved for (LabelCatalog) */
  homeCurrency?: string;
}

const norm = (s: string) => s.normalize('NFC').toLowerCase().trim();

/**
 * A typed or stored value's node id: an exact id first, else the one value whose name or alias it is. A name or alias
 * two values share (and no value has as its id) is refused (LABEL_AMBIGUOUS): picking one would move the other's
 * figures into it, or merge both (Codex on #1349).
 */
function stableFilterValue(raw: string, dimensionId: string, dimensionName: string, own: readonly DimensionNode[], whose: 'filter' | 'line'): string {
  // the whole value, or a path's root (`Twin/Unit` with two values named Twin: Codex P1 on #1349 — the path fallback
  // took the first, so P2's unit counted as P1's)
  const byName = valuesSharingName(raw, dimensionId, own);
  if (byName.length > 1) {
    const named = byName.map(n => `${n.description || n.id} [${n.id}]`).join(', ');
    throw new LabelExpressionError('LABEL_AMBIGUOUS', whose === 'filter'
      ? `"${raw}" names more than one value of ${dimensionName} (${named}). Filter by the value's code instead.`
      : `A line carries ${dimensionName} "${raw}", which names more than one value (${named}), so it cannot be said which value that line is. Give one of them another name or alias, then filter again.`,
      { label: dimensionId, value: raw, candidates: byName.map(n => n.id) });
  }
  return stableLabelValue(raw, dimensionId, own);
}

/** The value a line without one has (getLineDimension); a filter may name it to select the unlabelled lines. */
export const LABEL_UNASSIGNED = 'Unassigned';

/**
 * Checks a filter against the workspace's labels and what the report can honour. Throws LabelExpressionError
 * (a 400 for the routes, a clarification for Flo) rather than computing a total for something else.
 */
export function resolveLabelExpression(expr: LabelExpression, catalog: LabelCatalog, support: LabelSupport = FULL_LABEL_SUPPORT): ResolvedLabelExpression {
  const unsupported = (what: string) => { throw new LabelExpressionError('LABEL_UNSUPPORTED', `This report cannot filter by ${what}`); };
  if (expr.clauses.length > 1 && !support.intersection) unsupported('more than one label clause');
  const seen = new Map<string, number>();
  const clauses: ResolvedClause[] = expr.clauses.map(c => {
    if (c.values.length > 1 && !support.union) unsupported('several values of one label');
    if (c.exclude && !support.exclusion) unsupported('an exclusion (!=)');
    if (c.beneath && !support.hierarchy) unsupported('a value and the values beneath it (*)');
    const wanted = norm(c.dimensionId);
    // a label's id first; a display name only when one label has it (Codex P1 on #1349: a label named "Project" with
    // the id `class` took project=P1 to class=P1) — a name two labels share is refused, never guessed
    const byName = catalog.dimensions.filter(d => norm(d.name || '') === wanted);
    if (!catalog.dimensions.some(d => norm(d.id) === wanted) && byName.length > 1) {
      throw new LabelExpressionError('LABEL_AMBIGUOUS', `"${c.dimensionId}" is the name of more than one label (${byName.map(d => d.id).join(', ')}). Filter by the label's id instead.`,
        { label: c.dimensionId, candidates: byName.map(d => d.id) });
    }
    const dim = catalog.dimensions.find(d => norm(d.id) === wanted) || byName[0];
    if (!dim) {
      throw new LabelExpressionError('LABEL_UNKNOWN', `Unknown label "${c.dimensionId}". Labels in this workspace: ${catalog.dimensions.map(d => d.name || d.id).join(', ') || 'none'}`,
        { label: c.dimensionId, known: catalog.dimensions.map(d => d.id) });
    }
    const key = norm(dim.id);
    if (!c.exclude) {
      seen.set(key, (seen.get(key) || 0) + 1);
      if ((seen.get(key) || 0) > 1) {
        throw new LabelExpressionError('LABEL_AMBIGUOUS',
          `"${dim.name || dim.id}" is named in two clauses that must both hold, but a line carries one ${dim.name || dim.id} only, so nothing could match. For either value, write ${dim.id}=A|B in one clause.`,
          { label: dim.id });
      }
    }
    const own = catalog.nodes.filter(n => norm(n.dimensionId) === key);
    const values = c.values.map(v => {
      // the breakdown's "Unassigned" column (getLineDimension's value for a line without one) stays explainable
      if (v === LABEL_UNASSIGNED && !own.some(n => n.id === LABEL_UNASSIGNED)) {
        if (c.beneath) throw new LabelExpressionError('LABEL_UNSUPPORTED', `"${LABEL_UNASSIGNED}" has no values beneath it`, { label: dim.id, value: v });
        return LABEL_UNASSIGNED;
      }
      const id = stableFilterValue(v, dim.id, dim.name || dim.id, own, 'filter');
      const node = own.find(n => n.id === id);
      // a label with values defined only knows those; a label kept as free text (tags) takes what is written
      if (own.length > 0 && !node && !catalog.free?.includes(key)) {
        throw new LabelExpressionError('LABEL_UNKNOWN', `"${v}" is not a value of ${dim.name || dim.id}`, { label: dim.id, value: v });
      }
      if (c.beneath && !node) {
        throw new LabelExpressionError('LABEL_UNSUPPORTED', `"${v}" has no values defined beneath it, so ${dim.name || dim.id}=${v}* cannot be expanded`, { label: dim.id, value: v });
      }
      return id;
    });
    // a line without a value has the key '' (valueKey), so "Unassigned" is the key ''; real values are never ''
    const keys = new Set(values.map(v => (v === LABEL_UNASSIGNED && !own.some(n => n.id === LABEL_UNASSIGNED) ? '' : norm(v))));
    let expandedCount = 0;
    if (c.beneath) {
      for (const v of values) for (const child of descendants(own, own.find(n => n.id === v)?.dimensionId || dim.id, v)) {
        if (!keys.has(norm(child.id))) { keys.add(norm(child.id)); expandedCount++; }
      }
    }
    const isWorld = dim.isWorld === true || norm(dim.id) === 'world';
    return { dimensionId: dim.id, dimensionName: dim.name || dim.id, ...(isWorld ? { isWorld: true } : {}), values, keys, exclude: Boolean(c.exclude), beneath: Boolean(c.beneath), expandedCount };
  });
  const canonical: LabelExpression = { clauses: clauses.map(c => ({ dimensionId: c.dimensionId, values: c.values, ...(c.exclude ? { exclude: true } : {}), ...(c.beneath ? { beneath: true } : {}) })) };
  const describe = (c: ResolvedClause) => {
    const names = c.values.map(v => catalog.nodes.find(n => norm(n.dimensionId) === norm(c.dimensionId) && n.id === v)?.description
      || (v === LABEL_UNASSIGNED ? recordShared.t('labelExpression.no', { labelUnassigned: LABEL_UNASSIGNED, dimensionName: c.dimensionName }) : v));
    const list = names.length > 1 ? recordShared.t('labelExpression.or', { names: names.slice(0, -1).join(', '), names2: names[names.length - 1] }) : names[0];
    return c.exclude ? c.beneath ? c.expandedCount === 1 ? recordShared.t('labelExpression.not1ValueBeneath', { dimensionName: c.dimensionName, list }) : recordShared.t('labelExpression.notValuesBeneath', { dimensionName: c.dimensionName, list, expandedCount: c.expandedCount }) : recordShared.t('labelExpression.not', { dimensionName: c.dimensionName, list }) : c.beneath ? c.expandedCount === 1 ? recordShared.t('labelExpression.1ValueBeneath', { dimensionName: c.dimensionName, list }) : recordShared.t('labelExpression.valuesBeneath', { dimensionName: c.dimensionName, list, expandedCount: c.expandedCount }) : recordShared.t('labelExpression.is', { dimensionName: c.dimensionName, list });
  };
  return { clauses, text: formatLabelExpression(canonical), description: clauses.map(describe).join('; '), nodes: catalog.nodes, ...(catalog.homeCurrency ? { homeCurrency: catalog.homeCurrency } : {}) };
}

/** A line's value for a label, compared NFC-lowercased by node id ('' when it has none). */
function valueKey(line: TransactionLine, tx: Transaction | undefined, dimensionId: string, nodes: readonly DimensionNode[]): string {
  // what the line stores, not getLineDimension's display ("Unassigned" for nothing): a real value whose id is
  // "Unassigned" is that value, as resolution treats it (Codex P2 on #1349: its lines were read as unlabelled)
  const raw = storedLineDimension(line, tx, dimensionId);
  const own = nodes.filter(n => norm(n.dimensionId) === norm(dimensionId));
  if (!raw || (raw === LABEL_UNASSIGNED && !own.some(n => n.id === LABEL_UNASSIGNED))) return '';
  return norm(stableFilterValue(raw, dimensionId, dimensionId, own, 'line'));
}

/** Does this line (or allocation part) meet every clause? */
export function partMatches(part: TransactionLine, tx: Transaction | undefined, expr: ResolvedLabelExpression): boolean {
  return expr.clauses.every(c => {
    const v = valueKey(part, tx, c.dimensionId, expr.nodes);
    // '' (no value) is covered only when the filter names "Unassigned"
    const covered = c.keys.has(v);
    return c.exclude ? !covered : covered;
  });
}

/** Does this line (or part) carry a value on any label the filter names, included or excluded? (cash flow's rule) */
function carriesFilterLabel(part: TransactionLine, tx: Transaction | undefined, expr: ResolvedLabelExpression): boolean {
  return expr.clauses.some(c => valueKey(part, tx, c.dimensionId, expr.nodes) !== '');
}

/** A line's allocation parts for the filter's labels, its home amount split with it in the books' currency. */
function allocationParts(line: TransactionLine, tx: Transaction | undefined, expr: ResolvedLabelExpression, dims: readonly string[]): TransactionLine[] {
  return lineAllocationParts(line, dims, expr.homeCurrency ? lineAmount(line, tx, expr.homeCurrency) : undefined);
}

/** The line's allocation parts that meet the filter (the whole line when it is not split). */
export function matchingParts(line: TransactionLine, tx: Transaction | undefined, expr: ResolvedLabelExpression): TransactionLine[] {
  return allocationParts(line, tx, expr, expr.clauses.map(c => c.dimensionId)).filter(part => partMatches(part, tx, expr));
}

/**
 * Each entry with only its lines (or line parts) that meet the filter; entries with none drop out. A report built
 * from the result shows the filtered figures alone, and the filtered figures of complementary filters add back up
 * to the whole (every part lands in exactly one of `X` and `not X`).
 */
export function scopeTransactionsToExpression<T extends Transaction>(transactions: readonly T[], expr: ResolvedLabelExpression | null): T[] {
  if (!expr) return [...transactions];
  const scoped: T[] = [];
  for (const t of transactions) {
    // a draft, void or deleted entry counts in no report, so its labels are never read (Codex P2 on #1349: an
    // ambiguous name on a draft refused a statement it is not part of); every report computation skips it anyway
    if (!isPostable(t)) continue;
    const lines = (t.lines || []).flatMap(l => matchingParts(l, t, expr));
    if (lines.length) scoped.push({ ...t, lines });
  }
  return scoped;
}

/**
 * The cash-flow variant (it replaces reportLabelScope.ts `scopeEntriesContainingLabel`, which dropped unattributable cash
 * silently; computeReports.ts `scopeCashFlowToLabels` applies it for the routes, Flo and the Cash flow screen alike).
 * A bank line usually carries no label; the entry's labelled lines say whose cash it is:
 * - every labelled part meets the filter: the entry is the filter's, unlabelled bank line and all;
 * - no labelled part meets it: the cash is someone else's, so the unlabelled lines go too (for `department!=SALES`
 *   an unlabelled bank line of a SALES receipt is SALES cash, not "not SALES"), and X + not-X stays the whole;
 * - no part is labelled: the unlabelled lines follow the filter itself, as in the P&L;
 * - labelled parts on both sides and an unlabelled cash line: for a company filter the cash is shared across the
 *   labelled counterpart parts by amount (largest remainder), so each company gets its share and the shares add
 *   up to the whole movement, rounding cent included. For any other label the books do not say how much of that
 *   cash is the filter's. The matching lines are kept and the unlabelled cash is marked as unexplained cash, so the
 *   cash flow shows the rest on its usual lines and that cash on its own named line (never a refusal or a guessed
 *   split). Without `isCashLine`, every unlabelled line counts as cash.
 */
function signedShares(total: number, weights: number[]): number[] {
  // weights are the signed cash effect of each labelled counterpart: a positive cash effect stays an inflow
  // and a negative one stays an outflow. Any small difference from the cash line is shared by absolute size.
  if (weights.length === 0) return [];
  const base = weights.map(weight => Math.trunc(weight));
  const drift = total - base.reduce((sum, weight) => sum + weight, 0);
  const absWeights = weights.map(weight => Math.abs(weight));
  if (drift === 0 || !absWeights.some(weight => weight > 0)) return base;
  const spread = allocateCents(Math.abs(drift), absWeights);
  const signedSpread = drift < 0 ? spread.map(value => 0 - value) : spread;
  return base.map((value, index) => value + signedSpread[index]);
}

export function scopeCashEntriesToExpression<T extends Transaction>(transactions: readonly T[], expr: ResolvedLabelExpression | null, isCashLine: (line: TransactionLine) => boolean = () => true, options?: { companyLabel?: boolean }): T[] {
  if (!expr) return [...transactions];
  const dims = expr.clauses.map(c => c.dimensionId);
  const scoped: T[] = [];
  for (const t of transactions) {
    const parts = (t.lines || []).flatMap(l => allocationParts(l, t, expr, dims));
    const labelled = parts.map(p => carriesFilterLabel(p, t, expr));
    const matches = parts.map(p => partMatches(p, t, expr));
    const inside = parts.some((_, i) => labelled[i] && matches[i]);
    const outside = parts.some((_, i) => labelled[i] && !matches[i]);
    let kept: TransactionLine[];
    if (!inside && !outside) kept = parts.filter((_, i) => matches[i]);
    else if (!outside) kept = parts;
    else if (!inside) kept = [];
    else {
      kept = parts.filter((_, i) => labelled[i] && matches[i]);
      if (options?.companyLabel) {
        // A company filter attributes the unlabelled cash by the labelled counterpart shares, in whole cents.
        // The largest-remainder helper gives the leftover cent to one company, so the company shares still add
        // up to the whole cash line; no cent is dropped.
        const nonCashLabelled = parts.map((p, i) => ({ p, i })).filter(({ p, i }) => labelled[i] && !isCashLine(p));
        // signed cash effect of each company line: a sale is cash in, an expense is cash out
        const weights = nonCashLabelled.map(({ p }) => {
          const counterpart = expr.homeCurrency ? lineAmount(p, t, expr.homeCurrency) : Number(p.amountCents) || 0;
          return 0 - counterpart;
        });
        const matching = nonCashLabelled.filter(({ i }) => matches[i]);
        if (matching.length && weights.some(weight => weight !== 0)) {
          for (let ci = 0; ci < parts.length; ci++) {
            const cashPart = parts[ci];
            if (labelled[ci] || !isCashLine(cashPart)) continue;
            const nativeTotal = Math.trunc(Number(cashPart.amountCents) || 0);
            const nativeShares = signedShares(nativeTotal, weights);
            const homeTotal = expr.homeCurrency ? Math.trunc(lineAmount(cashPart, t, expr.homeCurrency)) : undefined;
            const homeShares = homeTotal === undefined ? null : signedShares(homeTotal, weights);
            const { splitAllocations: _splits, ...cashRest } = cashPart;
            nonCashLabelled.forEach(({ p, i }, index) => {
              if (!matches[i]) return;
              kept.push({
                ...cashRest,
                amountCents: nativeShares[index],
                ...(homeShares ? { baseAmountCents: homeShares[index] } : {}),
                dimensions: { ...(cashPart.dimensions || {}), ...(p.dimensions || {}) },
              });
            });
          }
        }
      } else {
        kept = parts.flatMap((p, i) => {
          if (labelled[i]) return matches[i] ? [p] : [];
          return isCashLine(p) ? [markUnexplainedCashLine(p)] : [];
        });
      }
    }
    if (kept.length) scoped.push({ ...t, lines: kept });
  }
  return scoped;
}

/** A line marked by the label cash scope as cash the filter cannot split; computeCashFlow shows it on its own line. */
type MarkedCashLine = TransactionLine & { __labelUnexplainedCash?: boolean };
export function markUnexplainedCashLine(line: TransactionLine): TransactionLine {
  return { ...line, __labelUnexplainedCash: true } as TransactionLine;
}
export function isUnexplainedCashLine(line: TransactionLine): boolean {
  return (line as MarkedCashLine).__labelUnexplainedCash === true;
}
