/**
 * Which value a label's value stands under, and which value another name of it means, kept with the tax profiles
 * (`taxProfiles.family`) so whatever reads the books' own record finds a parent's tax number, facts and look without reading
 * the label's values. The server writes it with every save of a value, a profile, a fact or a look
 * (../server/labelFamilies.ts). Only values that have something of their own, and those beneath them, are kept. Pure.
 */
import { labelKey } from '../../../lib/canonicalLineDimensions';
import { withDescendants } from '../../../lib/labelTree';
import type { DimensionNode } from '../../../types';

/**
 * `location:dock` → `Wharf`: the value above it. `location:quay` → `Wharf`: the value of that name. Two values whose codes
 * differ only in capitals each keep their own, under the code as it is written: `location=Dock`.
 */
export type LabelFamily = Record<string, string>;

const nameKey = (name: string) => name.normalize('NFC').toLowerCase().trim();
const familyKey = (dimensionId: string, name: string) => `${labelKey(dimensionId)}:${nameKey(name)}`;
const exactKey = (dimensionId: string, code: string) => `${labelKey(dimensionId)}=${code}`;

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
    const codes = new Map<string, number>(), named = new Map<string, Set<string>>();
    for (const node of own) codes.set(nameKey(node.id), (codes.get(nameKey(node.id)) ?? 0) + 1);
    for (const node of own) for (const name of [node.description, ...(node.aliases ?? [])]) {
      if (name) named.set(nameKey(name), (named.get(nameKey(name)) ?? new Set()).add(node.id));
    }
    for (const node of own) if (members.has(node.id) && node.parentId) family[codes.get(nameKey(node.id))! > 1 ? exactKey(dimensionId, node.id) : familyKey(dimensionId, node.id)] = node.parentId;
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
  const next = (name: string) => family?.[exactKey(dimensionId, name.trim())] ?? family?.[familyKey(dimensionId, name)];
  for (let at: string | undefined = written; at && !seen.has(at.trim());) {
    seen.add(at.trim());
    const own = nodeAncestry(at);
    // as it is written first: `Lane / Dock` may have a profile under just that
    chain.push(...new Set([at, ...own]));
    at = next(at) ?? (own.length > 1 ? next(own.at(-1)!) : undefined);
  }
  return chain;
}
