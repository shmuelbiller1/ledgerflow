/**
 * RCC-1: the label-filtered versions of the ledger reports, shared by the registered reports
 * (`/api/v1/reports/registry/:id`) and the older routes (`/profit-and-loss`, `/balance-sheet`, `/trial-balance`,
 * `/cash-flow`, `/general-ledger`, `/explain`) so the two can never answer the same question differently.
 *
 * Every figure is built from the entries' lines (or allocation parts) that meet the filter (labelExpression.ts),
 * from the whole history where the figure is a balance. What a label filter cannot attribute is said, never
 * guessed: an account's own opening balance (`openingBalanceCents`, typed on the account) carries no label, so a
 * labelled balance leaves it out and reports how many accounts had one (`labelScope.accountOpeningsExcluded`).
 * Such a balance is "labelled entries since the beginning", not the account's complete balance.
 */
import type { ChartAccount, DimensionNode, Transaction } from '../../types';
import type { Firestore } from '../db/firestore';
import {
  LabelExpressionError,
  parseLabelExpression,
  resolveLabelExpression,
  singleLabelExpression,
  type LabelExpression,
  type LabelSupport,
  type ResolvedLabelExpression,
} from '../../lib/labelExpression';
import { labelKey } from '../../lib/canonicalLineDimensions';
import { openingDebitCents } from '../../lib/accountUtils';
import { REPORT_DEFAULT_LABELS } from '../../lib/dimensionUtils';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { valuesWithProjects } from '../../areas/reports/domain/labelTitles';
import { scopeCashFlowToLabels } from './computeReports';

export interface LabelScopeNote {
  /** canonical text form of the filter */
  expression: string;
  /** the filter in words */
  description: string;
  /**
   * `activity`: movements within the period (no opening balance is involved);
   * `labelled-history`: a balance from every labelled entry since the beginning, without the accounts' own opening
   * balances (they carry no label).
   */
  completeness: 'activity' | 'labelled-history';
  /** accounts in the report whose own opening balance was left out because it carries no label */
  accountOpeningsExcluded: number;
  /** what the reader should know, in one sentence */
  note: string;
}

/** The values of the workspace's labels. The stored row id is `${workspace}_${label}_${code}`; what lines carry is the code (`data.id`). */
export async function loadLabelValues(db: Firestore, workspaceId: string): Promise<DimensionNode[]> {
  return (await labelValues(db, workspaceId)).nodes;
}

/** A project is a value of the Project label, also when nobody added it to the list. `free`: the labels without a list of values, which take any text. */
async function labelValues(db: Firestore, workspaceId: string): Promise<{ nodes: DimensionNode[]; free: string[] }> {
  const own = (table: string) => db.collection(table).where('workspaceId', '==', workspaceId).get();
  const [values, projects] = await Promise.all([own('dimensionNodes'), own('projects')]);
  const nodes = values.docs.map(doc => ({ id: doc.id, ...doc.data() }) as DimensionNode);
  return {
    nodes: valuesWithProjects(nodes, projects.docs.map(doc => ({ ...(doc.data() as { name: string; createdAt?: string }), id: doc.id }))),
    free: nodes.some(node => labelKey(node.dimensionId) === 'project') ? [] : ['project'],
  };
}

/** The workspace's labels and their values (the node's own code is its id, not the storage row id). */
export async function loadLabelCatalog(db: Firestore, workspaceId: string, workspaceData: Record<string, unknown>) {
  const configured = Array.isArray(workspaceData.dimensions)
    ? (workspaceData.dimensions as Array<{ id?: unknown; name?: unknown; isWorld?: unknown }>)
      .filter(d => typeof d?.id === 'string' && d.id)
      .map(d => ({ id: String(d.id), ...(typeof d.name === 'string' ? { name: d.name } : {}), ...(d.isWorld === true ? { isWorld: true } : {}) }))
    : [];
  // the report filter's own rule (reportFilterLabels): a workspace with no labels of its own (Category aside) filters
  // by the app's built-in labels, as the screens offer them, rather than refusing every label as unknown; configured labels
  // are all kept, Category included
  const dimensions = configured.some(d => d.id !== 'category') ? configured : [...configured, ...REPORT_DEFAULT_LABELS];
  // the books' currency, as the report routes read it (bookCurrencyFrom): split lines are split after conversion in it
  const homeCurrency = bookCurrencyFrom(workspaceData);
  const { nodes, free } = await labelValues(db, workspaceId);
  return { dimensions, nodes, free, ...(homeCurrency ? { homeCurrency } : {}) };
}

/** Thrown for a label filter a route must refuse (400), with a code the caller can show. */
export class LabelFilterRefusal extends Error {
  constructor(readonly code: string, message: string, readonly details?: unknown) {
    super(message);
    this.name = 'LabelFilterRefusal';
  }
}

/**
 * The filter a request carries: `labels` (the expression), or the older pair `labelDimension` + `labelValue`.
 * Both at once, half a pair, or a repeated parameter are refused — a filter is never dropped.
 */
export function labelExpressionFromParams(params: Record<string, unknown>): LabelExpression | null {
  const one = (key: string): string | undefined => {
    const v = params[key];
    if (v === undefined) return undefined;
    if (typeof v !== 'string') throw new LabelFilterRefusal('INVALID_INPUT', `Give ${key} once, as text`);
    return v;
  };
  const labels = one('labels');
  const dimension = one('labelDimension');
  const value = one('labelValue');
  if (labels !== undefined && (dimension !== undefined || value !== undefined)) {
    throw new LabelFilterRefusal('INVALID_INPUT', 'Use either labels or labelDimension with labelValue, not both');
  }
  if ((dimension === undefined) !== (value === undefined) || dimension === '' || value === '') {
    throw new LabelFilterRefusal('INVALID_INPUT', 'labelDimension and labelValue go together; give both or neither');
  }
  try {
    if (labels !== undefined) return parseLabelExpression(labels);
  } catch (err) {
    if (err instanceof LabelExpressionError) throw new LabelFilterRefusal(err.code, err.message, err.details);
    throw err;
  }
  return singleLabelExpression(dimension && value ? { dimensionId: dimension, value } : null);
}

/** Resolves a filter against the workspace; null when there is none. Refuses (LabelFilterRefusal) what it cannot honour. */
export async function resolveRequestLabels(
  db: Firestore,
  workspaceId: string,
  workspaceData: Record<string, unknown>,
  expr: LabelExpression | null,
  support: LabelSupport,
): Promise<ResolvedLabelExpression | null> {
  if (!expr) return null;
  const catalog = await loadLabelCatalog(db, workspaceId, workspaceData);
  try {
    return resolveLabelExpression(expr, catalog, support);
  } catch (err) {
    if (err instanceof LabelExpressionError) throw new LabelFilterRefusal(err.code, err.message, err.details);
    throw err;
  }
}

/** The chart with every account's own opening balance set aside (it carries no label), and how many had one. */
export function chartWithoutOpenings(accounts: ChartAccount[], only?: (a: ChartAccount) => boolean): { accounts: ChartAccount[]; excluded: number } {
  let excluded = 0;
  const out = accounts.map(a => {
    if (openingDebitCents(a) !== 0 && (!only || only(a))) excluded++;
    return a.openingBalanceCents ? { ...a, openingBalanceCents: 0 } : a;
  });
  return { accounts: out, excluded };
}

export function activityNote(expr: ResolvedLabelExpression): LabelScopeNote {
  return {
    expression: expr.text,
    description: expr.description,
    completeness: 'activity',
    accountOpeningsExcluded: 0,
    note: `Only the lines where ${expr.description}: activity within the period.`,
  };
}

export function historyNote(expr: ResolvedLabelExpression, excluded: number, balance?: { isBalanced: boolean; offByCents: number }): LabelScopeNote {
  const sides = balance
    ? balance.isBalanced
      ? ' The two sides balance.'
      : ` The two sides are off by ${Math.abs(balance.offByCents)} in the smallest currency unit.`
    : ' So the figures need not balance.';
  return {
    expression: expr.text,
    description: expr.description,
    completeness: 'labelled-history',
    accountOpeningsExcluded: excluded,
    note: `Only the lines where ${expr.description}, from every entry since the beginning.${excluded > 0
      ? ` The opening balances typed on ${excluded} account${excluded === 1 ? '' : 's'} carry no label and are not included, so these are not the accounts' complete balances.`
      : ''} Lines of the same entries without the label (a shared bank line, say) are not included.${sides}`,
  };
}

/** The scope row an export prints for the filter. */
export function labelScopeRow(note: LabelScopeNote | undefined): string {
  if (!note) return 'None (every line)';
  return `${note.description} [${note.expression}] — ${note.completeness === 'activity' ? 'activity in the period' : 'labelled entries since the beginning; account opening balances not included'}`;
}

/**
 * The entries a labelled cash flow reads (scopeCashEntriesToExpression), with the chart's cash accounts deciding
 * which unlabelled lines are cash. Cash that cannot be attributed to the filter is marked as unexplained cash and
 * shown on its own line by computeCashFlow, never a 400 refusal or a guessed split.
 */
export function scopeCashFlowEntries<T extends Transaction>(accounts: readonly ChartAccount[], transactions: readonly T[], expr: ResolvedLabelExpression | null, homeCurrency: string | undefined, period?: { startDate?: string; endDate?: string }): T[] {
  try {
    return scopeCashFlowToLabels(accounts, transactions, expr, homeCurrency, period);
  } catch (err) {
    if (err instanceof LabelExpressionError) throw new LabelFilterRefusal(err.code, err.message, err.details);
    throw err;
  }
}

export type { ResolvedLabelExpression, Transaction };
