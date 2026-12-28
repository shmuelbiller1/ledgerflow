/**
 * Personal pages: named choices, label values and what a choice does to a brick.
 *
 * A label choice narrows the brick's own label clause, never widens it. A value beneath an excluded value
 * (`!=A*`) is outside the brick too, so the value tree decides what fits; when the tree does not settle it,
 * the choice does not fit.
 */
import { formatLabelExpression, parseLabelExpression } from '../../../../lib/labelExpression';
import {
  LABEL_ALL_VALUE, MAX_CHOICE_VALUES, OWN_PAGE_PERIODS,
  type OwnPagePart, type RecipeBrick, type RecipeChoice, type RecipeContext,
} from './recipe';

const ID = /^[a-z][a-z0-9-]{0,39}$/;
const CHOICE_KEYS = ['id', 'name', 'values', 'value', 'sets', 'label'] as const;
const safeText = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const hasRef = (value: unknown): value is string => safeText(value, 120) && !value.includes('/');
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const sameKeys = (obj: Record<string, unknown>, allowed: readonly string[]): boolean => Object.keys(obj).every(k => allowed.includes(k));

export interface LabelTreeNode {
  id: string;
  dimensionId: string;
  description?: string;
  status?: string;
  parentId?: string;
}

/** Check one choice. Strict: an unknown key is refused, never kept. A label choice has no fixed list of values. */
export function checkChoice(value: unknown, context?: RecipeContext): RecipeChoice | null {
  if (!isObject(value) || !sameKeys(value, CHOICE_KEYS)) return null;
  if (typeof value.id !== 'string' || !ID.test(value.id) || !safeText(value.name, 60)) return null;
  if (value.sets === 'label') {
    if (!hasRef(value.label)) return null;
    // a label choice takes its values from the books' labels, not from a list frozen into the page
    if (value.values !== undefined && (!Array.isArray(value.values) || value.values.length > 0)) return null;
    if (typeof value.value !== 'string' || value.value.length > 120 || value.value.includes('/') || (value.value !== '' && !value.value.trim())) return null;
    if (context?.labelIds && !context.labelIds.includes(value.label)) return null;
    if (value.value !== '' && context?.labelValues && !(context?.freeLabelIds ?? []).includes(value.label)) {
      const allowed = context.labelValues[value.label];
      if (!allowed || !allowed.includes(value.value)) return null;
    }
    return { id: value.id, name: value.name, values: [], value: value.value, sets: 'label', label: value.label };
  }
  if (!Array.isArray(value.values) || !value.values.length || value.values.length > MAX_CHOICE_VALUES) return null;
  const values: string[] = [];
  for (const item of value.values) {
    if (!safeText(item, 80) || values.includes(item)) return null;
    values.push(item);
  }
  if (typeof value.value !== 'string' || !values.includes(value.value)) return null;
  if (value.sets === undefined) {
    if (value.label !== undefined) return null;
    return { id: value.id, name: value.name, values, value: value.value };
  }
  if (value.sets !== 'period' && value.sets !== 'compare') return null;
  if (value.label !== undefined) return null;
  if (value.sets === 'period' && values.some(v => !(OWN_PAGE_PERIODS as readonly string[]).includes(v))) return null;
  if (value.sets === 'compare' && values.some(v => v !== 'none' && v !== 'previous' && v !== 'lastYear')) return null;
  return { id: value.id, name: value.name, values, value: value.value, sets: value.sets };
}

/** The value of a choice now: the person's pick when it is allowed, else the stored one. */
export function pickedChoiceValue(choice: RecipeChoice, picks: Readonly<Record<string, string>> = {}): string {
  const picked = picks[choice.id];
  if (choice.sets === 'label') return picked !== undefined ? picked : choice.value;
  return picked !== undefined && choice.values.includes(picked) ? picked : choice.value;
}

/** The values of one label, read from the books' label nodes; a renamed value keeps its id. */
export function labelChoiceValues(
  label: string,
  dimensions: ReadonlyArray<{ id: string }>,
  nodes: ReadonlyArray<{ id: string; dimensionId: string; description: string; status?: string }>,
): { labelExists: boolean; values: Array<{ id: string; name: string }> } {
  const labelExists = dimensions.some(dimension => dimension.id === label);
  const seen = new Set<string>();
  const values = nodes
    .filter(node => node.dimensionId === label && node.status !== 'archived' && !seen.has(node.id) && seen.add(node.id))
    .map(node => ({ id: node.id, name: node.description || node.id }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { labelExists, values };
}

/** Why a label choice cannot show its value on this page; null when it can. An unknown or deleted label never means "all". */
export function labelChoiceProblem(
  choice: RecipeChoice,
  dimensions: ReadonlyArray<{ id: string }>,
  nodes: ReadonlyArray<{ id: string; dimensionId: string; description: string; status?: string }>,
  picks: Readonly<Record<string, string>> = {},
): 'unknown-label' | 'missing-value' | null {
  if (choice.sets !== 'label' || !choice.label) return null;
  const { labelExists, values } = labelChoiceValues(choice.label, dimensions, nodes);
  if (!labelExists) return 'unknown-label';
  const value = pickedChoiceValue(choice, picks);
  if (value !== LABEL_ALL_VALUE && !values.some(item => item.id === value)) return 'missing-value';
  return null;
}

/** How a chosen value stands to the values of a clause: equal, beneath one, outside the whole tree, or not settled. */
function relationTo(nodes: ReadonlyArray<LabelTreeNode> | undefined, labelId: string, value: string, targets: readonly string[]): 'same' | 'beneath' | 'outside' | 'unknown' {
  if (targets.includes(value)) return 'same';
  if (!nodes) return 'unknown';
  const byId = new Map<string, LabelTreeNode>();
  for (const node of nodes) {
    if (node.dimensionId === labelId && !byId.has(node.id)) byId.set(node.id, node);
  }
  if (!byId.has(value)) return 'unknown';
  const seen = new Set([value]);
  let current = byId.get(value);
  while (current) {
    const parentId = current.parentId;
    if (!parentId) return 'outside';
    if (targets.includes(parentId)) return 'beneath';
    if (seen.has(parentId)) return 'unknown';
    seen.add(parentId);
    current = byId.get(parentId);
    if (!current) return 'unknown';
  }
  return 'unknown';
}

/** Add a label choice to a brick's own labels, keeping both conditions. Null when the choice is outside the brick's own clause. */
function applyLabelChoice(labels: string, labelId: string, value: string, nodes?: ReadonlyArray<LabelTreeNode>): { labels: string } | null {
  if (value === LABEL_ALL_VALUE) return { labels };
  const clauses = labels ? [...parseLabelExpression(labels).clauses] : [];
  const at = clauses.findIndex(clause => clause.dimensionId === labelId);
  if (at < 0) {
    clauses.push({ dimensionId: labelId, values: [value] });
  } else {
    const existing = clauses[at];
    if (existing.exclude) {
      // the brick excludes values (and, with `beneath`, everything under them): the choice must be outside that
      if (existing.beneath) {
        const relation = relationTo(nodes, labelId, value, existing.values);
        if (relation !== 'outside') return null;
      } else if (existing.values.includes(value)) return null;
      clauses[at] = { dimensionId: labelId, values: [value] };
    } else if (existing.beneath) {
      // a beneath clause includes only the values named and their descendants; the tree settles what is beneath
      const relation = relationTo(nodes, labelId, value, existing.values);
      if (relation !== 'same' && relation !== 'beneath') return null;
      clauses[at] = { dimensionId: labelId, values: [value] };
    } else {
      if (!existing.values.includes(value)) return null;
      clauses[at] = { dimensionId: labelId, values: [value] };
    }
  }
  return { labels: formatLabelExpression({ clauses }) };
}

/** True when a label choice asks for a value the brick's own label clause does not include. */
export function choiceLabelConflict(
  brick: RecipeBrick,
  choices: readonly RecipeChoice[],
  picks: Readonly<Record<string, string>> = {},
  nodes?: ReadonlyArray<LabelTreeNode>,
): boolean {
  if (brick.kind !== 'report' || !brick.report || !brick.period) return false;
  let labels = brick.labels ?? '';
  for (const id of brick.listensTo ?? []) {
    const choice = choices.find(c => c.id === id);
    if (!choice || choice.sets !== 'label' || !choice.label) continue;
    const next = applyLabelChoice(labels, choice.label, pickedChoiceValue(choice, picks), nodes);
    if (!next) return true;
    labels = next.labels;
  }
  return false;
}

/**
 * What one report brick asks for once the person's picks are applied: its own period, comparison and labels, with each
 * choice it listens to changing what that choice sets. A label choice narrows the brick's own labels, never widens
 * them; when the choice is outside the brick's own label clause this returns null and the page says so.
 */
export function brickPartWithChoices(
  brick: RecipeBrick,
  choices: readonly RecipeChoice[],
  picks: Readonly<Record<string, string>> = {},
  nodes?: ReadonlyArray<LabelTreeNode>,
): OwnPagePart | null {
  if (brick.kind !== 'report' || !brick.report || !brick.period) return null;
  let period = brick.period;
  let compare = brick.compare ?? 'none';
  let labels = brick.labels ?? '';
  for (const id of brick.listensTo ?? []) {
    const choice = choices.find(c => c.id === id);
    if (!choice) continue;
    const value = pickedChoiceValue(choice, picks);
    if (choice.sets === 'label' && choice.label) {
      const next = applyLabelChoice(labels, choice.label, value, nodes);
      if (!next) return null;
      labels = next.labels;
    } else if (choice.sets === 'period') period = value as typeof period;
    else if (choice.sets === 'compare') compare = value as typeof compare;
  }
  return {
    report: brick.report, period, compare, labels,
    ...(brick.basis === 'cash' ? { basis: 'cash' } : {}),
    ...(brick.account ? { account: brick.account } : {}),
    ...(brick.vendor ? { vendor: brick.vendor } : {}),
  };
}
