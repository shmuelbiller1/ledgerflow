/**
 * Core registry primitives & workspace collection loaders for `ReportRegistry` (`#1073 §6 RPT-1`).
 */
import { z } from '../../lib/validation';
import { addDaysYMD } from '../../lib/calendarDate';
import type { DocumentData, Firestore, Query } from '../db/firestore';
import type { ChartAccount, Transaction as LedgerTransaction } from '../../types';
import type {
  RegisteredReportMetadata,
  ReportCategory,
  ReportColumnKind,
  ReportColumnSpec,
  ReportContract,
  ReportExportFormat,
  ReportRow,
  ReportScope,
} from '../reports/registry';

export type { ReportContract };

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoCalendarDay(value: string): boolean {
  if (!DAY_RE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDay = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= maxDay;
}

export const dayParam = z
  .string()
  .regex(DAY_RE, 'Expected YYYY-MM-DD')
  .refine(isValidIsoCalendarDay, 'Invalid calendar date');

export const dateRangeParams = z
  .object({ startDate: dayParam.optional(), endDate: dayParam.optional() })
  .strict()
  .refine(p => !p.startDate || !p.endDate || p.startDate <= p.endDate, {
    message: 'startDate must be on or before endDate',
    path: ['endDate'],
  });

export const asOfParams = z.object({ asOfDate: dayParam.optional() }).strict();

export function reportCol(
  id: string,
  header: string,
  headerHe: string,
  kind: ReportColumnKind,
  align: 'left' | 'right' = kind === 'text' || kind === 'date' ? 'left' : 'right',
  headerEs?: string,
): ReportColumnSpec {
  return { id, header, headerHe, ...(headerEs ? { headerEs } : {}), kind, align };
}

type ReportColumnRow = { en: string; he: string; es?: string };

/** Builds a report's columns from its translated text rows in one place, keeping every language column. */
export function reportColsFromRows(
  rows: object,
  prefix: string,
  specs: ReadonlyArray<readonly [id: string, rowKey: string, kind: ReportColumnKind]>,
): ReportColumnSpec[] {
  const table = rows as Record<string, ReportColumnRow | undefined>;
  return specs.map(([id, rowKey, kind]) => {
    const row = table[`${prefix}.${rowKey}`];
    return row ? reportCol(id, row.en, row.he, kind, undefined, row.es) : reportCol(id, rowKey, rowKey, kind);
  });
}

export function inOptionalDateRange(date: string | undefined, startDate?: string, endDate?: string): boolean {
  if (!date) return !startDate && !endDate;
  return (!startDate || date >= startDate) && (!endDate || date <= endDate);
}

export class ReportRegistryError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ReportRegistryError';
  }
}

export interface ReportComputeContext {
  readonly db: Firestore;
  readonly scope: ReportScope;
  readonly workspaceData: Record<string, unknown>;
}

export interface ReportComputationResult<TMeta = Record<string, unknown>> {
  rows: ReportRow[];
  totals?: Record<string, string | number | null>;
  metadata?: TMeta;
  scope?: Partial<Pick<ReportScope, 'basis' | 'period' | 'labelFilter'>>;
}

export interface RegisteredReportDefinition<
  TSchema extends z.ZodType = z.ZodType,
  TMeta = Record<string, unknown>,
> {
  readonly id: string;
  readonly title: string;
  readonly titleHe?: string;
  readonly titleEs?: string;
  readonly category: ReportCategory;
  readonly description: string;
  readonly paramsSchema: TSchema;
  readonly columns: readonly ReportColumnSpec[];
  readonly emptyMessage: string;
  readonly supportedExports?: readonly ReportExportFormat[];
  readonly contract: ReportContract;
  compute(
    ctx: ReportComputeContext,
    params: z.output<TSchema>,
  ): Promise<ReportComputationResult<TMeta>>;
}

export function defineReport<TSchema extends z.ZodType, TMeta = Record<string, unknown>>(
  def: RegisteredReportDefinition<TSchema, TMeta>,
): RegisteredReportDefinition<TSchema, TMeta> {
  if (!/^[a-z][a-z0-9-]{1,63}$/.test(def.id)) {
    throw new Error(`Invalid report id "${def.id}": must match /^[a-z][a-z0-9-]{1,63}$/`);
  }
  if (!def.title.trim()) {
    throw new Error(`Report "${def.id}" requires a non-empty title`);
  }
  if (def.columns.length === 0) {
    throw new Error(`Report "${def.id}" must declare at least one column`);
  }
  return def;
}

const REGISTRY = new Map<string, RegisteredReportDefinition<z.ZodType, unknown>>();
/** Reports only a connected AI grant may run; they are not part of the screens' report list or personal pages. */
const PARTNER_REGISTRY = new Map<string, RegisteredReportDefinition<z.ZodType, unknown>>();

export function registerReport<TSchema extends z.ZodType, TMeta = Record<string, unknown>>(
  definition: RegisteredReportDefinition<TSchema, TMeta>,
): RegisteredReportDefinition<TSchema, TMeta> {
  REGISTRY.set(definition.id, definition as unknown as RegisteredReportDefinition<z.ZodType, unknown>);
  return definition;
}

export function registerPartnerReport<TSchema extends z.ZodType, TMeta = Record<string, unknown>>(
  definition: RegisteredReportDefinition<TSchema, TMeta>,
): RegisteredReportDefinition<TSchema, TMeta> {
  PARTNER_REGISTRY.set(definition.id, definition as unknown as RegisteredReportDefinition<z.ZodType, unknown>);
  return definition;
}

/** The parameters a report takes, by name, read from its own schema. */
export function reportParameterNames(reportId: string): string[] {
  const schema = (getRegisteredReport(reportId) ?? getPartnerReport(reportId))?.paramsSchema;
  return schema instanceof z.ZodObject ? Object.keys(schema.shape) : [];
}

export function getRegisteredReport(
  reportId: string,
): RegisteredReportDefinition<z.ZodType, unknown> | undefined {
  return REGISTRY.get(reportId);
}

export function getPartnerReport(
  reportId: string,
): RegisteredReportDefinition<z.ZodType, unknown> | undefined {
  return PARTNER_REGISTRY.get(reportId);
}

export function listRegisteredReportsMetadata(): RegisteredReportMetadata[] {
  return [...REGISTRY.values()].map(def => ({
    id: def.id,
    title: def.title,
    ...(def.titleHe ? { titleHe: def.titleHe } : {}),
    ...(def.titleEs ? { titleEs: def.titleEs } : {}),
    category: def.category,
    description: def.description,
    columns: def.columns,
    supportedExports: def.supportedExports ?? ['json', 'csv', 'xlsx'],
    inputSchema: z.toJSONSchema(def.paramsSchema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>,
    contract: def.contract,
  }));
}

/** RCC-1: the parameter names a report's schema accepts (the coverage matrix and its test read them). */
export function reportParamNames(def: Pick<RegisteredReportDefinition, 'paramsSchema'>): string[] {
  const schema = z.toJSONSchema(def.paramsSchema, { io: 'input', unrepresentable: 'any' }) as { properties?: Record<string, unknown> };
  return Object.keys(schema.properties || {});
}

/** RCC-1: the `labels` parameter of the reports that take a label filter (labelExpression.ts text form). */
export const labelsParam = z.string().trim().min(1).max(2000);

/** Every registered definition (the coverage matrix walks them). */
export function listRegisteredReports(): ReadonlyArray<RegisteredReportDefinition<z.ZodType, unknown>> {
  return [...REGISTRY.values()];
}

async function collectQueryDocs<T>(query: Query): Promise<T[]> {
  const rows: T[] = [];
  const maybeStream = (query as unknown as { stream?: () => AsyncIterable<{ id: string; data: () => DocumentData }> }).stream;
  if (typeof maybeStream === 'function') {
    for await (const chunk of maybeStream.call(query)) {
      rows.push({ ...chunk.data(), id: chunk.id } as T);
    }
    return rows;
  }
  const snap = await query.get();
  for (const doc of snap.docs) {
    rows.push({ ...doc.data(), id: doc.id } as T);
  }
  return rows;
}

export async function loadWorkspaceCollection<T>(
  db: Firestore,
  collectionName: string,
  workspaceId: string,
): Promise<T[]> {
  return collectQueryDocs<T>(db.collection(collectionName).where('workspaceId', '==', workspaceId));
}

export async function loadWorkspaceAccountsAndTransactions(
  db: Firestore,
  workspaceId: string,
  startDate?: string,
  endDate?: string,
): Promise<{ accounts: ChartAccount[]; transactions: LedgerTransaction[] }> {
  let txQuery: Query = db.collection('transactions').where('workspaceId', '==', workspaceId);
  if (startDate) txQuery = txQuery.where('date', '>=', startDate);
  if (endDate) txQuery = txQuery.where('date', '<', addDaysYMD(endDate, 1));
  const [accountsSnap, transactions] = await Promise.all([
    db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get(),
    collectQueryDocs<LedgerTransaction>(txQuery),
  ]);
  return {
    accounts: accountsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }) as ChartAccount),
    transactions,
  };
}
