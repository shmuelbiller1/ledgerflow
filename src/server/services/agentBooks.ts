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
import { getFiscalQuarter, getFiscalYearBounds } from '../../lib/fiscalCalendar';
import { addDaysYMD, monthBoundsISO } from '../../lib/calendarDate';
import { todayIn } from './assistantFacts';
import type { ChartAccount, DimensionNode } from '../../types';
import { BOOKS_SUMMARY, booksSummary, type SummaryReport } from '../../areas/reports/server/booksSummary';
import { recordHash, type RecordType } from '../../lib/recordLinks';
import { getTrustedAppUrl } from '../utils/urlHelper';
import { loadLabelCatalog } from '../reports/labelledReports';
import { routeContract } from '../reports/reportContracts';
import { shapeAgentToolResult } from './assistantFieldPolicy';
import { configuredAssistantWorldScope, executeAgentRead } from './agentOperations';
import { cutLongNumbers, cutTypedText } from './partnerRecordView';
import { reportParameterNames } from './registeredReportsService';
import { partnerGetInput, partnerListInput, partnerSearchInput, redactLiveReport } from './sandboxTools';

/** Every report `books.read` can run, with the parameters each one takes. */
export const partnerBookReports = (): PartnerBookReport[] => PARTNER_BOOK_REPORTS.map(name => ({
  name, parameters: name === BOOKS_SUMMARY ? [] : isSideBySideReport(name) || name === 'contact-statement' ? routeContract('reports', 'GET', `/${partnerBookReportPath(name)}`)!.params.filter(param => param !== 'workspaceId') : reportParameterNames(name),
}));

export const partnerReportInput = z.object({
  report: z.enum(PARTNER_BOOK_REPORTS),
  /** the report's own parameters, such as startDate, endDate, asOfDate, basis and labels; one it does not take is refused */
  params: z.record(z.string().max(80), z.union([z.string().max(2000), z.number(), z.boolean()])).default({}),
}).strict();

/** The words people use for a period, worked out here with the books' own day and financial year. */
export const PARTNER_PERIODS = ['this_month', 'last_month', 'this_quarter', 'last_quarter', 'this_year', 'last_year', 'year_to_date'] as const;
type Period = typeof PARTNER_PERIODS[number];

export function periodDays(period: Period, today: string, fiscal: { month: number; day: number }): { startDate: string; endDate: string } {
  const dayBefore = (day: string) => addDaysYMD(day, -1);
  const month = (day: string) => { const { start, end } = monthBoundsISO(day); return { startDate: start, endDate: end }; };
  if (period === 'this_month') return month(today);
  if (period === 'last_month') return month(dayBefore(month(today).startDate));
  const quarterOf = (day: string) => { const { startDate, endDate } = getFiscalQuarter(day, fiscal.month, fiscal.day); return { startDate, endDate }; };
  if (period === 'this_quarter') return quarterOf(today);
  if (period === 'last_quarter') return quarterOf(dayBefore(quarterOf(today).startDate));
  const year = getFiscalYearBounds(today, fiscal.month, fiscal.day);
  if (period === 'this_year') return { startDate: year.startDate, endDate: year.endDate };
  if (period === 'year_to_date') return { startDate: year.startDate, endDate: today };
  const last = getFiscalYearBounds(dayBefore(year.startDate), fiscal.month, fiscal.day);
  return { startDate: last.startDate, endDate: last.endDate };
}

/** `period` in the parameters becomes the days the report itself takes. */
function withPeriod(input: Record<string, unknown>, workspace: Record<string, unknown>, now: number): Record<string, unknown> {
  const { period: asked, ...params } = (input.params ?? {}) as Record<string, unknown>;
  if (asked === undefined) return input;
  // the pages an app may offer write the same words with a hyphen (ownPages.ts)
  const period = typeof asked === 'string' ? asked.replaceAll('-', '_') : asked;
  if (!(PARTNER_PERIODS as readonly unknown[]).includes(period)) throw new AgentGrantRefused(`Give the period as one of ${PARTNER_PERIODS.join(', ')}, or give dates`, 400, 'INVALID_INPUT', { parameters: ['period'] });
  const takes = partnerBookReports().find(report => report.name === input.report)?.parameters ?? [];
  const dates = ['startDate', 'endDate', 'asOfDate'];
  if (dates.some(key => params[key] !== undefined)) throw new AgentGrantRefused('Give a period or dates, not both', 400, 'INVALID_INPUT', { parameters: ['period'] });
  if (!dates.some(key => takes.includes(key))) throw new AgentGrantRefused('This report takes no dates', 400, 'INVALID_INPUT', { parameters: ['period'] });
  const number = (value: unknown) => (typeof value === 'number' && value > 0 ? value : 1);
  const days = periodDays(period as Period, todayIn(typeof workspace.timezone === 'string' ? workspace.timezone : 'UTC', new Date(now)), { month: number(workspace.fiscalYearStartMonth), day: number(workspace.fiscalYearStartDay) });
  const values: Record<string, string> = { ...days, asOfDate: days.endDate };
  return { ...input, params: { ...params, ...Object.fromEntries(dates.filter(key => takes.includes(key)).map(key => [key, values[key]])) } };
}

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
function shownReport(body: unknown, labels?: unknown): Record<string, unknown> {
  const { titleHe: _he, titleEs: _es, emptyMessage, ...report } = redactLiveReport(body) as Record<string, unknown>;
  // the assistant speaks the person's language itself: one title and one header are enough
  if (Array.isArray(report.columns)) report.columns = report.columns.map(({ headerHe: _h, headerEs: _e, ...column }: Record<string, unknown>) => column);
  if (!Array.isArray(report.rows)) return report;
  if (!report.rows.length) {
    if (emptyMessage) report.emptyMessage = emptyMessage;
    // a label without a list of values takes any text, so a typing mistake looks like a true zero
    if (typeof labels === 'string' && labels) report.checkTheLabel = 'Nothing carries these labels in this period. If a label keeps no list of values, any text is taken: read by-label to see the values in use before you tell the person it is zero.';
  }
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

function shownWhole(report: string, body: unknown, params: unknown): Record<string, unknown> {
  if (report === 'contact-statement') {
    // what it owes (or is owed) before the period, each document and payment after that, and what is left; no address or bank account
    const { contactId, contactName, type, startDate, endDate, openingBalanceCents, entries, endingBalanceCents } = body as { contactName: string; entries: Array<Record<string, unknown>> } & Record<string, unknown>;
    const shown = shownReport({ rows: entries.map(({ id, date, type: kind, amountCents, runningBalanceCents, reference }) => ({ id, cells: { date, type: kind, reference, amountCents, runningBalanceCents } })) });
    return { reportId: report, type, contactId, contactName: cutLongNumbers(contactName), period: { startDate, endDate }, openingBalanceCents, ...shown, endingBalanceCents };
  }
  const shown = shownReport(body, (params as Record<string, unknown> | undefined)?.labels);
  return report === 'month-end-checklist' && Array.isArray(shown.rows) ? withLinks(shown) : shown;
}

/** Each part is read by the same door as if the app had asked for it, so nothing is shown here that it could not read alone. */
async function summaryOf(db: Firestore, context: AgentGrantContext, given: Record<string, unknown>, now: number): Promise<Record<string, unknown>> {
  if (Object.keys((given.params ?? {}) as object).length) throw new AgentGrantRefused('This report takes no parameters: it is about today', 400, 'INVALID_INPUT', { parameters: [] });
  const part = async (report: string, params: Record<string, string>) => await partnerReadBooks(db, context, 'report', { report, params }, now) as unknown as SummaryReport & Record<string, unknown>;
  // decides first if these books may be read at all now
  const { booksCurrency, amountUnit } = await part('trial-balance', {});
  const accounts = (await db.collection('chartAccounts').where('workspaceId', '==', context.workspaceId).get()).docs.map(doc => ({ ...doc.data(), id: doc.id }) as ChartAccount);
  const today = todayIn(typeof context.workspace.timezone === 'string' ? context.workspace.timezone : 'UTC', new Date(now));
  return { ...await booksSummary(part, accounts, today), booksCurrency, amountUnit };
}

/** Where the person deals with an open step: the closing page, and each record behind it. */
function withLinks(report: Record<string, unknown>): Record<string, unknown> {
  let app = '';
  try { app = getTrustedAppUrl(); } catch { /* no address is set: the person adds their own */ }
  const types: Record<string, RecordType> = { transactions: 'transaction', invoices: 'invoice', bills: 'bill', creditNotes: 'creditNote', vendorCredits: 'vendorCredit', bankLines: 'bankLine', journalEntries: 'journalEntry' };
  const rows = (report.rows as Array<{ id: string; depth?: number; cells: Record<string, unknown> }>).map(row => {
    // `<step>:<collection>:<record id>`; a step of the owner's own has a colon in its name too
    const type = types[String(row.cells.kind)], at = `:${String(row.cells.kind)}:`;
    return row.depth && type ? { ...row, link: `${app}/#${recordHash({ type, id: row.id.slice(row.id.indexOf(at) + at.length) })}` } : row;
  });
  return { ...report, rows, closePage: `${app}/#month-end-close` };
}

/** The numbers LedgerFlow gives people inside itself say nothing to an app outside. */
function withoutPeopleIds(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutPeopleIds);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'uid' && key !== 'byUid').map(([key, inner]) => [key, withoutPeopleIds(inner)]));
}

export async function partnerReadBooks(db: Firestore, context: AgentGrantContext, read: PartnerBookRead, raw: unknown, now = Date.now()): Promise<Record<string, unknown>> {
  requireAgentOperation(context, 'books.read');
  const { tool, schema } = READS[read];
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) throw new AgentGrantRefused('Invalid input for this read', 400, 'INVALID_INPUT', parsed.error.issues);
  const currency = typeof context.workspace.currency === 'string' ? context.workspace.currency.trim().toUpperCase() : '';
  if (!currency) throw new AgentGrantRefused('The workspace currency is not set', 409, 'INVALID_INPUT', { reason: 'WORKSPACE_CURRENCY_MISSING' });
  const given = read === 'report' ? withPeriod(parsed.data as Record<string, unknown>, context.workspace, now) : parsed.data as Record<string, unknown>;
  if (read === 'report' && given.report === BOOKS_SUMMARY) return summaryOf(db, context, given, now);
  const byLabel = read === 'report' && isSideBySideReport(given.report);
  const checked = byLabel ? await checkedLabel(db, context, given, now) : null;
  const input = checked?.input ?? given;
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
    ...(checked ? shownByLabel(String(input.report), result.body, checked.values) : read === 'report' ? shownWhole(String(input.report), result.body, input.params) : withoutPeopleIds(result.body) as Record<string, unknown>),
    booksCurrency: currency, amountUnit: 'minor units of the record’s own currency, else of booksCurrency',
  };
}
