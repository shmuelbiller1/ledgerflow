/** What the registered reports of documents share: the label filter of a request, and the day of a document. */
import { FULL_LABEL_SUPPORT } from '../../../lib/labelExpression';
import type { Firestore } from '../../../server/db/firestore';
import { LabelFilterRefusal, labelExpressionFromParams, resolveRequestLabels } from '../../../server/reports/labelledReports';
import { ReportRegistryError } from '../../../server/services/registeredReportCore';

/** The label filter of a request, resolved; a filter that cannot be read or honoured is a 400, never left out. */
export async function labelsOrRefusal(ctx: { db: Firestore; scope: { workspaceId: string }; workspaceData: Record<string, unknown> }, text: string | undefined) {
  if (text === undefined) return null;
  try {
    return await resolveRequestLabels(ctx.db, ctx.scope.workspaceId, ctx.workspaceData, labelExpressionFromParams({ labels: text }), FULL_LABEL_SUPPORT);
  } catch (err) {
    throw err instanceof LabelFilterRefusal ? new ReportRegistryError(400, err.code, err.message, err.details) : err;
  }
}

/** The day a document is dated. */
export function effectiveDocDate(doc: unknown): string | undefined {
  const rec = (doc ?? {}) as { date?: unknown; issueDate?: unknown };
  const raw = (typeof rec.date === 'string' && rec.date.trim()) || (typeof rec.issueDate === 'string' && rec.issueDate.trim()) || '';
  return raw ? raw.slice(0, 10) : undefined;
}

/** The same for a report of documents: a document is in no category of account, only the lines of its entry are. */
export async function documentLabelsOrRefusal(ctx: Parameters<typeof labelsOrRefusal>[0], text: string | undefined) {
  const labels = await labelsOrRefusal(ctx, text);
  if (labels?.clauses.some(clause => clause.dimensionId === 'category')) throw new ReportRegistryError(400, 'LABEL_UNSUPPORTED', 'This report cannot filter by category; use profit-and-loss');
  return labels;
}
