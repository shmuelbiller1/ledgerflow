/**
 * Which project a line's label means. A line may hold the project's id, its name, or the code, name or older name of its
 * value under the Project label; all of them are the one project. Two projects can have the same name ("Kitchen" for two
 * customers): the plain name then means the older one, which had it first, so no amount is ever counted for both.
 */
import { labelKey } from '../../../lib/canonicalLineDimensions';
import { labelValueNodes } from '../../../lib/dimensionUtils';
import type { DimensionNode, Project } from '../../../types';

type Job = Pick<Project, 'id' | 'name'> & { createdAt?: string };
type Value = Pick<DimensionNode, 'id' | 'description' | 'aliases'>;

/** What else a project called "Kitchen/Phase" is written as: the same path after any other name of the value Kitchen. */
export function pathSpellings(name: string, nodes: readonly DimensionNode[]): string[] {
  const [root, ...rest] = name.split('/');
  if (!rest.length) return [];
  const { byId, byName } = labelValueNodes(root.trim(), 'project', nodes), above = byId ?? byName[0];
  return above ? [above.id, above.description, ...(above.aliases ?? [])].filter(Boolean).map(text => [text, ...rest].join('/')) : [];
}

/** `name`, or the first of "name (2)", "name (3)" that nobody has. */
export function freeName(name: string, taken: Pick<ReadonlySet<string>, 'has'>): string {
  const plain = name.trim();
  if (!taken.has(labelKey(plain))) return plain;
  let n = 2;
  while (taken.has(labelKey(`${plain} (${n})`))) n++;
  return `${plain} (${n})`;
}

const oldestFirst = (a: Job, b: Job) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || a.id.localeCompare(b.id);

const namesOf = (value: Value) => [value.id, value.description, ...(value.aliases ?? [])].filter(Boolean).map(name => labelKey(name));

export interface JobReader<P extends Job> {
  /** the project a stored value means, or none */
  of: (value: string) => P | undefined;
  /** the project's name, with a number after it when an older project has the same one */
  title: (project: P) => string;
}

export function jobReader<P extends Job>(projects: readonly P[], nodes: readonly DimensionNode[] = []): JobReader<P> {
  const exact = new Map(projects.map(project => [project.id, project])), byId = new Map<string, P>(), byName = new Map<string, P>(), titles = new Map<string, string>(), taken = new Set<string>();
  for (const project of [...projects].sort(oldestFirst)) {
    if (!byId.has(labelKey(project.id))) byId.set(labelKey(project.id), project);
    const name = String(project.name ?? '').trim();
    if (name && !byName.has(labelKey(name))) byName.set(labelKey(name), project);
  }
  const known = new Map<string, P | undefined>();
  const read = (value: string): P | undefined => {
    // ids that differ only in capital letters are two projects
    const own = exact.get(value) ?? byId.get(labelKey(value));
    if (own) return own;
    // the label's own answer first, as the reports by label read it: the value may be a project's older name
    const { byId: coded, byName: named } = labelValueNodes(value, 'project', nodes);
    const node = coded ?? named.find(n => labelKey(n.description || '') === labelKey(value)) ?? named[0];
    const labelled = node && [node.id, node.description, ...(node.aliases ?? [])].filter(Boolean).map(name => byId.get(labelKey(name)) ?? byName.get(labelKey(name))).find(Boolean);
    const found = labelled ?? byName.get(labelKey(value));
    if (found || !value.includes('/')) return found;
    // "K/Phase" with value K called "Kitchen" is the project "Kitchen/Phase"
    const [root, ...rest] = value.split('/');
    const { byId: rootId, byName: rootNamed } = labelValueNodes(root.trim(), 'project', nodes);
    return [rootId ?? rootNamed[0]].flatMap(top => (top ? [top.description, ...(top.aliases ?? []), top.id] : []))
      .map(name => byName.get(labelKey([name, ...rest].join('/')))).find(Boolean);
  };
  const of = (raw: string): P | undefined => {
    const value = raw.trim();
    if (!value || value === 'Unassigned') return undefined;
    if (!known.has(value)) known.set(value, read(value));
    return known.get(value);
  };
  // what a value is or was called is its own project's: another project of that name is told apart
  const former = new Map<string, Set<string>>();
  for (const node of nodes) {
    const owner = labelKey(node.dimensionId) === 'project' ? of(node.id)?.id : undefined;
    if (owner) for (const name of namesOf(node)) former.set(name, (former.get(name) ?? new Set()).add(owner));
  }
  const real = new Set(projects.map(project => labelKey(project.name ?? '')));
  for (const project of [...projects].sort(oldestFirst)) {
    const name = String(project.name ?? '').trim() || project.id;
    // nor may a number made up here be what another project is really called
    const has = (key: string) => taken.has(key) || (key !== labelKey(name) && real.has(key)) || [...(former.get(key) ?? [])].some(owner => owner !== project.id);
    const title = freeName(name, { has });
    taken.add(labelKey(title));
    titles.set(project.id, title);
  }
  return {
    of,
    title: project => titles.get(project.id) ?? project.name,
  };
}

/**
 * What to save when a project gets a name. The name is made its own ("Kitchen (2)") when another project has it, or had it
 * and entries still say it. A project that had another name takes its value under the Project label along: the value gets
 * the new name and keeps the old one as another name, so what was written before stays with the project in every report.
 */
export function planJobName(job: Job & { before?: string }, others: readonly Job[], values: readonly DimensionNode[]): { name: string; value?: DimensionNode } {
  const before = job.before?.trim() ?? '';
  const theirs = new Set(others.flatMap(other => [labelKey(other.id), labelKey(other.name)]));
  // whose a value is, as the reports read it: a project may hold it only by a former name
  const { of: ownerOf } = jobReader<Job>([...others, ...(before ? [{ ...job, name: before }] : [])], values);
  const ofAnother = (value: Value) => { const owner = ownerOf(value.id); return Boolean(owner) && owner!.id !== job.id; };
  // of two projects that had this name the older one has the entries that say only the name, also when it is called something else by now
  const older = Boolean(before) && (others.some(other => labelKey(other.name) === labelKey(before) && oldestFirst(other, job) < 0)
    || values.some(value => ofAnother(value) && namesOf(value).includes(labelKey(before))));
  const renamed = Boolean(before) && labelKey(before) !== labelKey(job.name);
  const { byId, byName } = labelValueNodes(before, 'project', values);
  const own = before ? [values.find(value => value.id === job.id), byId, ...byName].find(value => value && !ofAnother(value)) : undefined;
  // a new project may take over a value that no other project has: that is how a label and its project come together
  const taken = new Set([...theirs, ...values.filter(value => value !== own && (renamed || ofAnother(value))).flatMap(namesOf)]);
  const name = freeName(job.name, taken);
  if (!renamed || labelKey(name) === labelKey(before) || (older && !own)) return { name };
  const paths = pathSpellings(before, values).filter(path => ownerOf(path)?.id === job.id && labelKey(path) !== labelKey(before));
  const aliases = [...new Map([...(own?.aliases ?? []), own?.description ?? '', ...(older ? [] : [before]), ...paths].filter(alias => alias && labelKey(alias) !== labelKey(name)).map(alias => [labelKey(alias), alias])).values()];
  return { name, value: { ...(own ?? { id: job.id, dimensionId: 'project', status: 'active' }), description: name, aliases } as DimensionNode };
}
