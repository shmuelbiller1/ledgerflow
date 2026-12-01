/**
 * Core registry primitives & workspace collection loaders for `ReportRegistry` (`#1073 §6 RPT-1`).
 *
 * Extracted from `registeredReportsService.ts` so financial-statement reports and operational
 * reports register into a single map without circular dependencies and while keeping every
 * module well below the 800-line quality ceiling.
 */
import { z } from 'zod';
import { addDaysYMD } from '../../lib/calendarDate';
import type { DocumentData, Firestore, Query } from '../db/firestore';
import type { ChartAccount, Transaction as LedgerTransaction } from '../../types';
import type {
  RegisteredReportMetadata,
  ReportCategory,
  ReportColumnSpec,
  ReportExportFormat,
  ReportRow,
  ReportScope,
} from '../reports/registry';

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const dayParam = z.string().regex(DAY_RE, 'Expected YYYY-MM-DD');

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
  readonly category: ReportCategory;
  readonly description: string;
  readonly paramsSchema: TSchema;
  readonly columns: readonly ReportColumnSpec[];
  readonly emptyMessage: string;
  readonly supportedExports?: readonly ReportExportFormat[];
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

export function registerReport<TSchema extends z.ZodType, TMeta = Record<string, unknown>>(
  definition: RegisteredReportDefinition<TSchema, TMeta>,
): RegisteredReportDefinition<TSchema, TMeta> {
  REGISTRY.set(definition.id, definition as unknown as RegisteredReportDefinition<z.ZodType, unknown>);
  return definition;
}

export function getRegisteredReport(
  reportId: string,
): RegisteredReportDefinition<z.ZodType, unknown> | undefined {
  return REGISTRY.get(reportId);
}

export function listRegisteredReportsMetadata(): RegisteredReportMetadata[] {
  return [...REGISTRY.values()].map(def => ({
    id: def.id,
    title: def.title,
    ...(def.titleHe ? { titleHe: def.titleHe } : {}),
    category: def.category,
    description: def.description,
    columns: def.columns,
    supportedExports: def.supportedExports ?? ['json', 'csv', 'xlsx'],
    inputSchema: z.toJSONSchema(def.paramsSchema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>,
  }));
}

export async function loadWorkspaceCollection<T>(
  db: Firestore,
  collectionName: string,
  workspaceId: string,
): Promise<T[]> {
  const query = db.collection(collectionName).where('workspaceId', '==', workspaceId);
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

export async function loadWorkspaceAccountsAndTransactions(
  db: Firestore,
  workspaceId: string,
  startDate?: string,
  endDate?: string,
): Promise<{ accounts: ChartAccount[]; transactions: LedgerTransaction[] }> {
  const accountsSnap = await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get();
  let txQuery: Query = db.collection('transactions').where('workspaceId', '==', workspaceId);
  if (startDate) txQuery = txQuery.where('date', '>=', startDate);
  if (endDate) txQuery = txQuery.where('date', '<', addDaysYMD(endDate, 1));

  const transactions: LedgerTransaction[] = [];
  const maybeStream = (txQuery as unknown as { stream?: () => AsyncIterable<{ id: string; data: () => DocumentData }> }).stream;
  if (typeof maybeStream === 'function') {
    for await (const chunk of maybeStream.call(txQuery)) {
      transactions.push({ ...chunk.data(), id: chunk.id } as LedgerTransaction);
    }
  } else {
    const snap = await txQuery.get();
    for (const doc of snap.docs) {
      transactions.push({ ...doc.data(), id: doc.id } as LedgerTransaction);
    }
  }

  return {
    accounts: accountsSnap.docs.map(doc => ({ id: doc.id, ...doc.data() }) as ChartAccount),
    transactions,
  };
}
