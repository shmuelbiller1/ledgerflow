/**
 * Which value a label's value stands under, and which value another name of it means, kept with the tax profiles
 * (`taxProfiles.family`) so whatever reads the books' own record finds a parent's tax number, facts and look without reading
 * the label's values. The server writes it with every save of a value, a profile, a fact or a look
 * (../server/labelFamilies.ts). Only values that have something of their own, and those beneath them, are kept. Pure.
 */
import { labelKey } from '../../../lib/canonicalLineDimensions';
import { withDescendants } from '../../../lib/labelTree';
import type { DimensionNode } from '../../../types';

/** `location:dock` → `Wharf`: the value above it. `location:quay` → `Wharf`: the value of that name. */
export type LabelFamily = Record<string, string>;

const nameKey = (name: string) => name.normalize('NFC').toLowerCase().trim();
const familyKey = (dimensionId: string, name: string) => `${labelKey(dimensionId)}:${nameKey(name)}`;

/** The family of `holders`, the `label:value` keys that have a profile, facts or a look of their own. */
export function familyOf(holders: Iterable<string>, nodes: readonly DimensionNode[]): LabelFamily {
  const byLabel = new Map<string, Set<string>>();
  for (const holder of holders) {
    const at = holder.indexOf(':'), dimensionId = holder.slice(0, at);
    byLabel.set(dimensionId, (byLabel.get(dimensionId) ?? new Set()).add(holder.slice(at + 1)));
  }
  const family: LabelFamily = {};
  for (const [dimensionId, ids] of byLabel) {
    const members = withDescendants(nodes, dimensionId, ids), own = nodes.filter(node => node.dimensionId === dimensionId);
    const codes = new Set(own.map(node => nameKey(node.id))), named = new Map<string, Set<string>>();
    for (const node of own) for (const name of [node.description, ...(node.aliases ?? [])]) {
      if (name) named.set(nameKey(name), (named.get(nameKey(name)) ?? new Set()).add(node.id));
    }
    for (const node of own) if (members.has(node.id) && node.parentId) family[familyKey(dimensionId, node.id)] = node.parentId;
    // a name two values share means neither, and a value's own code comes before any name
    for (const [name, [id, another]] of named) if (!another && members.has(id) && !codes.has(name)) family[familyKey(dimensionId, name)] = id;
  }
  return family;
}

/** `homes/maui` → [`homes/maui`, `homes`]: a value written with its parents, and those parents, nearest first. */
export function nodeAncestry(nodeId: string): string[] {
  const parts = nodeId.split('/').map(part => part.trim()).filter(Boolean);
  return parts.map((_, i) => parts.slice(0, parts.length - i).join('/'));
}

/** A value as it is written and every value above it, nearest first; `homes/maui`, an older way to write a parent, is also under `homes`. */
export function labelChain(dimensionId: string, written: string, family: LabelFamily | undefined): string[] {
  const chain: string[] = [], seen = new Set<string>();
  for (let at: string | undefined = written; at && !seen.has(nameKey(at));) {
    seen.add(nameKey(at));
    const own = nodeAncestry(at);
    chain.push(...own);
    at = family?.[familyKey(dimensionId, at)] ?? (own.length > 1 ? family?.[familyKey(dimensionId, own.at(-1)!)] : undefined);
  }
  return chain;
}
