/**
 * Tool `check-the-books`: does the workspace pass the books’ own health check, and what the findings are.
 *
 * The run is the same one the nightly job and the health report run (`runDataChecks` over the same
 * sources), and every finding carries the same label and money the health report shows. The answer
 * holds at most CHECK_BOOKS_FINDINGS_MAX findings; the summary still counts them all.
 */
import { z } from 'zod';
import type { ChartAccount, Invoice, Bill, RecurringTransaction, Transaction } from '../../../types';
import type { Firestore } from '../../../server/db/firestore';
import { runDataChecks, type CheckContext } from '../../../lib/dataChecks';
import { formatTzDate } from '../../../server/utils/formatTzDate';
import type { BooksToolsContext } from './booksTools';
import { textFor } from './booksTools';

/** The answer holds at most this many findings; the summary counts every finding. */
export const CHECK_BOOKS_FINDINGS_MAX = 100;

export const checkBooksInput = z.object({
  asOfDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
    .describe('The day the health check checks against; omit for today'),
  locale: z.enum(['en', 'he', 'es']).optional()
    .describe('The language for the free-text in the answer; omit for English'),
}).strict();

export type CheckBooksInput = z.infer<typeof checkBooksInput>;

export interface CheckBooksAnswer {
  tool: 'check-the-books';
  asOfDate: string;
  verdict: 'all-clear' | 'problems';
  checks: Array<{
    id: string;
    severity: 'high' | 'medium' | 'low';
    title: string;
    description: string;
    record?: { type: string; id: string };
  }>;
  findingsNotShown: number;
  summary: {
    totalFindings: number;
    high: number;
    medium: number;
    low: number;
  };
  note: string;
}

export async function runCheckBooks(db: Firestore, ctx: BooksToolsContext, input: CheckBooksInput): Promise<CheckBooksAnswer> {
  const timeZone = typeof ctx.workspace.timezone === 'string' ? ctx.workspace.timezone : 'UTC';
  const asOf = input.asOfDate ?? formatTzDate(new Date(), timeZone);
  const ws = ctx.workspace as Record<string, unknown>;
  const transactions = (await db.collection('transactions').where('workspaceId', '==', ctx.workspaceId).get())
    .docs.map(doc => ({ ...doc.data(), id: doc.id }) as Transaction);
  const accounts = (await db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId).get())
    .docs.map(doc => ({ ...doc.data(), id: doc.id }) as ChartAccount);
  const invoices = (await db.collection('invoices').where('workspaceId', '==', ctx.workspaceId).get())
    .docs.map(doc => ({ ...doc.data(), id: doc.id }) as Invoice);
  const bills = (await db.collection('bills').where('workspaceId', '==', ctx.workspaceId).get())
    .docs.map(doc => ({ ...doc.data(), id: doc.id }) as Bill);
  const recurring = (await db.collection('recurringTransactions').where('workspaceId', '==', ctx.workspaceId).get())
    .docs.map(doc => ({ ...doc.data(), id: doc.id }) as RecurringTransaction);

  const checksCtx: CheckContext = {
    transactions,
    accounts,
    invoices,
    bills,
    recurring,
    today: asOf,
    baseCurrency: ctx.currency,
    books: ws as CheckContext['books'],
    dimensions: Array.isArray(ws.dimensions) ? ws.dimensions as CheckContext['dimensions'] : undefined,
  };

  const findings = runDataChecks(checksCtx);
  const bySeverity: Record<string, number> = { high: 0, medium: 0, low: 0 };
  for (const finding of findings) bySeverity[finding.severity] = (bySeverity[finding.severity] || 0) + 1;
  const shown = findings.slice(0, CHECK_BOOKS_FINDINGS_MAX);

  return {
    tool: 'check-the-books',
    asOfDate: asOf,
    verdict: findings.length ? 'problems' : 'all-clear',
    checks: shown.map(finding => ({
      id: finding.checkId,
      severity: finding.severity,
      title: finding.title,
      description: finding.description,
      ...(finding.record ? { record: finding.record } : {}),
    })),
    findingsNotShown: findings.length - shown.length,
    summary: {
      totalFindings: findings.length,
      high: bySeverity.high || 0,
      medium: bySeverity.medium || 0,
      low: bySeverity.low || 0,
    },
    note: textFor('The same findings the health report shows, from the same read over the same books.', input.locale ?? 'en'),
  };
}
