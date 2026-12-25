/**
 * #1470 E11 (docs/PLAN.md §21, level "Look"): an outside assistant reads the books its owner opened to it.
 *
 * It uses the same read operations as Flo (agentOperations.ts), so role, plan, two-step and the world boundary are checked in
 * one place. What may be seen of a record is decided in partnerRecordView.ts. This file only names the four reads, limits
 * how much one answer holds and says in which currency the amounts are.
 */
import crypto from 'node:crypto';
import { z } from 'zod';
import type { Firestore } from '../db/firestore';
import { AgentGrantRefused, agentRequestUser, assertAgentGrantUsable, requireAgentOperation, type AgentGrantContext } from '../auth/agentGrant';
import { CommandRefusal } from '../utils/commandExecutor';
import { isSideBySideReport, partnerBookReportPath, PARTNER_BOOK_REPORTS, PARTNER_REPORT_ROWS_MAX, type PartnerBookRead, type PartnerBookReport } from '../../lib/agentPartnerContract';
import { LabelExpressionError, LABEL_UNASSIGNED, resolveLabelExpression } from '../../lib/labelExpression';
import type { DimensionNode } from '../../types';
import { loadLabelCatalog } from '../reports/labelledReports';
import { routeContract } from '../reports/reportContracts';
import { shapeAgentToolResult } from './assistantFieldPolicy';
import { configuredAssistantWorldScope, executeAgentRead } from './agentOperations';
import { cutLongNumbers, cutTypedText } from './partnerRecordView';
import { reportParameterNames } from './registeredReportsService';
import { partnerGetInput, partnerListInput, partnerSearchInput, redactLiveReport } from './sandboxTools';

/** Every report `books.read` can run, with the parameters each one takes. */
export const partnerBookReports = (): PartnerBookReport[] => PARTNER_BOOK_REPORTS.map(name => ({
  name, parameters: isSideBySideReport(name) ? routeContract('reports', 'GET', `/${name}`)!.params.filter(param => param !== 'workspaceId') : reportParameterNames(name),
}));

export const partnerReportInput = z.object({
  report: z.enum(PARTNER_BOOK_REPORTS),
  /** the report's own parameters, such as startDate, endDate, asOfDate, basis and labels; one it does not take is refused */
  params: z.record(z.string().max(80), z.union([z.string().max(2000), z.number(), z.boolean()])).default({}),
}).strict();

const READS = {
  list: { tool: 'list_records', schema: partnerListInput },
  get: { tool: 'get_record', schema: partnerGetInput },
  search: { tool: 'search_records', schema: partnerSearchInput },
  report: { tool: 'run_report', schema: partnerReportInput },
} as const;
export const partnerReadSchema = (read: PartnerBookRead) => READS[read].schema;

/** Who is asking and which books, for the shared read operations. The scope id only keeps one connection's cache apart. */
export function partnerReader(db: Firestore, context: AgentGrantContext) {
  const id = crypto.createHash('sha256').update(`partner-read:${context.grant.id}`).digest('hex');
  const readsBooks = context.operations.includes('books.read');
  return {
    caller: {
      user: agentRequestUser(context), workspaceId: context.workspaceId, workspace: context.workspace, policy: 'partner' as const,
      issuedRole: context.role, plan: context.plan, readsBooks,
      effectivePolicy: `partner:${context.grant.id}:v${context.grant.tokenVersion}:${context.role}:${context.plan}:${readsBooks ? 'books' : 'totals'}`,
    },
    handle: { live: db, books: db, workspaceId: context.workspaceId, sandboxId: [[0, 8], [8, 12], [12, 16], [16, 20], [20, 32]].map(([from, to]) => id.slice(from, to)).join('-') },
    options: {
      namespace: 'partner' as const, client: `partner:${context.grant.clientId}`,
      timeZone: typeof context.workspace.timezone === 'string' ? context.workspace.timezone : 'UTC',
    },
  };
}

/** The rows of a report as an outside assistant may see them: at most PARTNER_REPORT_ROWS_MAX, long numbers in text cut. */
function shownReport(body: unknown): Record<string, unknown> {
  const report = redactLiveReport(body) as Record<string, unknown>;
  if (!Array.isArray(report.rows)) return report;
  const rows = report.rows as Array<{ cells?: Record<string, unknown> }>;
  const shown = rows.slice(0, PARTNER_REPORT_ROWS_MAX).map(row => ({
    ...row,
    ...(row.cells ? { cells: Object.fromEntries(Object.entries(row.cells).map(([key, cell]) => [key, typeof cell === 'string' && !/id$/i.test(key) ? cutLongNumbers(cell) : cell])) } : {}),
  }));
  return { ...report, rows: shown, ...(rows.length > shown.length ? { rowsNotShown: rows.length - shown.length, next: 'Ask for a shorter period to see the other rows.' } : {}) };
}

/** A report by label under a label or value these books do not have would answer zero, which reads as "nothing there". */
async function checkedLabel(db: Firestore, context: AgentGrantContext, input: Record<string, unknown>, now: number): Promise<{ input: Record<string, unknown>; values: readonly DimensionNode[] }> {
  const params = { ...(input.params as Record<string, unknown>) };
  const missing = ['dimensionId', ...(input.report === 'balance-sheet-by-label' ? ['value'] : [])].filter(key => typeof params[key] !== 'string' || !params[key]);
  if (missing.length) throw new AgentGrantRefused(`Give ${missing.join(' and ')}: the id of a label of these books${missing.includes('value') ? ' and of one of its values' : ''}`, 400, 'INVALID_INPUT', { parameters: missing });
  // The shared read decides first if these books may be read at all now (role, two-step sign-in): a refusal below names labels.
  await partnerReadBooks(db, context, 'list', { collection: 'chartAccounts', limit: 1 }, now);
  // decided before any label is looked up: a refusal here may name labels and values
  if (configuredAssistantWorldScope(context.workspace)) throw new AgentGrantRefused('The owner keeps assistants to one company of these books, so this report is not available.', 403, 'ASSISTANT_WORLD_SCOPE');
  if (params.value === LABEL_UNASSIGNED && input.report === 'balance-sheet-by-label') {
    throw new AgentGrantRefused('Give a value of the label. What carries none is in withoutThisLabel of every answer.', 400, 'INVALID_INPUT', { parameters: ['value'] });
  }
  const catalog = await loadLabelCatalog(db, context.workspaceId, context.workspace);
  try {
    const value = input.report === 'balance-sheet-by-label' ? String(params.value) : LABEL_UNASSIGNED;
    const [clause] = resolveLabelExpression({ clauses: [{ dimensionId: String(params.dimensionId), values: [value] }] }, catalog).clauses;
    params.dimensionId = clause.dimensionId;
    if (input.report === 'balance-sheet-by-label') params.value = clause.values[0];
    return { input: { ...input, params }, values: catalog.nodes.filter(node => node.dimensionId === clause.dimensionId) };
  } catch (error) {
    if (error instanceof LabelExpressionError) throw new AgentGrantRefused(error.message, 400, 'INVALID_INPUT', { reason: error.code, ...error.details });
    throw error;
  }
}

/** Only the reviewed figures of the report, with the name beside the id of each value. */
function shownByLabel(report: string, body: unknown, values: readonly DimensionNode[]): Record<string, unknown> {
  const shaped = cutTypedText(shapeAgentToolResult('run_report', body, report)) as Record<string, unknown>;
  // "Unassigned" is also what a line without a value is called, so it gets no name
  const names = new Map(values.filter(node => node.id !== LABEL_UNASSIGNED).map(node => [node.id, cutLongNumbers(node.description || node.id)]));
  const named = <T extends { value?: unknown }>(row: T) => {
    if (typeof row.value !== 'string') return row;
    return names.has(row.value) ? { ...row, name: names.get(row.value) } : { ...row, value: cutLongNumbers(row.value) };
  };
  return named({ ...shaped, ...(Array.isArray(shaped.columns) ? { columns: (shaped.columns as Array<{ value?: unknown }>).map(named) } : {}) } as { value?: unknown });
}

export async function partnerReadBooks(db: Firestore, context: AgentGrantContext, read: PartnerBookRead, raw: unknown, now = Date.now()): Promise<Record<string, unknown>> {
  requireAgentOperation(context, 'books.read');
  const { tool, schema } = READS[read];
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Invalid input for this read', 400, 'INVALID_INPUT', parsed.error.issues);
  const currency = typeof context.workspace.currency === 'string' ? context.workspace.currency.trim().toUpperCase() : '';
  if (!currency) throw new AgentGrantRefused('The workspace currency is not set', 409, 'INVALID_INPUT', { reason: 'WORKSPACE_CURRENCY_MISSING' });
  const byLabel = read === 'report' && isSideBySideReport((parsed.data as { report?: unknown }).report);
  const checked = byLabel ? await checkedLabel(db, context, parsed.data as Record<string, unknown>, now) : null;
  const input = checked?.input ?? parsed.data as Record<string, unknown>;
  const { caller, handle, options } = partnerReader(db, context);
  let result: Awaited<ReturnType<typeof executeAgentRead>>;
  try {
    result = await executeAgentRead(caller, handle, tool, read === 'report' ? { ...input, report: partnerBookReportPath(String(input.report)), source: 'reports' } : input, options);
  } catch (error) {
    if (error instanceof CommandRefusal) throw new AgentGrantRefused(error.message, error.status, error.code || 'FORBIDDEN', error.details);
    throw error;
  }
  if (result.status !== 200) {
    const body = (result.body ?? {}) as { code?: string; message?: string; details?: unknown };
    throw new AgentGrantRefused(body.message || 'This could not be read', result.status, result.status === 403 ? 'FORBIDDEN' : body.code || 'INVALID_INPUT', body.details);
  }
  // Stopped while it was being read: the answer is not given out.
  await assertAgentGrantUsable(db, { grantId: context.grant.id, workspaceId: context.workspaceId, personId: context.personId, tokenVersion: context.grant.tokenVersion, now });
  return {
    ...(checked ? shownByLabel(String(input.report), result.body, checked.values) : read === 'report' ? shownReport(result.body) : result.body as Record<string, unknown>),
    booksCurrency: currency, amountUnit: 'minor units of the record’s own currency, else of booksCurrency',
  };
}
