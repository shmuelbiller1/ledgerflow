/**
 * What a label's value is called in a report's rows. Rows are kept by the value's code, because two values may have one name
 * ("Flat 1" in two houses); such a name says which one it is, by the value above it or else by the code.
 */
import { labelKey } from '../../../lib/canonicalLineDimensions';
import { resolveDimensionLabel } from '../../../lib/dimensionUtils';
import type { ChartAccount, DimensionNode, Project } from '../../../types';
import { jobReader, pathSpellings } from '../../work/public';

/**
 * The labels' values together with the projects: a line may name a project by its id, so the project's value answers to the
 * id too, and a project that has no value of its own under the Project label is one, by its id: the one code everything knows it by.
 */
export function valuesWithProjects(nodes: readonly DimensionNode[], projects: ReadonlyArray<Pick<Project, 'id' | 'name'> & { createdAt?: string }>): DimensionNode[] {
  if (!projects.length) return [...nodes];
  const jobs = jobReader(projects, nodes), own = new Set<string>();
  // a project called "Kitchen/Phase" is also written with any other name of the value Kitchen before the "/"
  const paths = ({ id, name }: Pick<Project, 'id' | 'name'>) => pathSpellings(name, nodes).filter(path => jobs.of(path)?.id === id);
  const values = nodes.map(node => {
    const job = labelKey(node.dimensionId) === 'project' ? jobs.of(node.id) : undefined;
    if (!job || own.has(job.id)) return node;
    own.add(job.id);
    const more = [...(labelKey(node.id) === labelKey(job.id) ? [] : [job.id]), ...paths(job)];
    return more.length ? { ...node, aliases: [...(node.aliases ?? []), ...more] } : node;
  });
  const dimensionId = nodes.find(node => labelKey(node.dimensionId) === 'project')?.dimensionId ?? 'project';
  return [...values, ...projects.filter(p => !own.has(p.id)).map(p => ({ id: p.id, dimensionId, description: jobs.title(p), aliases: paths(p) }) as DimensionNode)];
}

export function labelTitles(nodes: readonly DimensionNode[]): (dimensionId: string, code: string) => string {
  const byCode = new Map<string, DimensionNode>(), sharing = new Map<string, DimensionNode[]>();
  const at = (dimensionId: string, text: string) => JSON.stringify([labelKey(dimensionId), labelKey(text)]);
  const nameOf = (node: DimensionNode) => node.description || node.id;
  for (const node of nodes) {
    byCode.set(at(node.dimensionId, node.id), node);
    const name = at(node.dimensionId, nameOf(node));
    sharing.set(name, [...(sharing.get(name) ?? []), node]);
  }
  const above = (node: DimensionNode) => { const parent = node.parentId && byCode.get(at(node.dimensionId, node.parentId)); return parent ? nameOf(parent) : ''; };
  const known = new Map<string, string>();
  const title = (dimensionId: string, code: string) => {
    const node = byCode.get(at(dimensionId, code));
    if (!node) return resolveDimensionLabel(nodes as DimensionNode[], dimensionId, code);
    const others = sharing.get(at(dimensionId, nameOf(node)))!.filter(other => other !== node);
    if (!others.length) return nameOf(node);
    const parent = above(node);
    return `${nameOf(node)} (${parent && others.every(other => labelKey(above(other)) !== labelKey(parent)) ? parent : node.id})`;
  };
  return (dimensionId, code) => {
    const key = at(dimensionId, code), text = known.get(key) ?? title(dimensionId, code);
    known.set(key, text);
    return text;
  };
}

export interface AccountKeys {
  /** the key of a line's account, or of a category written as text that is one account's name */
  of: (accountId: string | undefined, text: string) => string;
  /** what the account is called today, with its code where another account has the same name */
  title: (key: string) => string;
}

/** Rows by account are kept by the account itself: an entry holds the name the account had that day, and two accounts may have one name. */
export function accountKeys(accounts: readonly ChartAccount[]): AccountKeys {
  // no saved text can hold this character (the database refuses it), so a category's code is never taken for an account's key
  const PREFIX = '\u0000account:';
  const byId = new Map(accounts.map(account => [account.id, account]));
  const named = new Map<string, ChartAccount[]>();
  for (const account of accounts) named.set(labelKey(account.name), [...(named.get(labelKey(account.name)) ?? []), account]);
  return {
    of: (accountId, text) => {
      const alike = named.get(labelKey(text)) ?? [];
      const account = (accountId && byId.get(accountId)) || (alike.length === 1 ? alike[0] : undefined);
      return account ? PREFIX + account.id : text;
    },
    title: key => {
      const account = key.startsWith(PREFIX) ? byId.get(key.slice(PREFIX.length)) : undefined;
      if (!account) return key;
      return named.get(labelKey(account.name))!.length > 1 ? `${account.name} (${account.code || account.id})` : account.name;
    },
  };
}
