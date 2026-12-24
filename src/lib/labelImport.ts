/**
 * Labels in (AI #5 batch, 7 Dec): label types and their values from a CSV file, planned whole before anything
 * is written, so a dry run shows exactly what an import would add and which rows stop it.
 *
 * The import only ever adds. A value already in the books (same code, name or alias in the same label) is left
 * as it is; an archived one is brought back. It never renames, re-parents or archives a value, and never touches
 * an entry. The QuickBooks and Xero importers use the same plan for their classes, locations and tracking
 * categories, so a value is created once whichever file names it first.
 */
import type { DimensionDefinition, DimensionNode } from '../types';
import { parseCsvCheckedWithLines, unguardCsvCell } from './csv';
import { deriveDimensionAxisId, matchDimensionNode, norm } from './dimensionNodeCore';
import { displayDimensionName, plainDimensionName, suggestNextDimensionNodeId } from './dimensionUtils';
import { normalizeSearchText } from './textNormalization';
import { importWords } from '../locales/areas/import-words';

/** The file's columns; Code, Parent and Aliases may be left out or empty. Also the label values export. */
export const LABEL_CSV_HEADERS = ['Label', 'Code', 'Name', 'Parent', 'Aliases'] as const;
/** The export adds Status; the import skips a row marked archived, so a file read back never revives one. */
export const LABEL_VALUES_EXPORT_HEADERS = [...LABEL_CSV_HEADERS, 'Status'] as const;

/** One value named by a file: the label (type) it belongs to and the value's name, with its file row. */
export interface LabelImportRow {
  /** 1-based physical line in the file, header counted */
  row: number;
  label: string;
  name: string;
  code?: string;
  /** the code or name of the value this one sits under, in the same label (new values only) */
  parent?: string;
  aliases?: string[];
}

export interface LabelImportProblem { row: number; message: string }

export interface LabelImportPlan {
  /** label types the books do not have yet */
  addAxes: DimensionDefinition[];
  /** values the books do not have yet */
  create: DimensionNode[];
  /** archived values the file names again: brought back as they were */
  reactivate: DimensionNode[];
  /** rows naming a value that is already there and active (in the books, or earlier in the same file) */
  unchanged: number;
  /** anything that stops the import; it is all or nothing */
  problems: LabelImportProblem[];
  /** the label type id for a label as the file wrote it (`norm`) */
  axisIds: Map<string, string>;
  /** the value id for a label type id and a value name as the file wrote it: see `labelValueKey` */
  valueIds: Map<string, string>;
}

// the write commands' own limits (src/server/commands/dimensions.ts), so a file this app wrote always reads back
const MAX_LABEL_NAME = 120;
const MAX_VALUE_NAME = 300;
const MAX_CODE = 120;
const MAX_ALIASES = 50;
const MAX_ALIAS = 300;

/** How names are compared (never stored): case, accent form, Hebrew vowel marks and direction marks folded away. */
export const labelFold = (value: string) => normalizeSearchText(norm(value)).trim();

/** A value of this label whose code, name or alias reads the same once folded. */
const findByFoldedName = (nodes: readonly DimensionNode[], axisId: string, text: string) => nodes.find(node => node.dimensionId === axisId
  && [node.id, node.description, ...(node.aliases ?? [])].some(known => labelFold(known) === labelFold(text)));

/** The key of `LabelImportPlan.valueIds`: a label type id and a value's name or code. */
export const labelValueKey = (axisId: string, value: string) => `${axisId}\u0000${labelFold(value)}`;

const COLUMNS: Record<'label' | 'code' | 'name' | 'parent' | 'aliases' | 'status', readonly string[]> = {
  label: ['label', 'label type', 'dimension', 'type'],
  code: ['code', 'value code', 'id'],
  get name() { return [importWords.t('labelImport.name'), 'value', 'value name', 'description']; },
  parent: ['parent', 'parent code', 'parent value'],
  aliases: ['aliases', 'alias', 'also known as'],
  status: ['status'],
};

/**
 * Reads a label file: a header row naming at least Label and Name (any order, any case), then one value per row.
 * Aliases are separated by `;` or `|`; a row whose Status is `archived` (as the export writes it) is skipped. A cell this app wrote with a leading apostrophe (formula guard) reads back
 * as typed. Blank rows are skipped. Throws when the file has no such header.
 */
export function readLabelCsv(text: string): LabelImportRow[] {
  const { rows, lines } = parseCsvCheckedWithLines(text);
  const header = (rows[0] ?? []).map(cell => norm(cell.replace(/^\uFEFF/, '')));
  const at = (key: keyof typeof COLUMNS) => header.findIndex(cell => COLUMNS[key].includes(cell));
  const index = { label: at('label'), code: at('code'), name: at('name'), parent: at('parent'), aliases: at('aliases'), status: at('status') };
  if (index.label < 0 || index.name < 0) throw new Error(importWords.t('labelImport.fileNeedsHeaderRowLeast'));
  const cell = (row: string[], i: number) => (i < 0 ? '' : unguardCsvCell(String(row[i] ?? '')).trim());
  const out: LabelImportRow[] = [];
  rows.slice(1).forEach((row, i) => {
    if (row.every(value => !String(value ?? '').trim())) return;
    if (norm(cell(row, index.status)) === 'archived') return;
    const aliases = cell(row, index.aliases).split(/[;|]/).map(alias => alias.trim()).filter(Boolean);
    out.push({
      row: lines[i + 1] ?? i + 2, label: cell(row, index.label), name: cell(row, index.name),
      ...(cell(row, index.code) ? { code: cell(row, index.code) } : {}),
      ...(cell(row, index.parent) ? { parent: cell(row, index.parent) } : {}),
      ...(aliases.length ? { aliases } : {}),
    });
  });
  return out;
}

/**
 * What importing these rows would do to books with these label types and values (all of one workspace). Pure:
 * the dry run shows it, `applyLabelImport` writes it. Rows are checked in file order; a value named twice is
 * created once.
 */
export function planLabelImport(rows: readonly LabelImportRow[], axes: readonly DimensionDefinition[], nodes: readonly DimensionNode[]): LabelImportPlan {
  const plan: LabelImportPlan = { addAxes: [], create: [], reactivate: [], unchanged: 0, problems: [], axisIds: new Map(), valueIds: new Map() };
  const problem = (row: number, message: string) => plan.problems.push({ row, message });
  const all: DimensionNode[] = [...nodes];
  const original = new Set(nodes);
  const parents: Array<{ node: DimensionNode; parent: string; row: number }> = [];

  const axisFor = (label: string): string => {
    const key = labelFold(label);
    const known = plan.axisIds.get(key)
      ?? [...axes, ...plan.addAxes].find(axis => labelFold(axis.id) === key || labelFold(axis.name) === key || labelFold(plainDimensionName(axis)) === key || labelFold(displayDimensionName(axis)) === key)?.id;
    if (known) { plan.axisIds.set(key, known); return known; }
    const id = deriveDimensionAxisId(label, [...axes, ...plan.addAxes]);
    plan.addAxes.push({ id, name: label.trim(), sortOrder: axes.length + plan.addAxes.length });
    plan.axisIds.set(key, id);
    return id;
  };

  for (const entry of rows) {
    const { row } = entry;
    const label = entry.label.trim();
    const name = entry.name.trim();
    const code = entry.code?.trim();
    if (!label) { problem(row, importWords.t('labelImport.hasNoLabelLabelColumn')); continue; }
    if (label.length > MAX_LABEL_NAME) { problem(row, importWords.t('labelImport.labelNameLongerThanCharacters', { maxLabelName: MAX_LABEL_NAME })); continue; }
    if (!name) { problem(row, importWords.t('labelImport.hasNoValueNameName')); continue; }
    if (name.length > MAX_VALUE_NAME) { problem(row, importWords.t('labelImport.valueNameLongerThanCharacters', { maxValueName: MAX_VALUE_NAME })); continue; }
    if (code && (code.length > MAX_CODE || /[/\\]/.test(code))) { problem(row, importWords.t('labelImport.codeLongerThanCharactersHas', { code, maxCode: MAX_CODE })); continue; }
    const aliases = entry.aliases ?? [];
    if (aliases.length > MAX_ALIASES) { problem(row, importWords.t('labelImport.hasAliasesMostKeptPer', { count: aliases.length, maxAliases: MAX_ALIASES })); continue; }
    const longAlias = aliases.find(alias => alias.length > MAX_ALIAS);
    if (longAlias) { problem(row, importWords.t('labelImport.aliasLongerThanCharacters', { longAlias: longAlias.slice(0, 40), maxAlias: MAX_ALIAS })); continue; }
    const axisId = axisFor(label);
    const byCode = code ? all.find(node => node.dimensionId === axisId && labelFold(node.id) === labelFold(code)) : undefined;
    const byName = matchDimensionNode(all, axisId, name) ?? findByFoldedName(all, axisId, name);
    if (byCode && labelFold(byCode.description) !== labelFold(name) && !byCode.aliases?.some(alias => labelFold(alias) === labelFold(name))) {
      problem(row, importWords.t('labelImport.codeAlreadyValue', { code: String(code), description: byCode.description, label })); continue;
    }
    if (code && !byCode && byName) { problem(row, importWords.t('labelImport.alreadyValueCode', { name, label, id: byName.id })); continue; }
    const existing = byCode ?? byName;
    if (existing) {
      plan.valueIds.set(labelValueKey(axisId, name), existing.id);
      if (original.has(existing) && existing.status === 'archived' && !plan.reactivate.some(node => node.id === existing.id && node.dimensionId === axisId)) {
        plan.reactivate.push({ ...existing, status: 'active' });
      } else {
        plan.unchanged += 1;
      }
      continue;
    }
    const id = code || suggestNextDimensionNodeId(axisId, all);
    const node: DimensionNode = { id, dimensionId: axisId, description: name, status: 'active', ...(entry.aliases?.length ? { aliases: [...entry.aliases] } : {}) };
    all.push(node);
    plan.create.push(node);
    plan.valueIds.set(labelValueKey(axisId, name), id);
    if (entry.parent?.trim()) parents.push({ node, parent: entry.parent.trim(), row });
  }

  // parents last, so a value may sit under one written further down the file
  for (const { node, parent, row } of parents) {
    const target = all.find(candidate => candidate.dimensionId === node.dimensionId && labelFold(candidate.id) === labelFold(parent))
      ?? matchDimensionNode(all, node.dimensionId, parent) ?? findByFoldedName(all, node.dimensionId, parent);
    if (!target) { problem(row, importWords.t('labelImport.parentNotValueSameLabel', { parent })); continue; }
    if (target.id === node.id) { problem(row, importWords.t('labelImport.valueCannotSitUnderItself')); continue; }
    node.parentId = target.id;
  }
  for (const { node, row } of parents) {
    const seen = new Set<string>([node.id]);
    let step = node.parentId ? all.find(candidate => candidate.dimensionId === node.dimensionId && candidate.id === node.parentId) : undefined;
    while (step) {
      if (seen.has(step.id)) { problem(row, importWords.t('labelImport.parentsGoRoundCircle', { description: node.description })); break; }
      seen.add(step.id);
      const next = step.parentId;
      step = next ? all.find(candidate => candidate.dimensionId === node.dimensionId && candidate.id === next) : undefined;
    }
  }
  plan.problems.sort((a, b) => a.row - b.row);
  return plan;
}

/** The label values as a file the import reads back (archived ones included, marked in a last column). */
export function labelValuesCsvRows(axes: readonly DimensionDefinition[], nodes: readonly DimensionNode[]): string[][] {
  const order = new Map(axes.map((axis, i) => [axis.id, i]));
  return nodes
    .filter(node => order.has(node.dimensionId))
    .slice()
    .sort((a, b) => (order.get(a.dimensionId)! - order.get(b.dimensionId)!) || a.id.localeCompare(b.id, undefined, { numeric: true }))
    .map(node => [plainDimensionName(axes[order.get(node.dimensionId)!]), node.id, node.description, node.parentId ?? '', (node.aliases ?? []).join('; '), node.status === 'archived' ? 'archived' : '']);
}
