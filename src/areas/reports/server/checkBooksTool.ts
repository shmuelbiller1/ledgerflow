/**
 * Tool `check-the-books`: does the workspace pass the books’ own health check, and what the findings are.
 *
 * The run is the same one the nightly job and the health report run (`runDataChecks` over the same
 * sources), and every finding carries the same label and money the health report shows.
 */
import { z } from 'zod';
import type { ChartAccount, Invoice, Bill, RecurringTransaction, Transaction } from '../../../types';
import type { Firestore } from '../../../server/db/firestore';
import { runDataChecks, type CheckContext } from '../../../lib/dataChecks';
import type { BooksToolsContext } from './booksTools';
import { textFor } from './booksTools';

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
  summary: {
    totalFindings: number;
    high: number;
    medium: number;
    low: number;
  };
  note: string;
}

export async function runCheckBooks(db: Firestore, ctx: BooksToolsContext, input: CheckBooksInput): Promise<CheckBooksAnswer> {
  const asOf = input.asOfDate ?? new Date().toISOString().slice(0, 10);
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

  return {
    tool: 'check-the-books',
    asOfDate: asOf,
    verdict: findings.length ? 'problems' : 'all-clear',
    checks: findings.map(finding => ({
      id: finding.checkId,
      severity: finding.severity,
      title: finding.title,
      description: finding.description,
      ...(finding.record ? { record: finding.record } : {}),
    })),
    summary: {
      totalFindings: findings.length,
      high: bySeverity.high || 0,
      medium: bySeverity.medium || 0,
      low: bySeverity.low || 0,
    },
    note: textFor({
      en: 'The same findings the health report shows, from the same read over the same books.',
      he: 'מאותם ממצאים שמציע דוח הבריאות, מאותה קריאה על אותם הספרים.',
      es: 'Los mismos hallazgos que muestra el informe de salud, de la misma lectura sobre los mismos libros.',
    }, input.locale ?? 'en'),
  };
}
