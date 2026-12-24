/**
 * The label filter a person builds on screen (#1319 LAB-6): one label and value, and more beside it. It is the reports'
 * filter value (`ReportLabelFilterValue`) in rows, so the statements, their exports, links and drill-downs all read one thing.
 */
import type { DimensionNode } from '../types';
import { labelValueNodes } from './dimensionUtils';
import { parseLabelExpression, type LabelExpression } from './labelExpression';
import type { ReportLabelFilterValue } from './reportLabelScope';
import { recordWords } from '../locales/areas/record-words';

export interface LabelFilterRow { dimensionId: string; value: string; beneath?: boolean }
/** a line carries one value per label, and three labels already name a very small part of the books */
export const MAX_LABEL_ROWS = 3;

/** The filter the finished rows make; a row without a value is still being filled in and counts for nothing. */
export function filterOfRows(rows: readonly LabelFilterRow[]): ReportLabelFilterValue | null {
  const [first, ...more] = rows.filter(r => r.dimensionId && r.value.trim())
    .map(r => ({ dimensionId: r.dimensionId, value: r.value.trim(), ...(r.beneath ? { beneath: true as const } : {}) }));
  return first ? { ...first, ...(more.length ? { and: more } : {}) } : null;
}

export function rowsOfFilter(filter: ReportLabelFilterValue | null | undefined): LabelFilterRow[] {
  if (!filter) return [];
  const { and = [], ...first } = filter;
  return [first, ...and];
}

/** A filter this screen's rows can show, from its text form; null for one they cannot (several values, or left out). */
export function filterOfText(text: string | null | undefined): ReportLabelFilterValue | null {
  if (!text) return null;
  let expr: LabelExpression;
  try { expr = parseLabelExpression(text); } catch { return null; }
  if (expr.clauses.length > MAX_LABEL_ROWS || expr.clauses.some(c => c.exclude || c.values.length !== 1)) return null;
  return filterOfRows(expr.clauses.map(c => ({ dimensionId: c.dimensionId, value: c.values[0], beneath: c.beneath })));
}

/** Whether the value typed has values under it, so "everything under it" is worth asking. */
export function hasValuesBeneath(row: LabelFilterRow, nodes: readonly DimensionNode[]): boolean {
  const { byId, byName } = labelValueNodes(row.value, row.dimensionId, nodes);
  const node = byId || (byName.length === 1 ? byName[0] : null);
  return Boolean(node) && nodes.some(n => n.parentId === node!.id && n.dimensionId === node!.dimensionId);
}

/** The same in the words of the screen's language. */
export function labelFilterScreenWords(filter: ReportLabelFilterValue, dimensions: ReadonlyArray<{ id: string; name?: string }> = []): string {
  return rowsOfFilter(filter).map(r => {
    const name = dimensions.find(d => d.id === r.dimensionId)?.name || r.dimensionId;
    return r.beneath ? recordWords.t('labelFilterRows.everythingUnder', { name, value: r.value }) : recordWords.t('labelFilterRows.text', { name, value: r.value });
  }).join('; ');
}

/** In English words, for an export file: "Property is house-1 (with everything under it); Tenant is Smith". */
export function labelFilterWords(filter: ReportLabelFilterValue, dimensions: ReadonlyArray<{ id: string; name?: string }> = []): string {
  return rowsOfFilter(filter).map(r => `${dimensions.find(d => d.id === r.dimensionId)?.name || r.dimensionId} is ${r.value}${r.beneath ? ' (with everything under it)' : ''}`).join('; ');
}

/** What the picker says; a report gives it in the person's language (ReportLabelFilter.tsx). */
export const LABEL_FILTER_TEXTS = {
  label: 'Label', kind: 'Label kind', value: 'Label value', all: 'All', example: 'e.g. Tel Aviv',
  beneath: 'With everything under it', add: 'Add another label', remove: (n: number) => `Remove label ${n}`,
};
export type LabelFilterTexts = typeof LABEL_FILTER_TEXTS;
