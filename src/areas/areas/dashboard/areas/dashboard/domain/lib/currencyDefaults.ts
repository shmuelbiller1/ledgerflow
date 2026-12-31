/**
 * The currency a new document starts in (owner, 23 Dec; ANY-7 in #1319). Nobody has to pick one each time, and
 * the person can always change it on the form. The first default that is set wins:
 *
 *   the customer or vendor → a label value on the lines (an LLC, a house, a branch) → the person → the company.
 *
 * A default only fills a new form in. It never changes a saved document, and it never converts an amount.
 */
import { matchDimensionNode, norm } from './dimensionNodeCore';
import type { DimensionNode } from '../types';

export interface StartingCurrency {
  currency: string;
  from: 'party' | 'label' | 'person' | 'company';
  /** the customer, vendor or label value the default was set on */
  name?: string;
  node?: DimensionNode;
}

/** A 3-letter code in capitals, or '' for anything else (an unreadable default is no default). */
export function currencyCode(value: unknown): string {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return /^[A-Z]{3}$/.test(code) ? code : '';
}

/** The label values the lines carry, each once, in the order they appear. Free text that is no saved value is left out. */
export function labelValuesOnLines(
  lines: ReadonlyArray<{ dimensions?: Record<string, string> }>,
  nodes: readonly DimensionNode[],
): DimensionNode[] {
  const used = new Set<DimensionNode>();
  for (const line of lines) {
    for (const [dimensionId, value] of Object.entries(line.dimensions || {})) {
      const node = matchDimensionNode(nodes, dimensionId, value);
      if (node && node.status !== 'archived') used.add(node);
    }
  }
  return [...used];
}

/** A label value's own default currency, or that of the nearest value above it (a branch follows its company). */
export function labelCurrency(node: DimensionNode, nodes: readonly DimensionNode[]): { currency: string; node: DimensionNode } | null {
  const seen = new Set<string>();
  let at: DimensionNode | undefined = node;
  while (at && !seen.has(at.id)) {
    const currency = currencyCode(at.defaultCurrency);
    if (currency) return { currency, node: at };
    seen.add(at.id);
    const { parentId, dimensionId }: DimensionNode = at;
    at = parentId ? nodes.find(n => n.id === parentId && norm(n.dimensionId) === norm(dimensionId)) : undefined;
  }
  return null;
}

export function startingCurrency({ party, lines, nodes, personal, home }: {
  party?: { name?: string; currency?: string } | null;
  lines: ReadonlyArray<{ dimensions?: Record<string, string> }>;
  nodes: readonly DimensionNode[];
  personal?: string | null;
  home: string;
}): StartingCurrency {
  const own = currencyCode(party?.currency);
  if (own) return { currency: own, from: 'party', name: party?.name || '' };
  const fromLabels = labelValuesOnLines(lines, nodes).map(node => labelCurrency(node, nodes)).filter(found => found !== null);
  // two labels that disagree are no answer: the next default decides, and the person can still choose
  if (fromLabels.length > 0 && new Set(fromLabels.map(found => found.currency)).size === 1) {
    return { currency: fromLabels[0].currency, from: 'label', name: fromLabels[0].node.description, node: fromLabels[0].node };
  }
  const mine = currencyCode(personal);
  if (mine) return { currency: mine, from: 'person' };
  return { currency: home, from: 'company' };
}
