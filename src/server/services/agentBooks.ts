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
import { PARTNER_BOOK_REPORTS, PARTNER_REPORT_ROWS_MAX, type PartnerBookRead, type PartnerBookReport } from '../../lib/agentPartnerContract';
import { executeAgentRead } from './agentOperations';
import { cutLongNumbers } from './partnerRecordView';
import { reportParameterNames } from './registeredReportsService';
import { partnerGetInput, partnerListInput, partnerSearchInput, redactLiveReport } from './sandboxTools';

/** Every report `books.read` can run, with the parameters each one takes. */
export const partnerBookReports = (): PartnerBookReport[] => PARTNER_BOOK_REPORTS.map(name => ({ name, parameters: reportParameterNames(name) }));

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

export async function partnerReadBooks(db: Firestore, context: AgentGrantContext, read: PartnerBookRead, raw: unknown, now = Date.now()): Promise<Record<string, unknown>> {
  requireAgentOperation(context, 'books.read');
  const { tool, schema } = READS[read];
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Invalid input for this read', 400, 'INVALID_INPUT', parsed.error.issues);
  const currency = typeof context.workspace.currency === 'string' ? context.workspace.currency.trim().toUpperCase() : '';
  if (!currency) throw new AgentGrantRefused('The workspace currency is not set', 409, 'INVALID_INPUT', { reason: 'WORKSPACE_CURRENCY_MISSING' });
  const input = parsed.data as Record<string, unknown>;
  const { caller, handle, options } = partnerReader(db, context);
  let result: Awaited<ReturnType<typeof executeAgentRead>>;
  try {
    result = await executeAgentRead(caller, handle, tool, read === 'report' ? { ...input, report: `registry/${String(input.report)}`, source: 'reports' } : input, options);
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
    ...(read === 'report' ? shownReport(result.body) : result.body as Record<string, unknown>),
    booksCurrency: currency, amountUnit: 'minor units of the record’s own currency, else of booksCurrency',
  };
}
