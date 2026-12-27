/**
 * Tool `explain-figure`: the entries behind a figure, for a connected app, built from the books’ own
 * explain code (src/server/reports/explain.ts) — the same lines, the same rules and the same figure
 * as the `/explain` answer. Each line carries a link to the entry and, when the money came from a
 * document, to the document.
 */
import { z } from 'zod';
import type { ChartAccount, Transaction } from '../../../types';
import type { Firestore } from '../../../server/db/firestore';
import { explainFigure, type Explanation } from '../../../server/reports/explain';
import { FULL_LABEL_SUPPORT, type ResolvedLabelExpression } from '../../../lib/labelExpression';
import { LabelFilterRefusal, labelExpressionFromParams, resolveRequestLabels } from '../../../server/reports/labelledReports';
import type { BooksToolsContext, LocalizedText } from './booksTools';
import { appUrl, loadTransactions, recordLink, textFor } from './booksTools';

/** The answer holds at most this many lines; the rest is asked for with a narrower period. */
export const EXPLAIN_FIGURE_LINES_MAX = 500;

export const explainFigureInput = z.object({
  accountIds: z.array(z.string().min(1).max(200)).min(1).max(50)
    .describe('The account ids whose lines make up the figure.'),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional()
    .describe('First day of the figure (activity); omit for a balance, which includes the accounts’ own opening balances'),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  labelDimension: z.string().max(100).optional(),
  labelValue: z.string().max(200).optional(),
  labels: z.string().trim().min(1).max(2000).optional()
    .describe('Label filter in the books’ text form, e.g. "region=NORTH|SOUTH;department!=SALES". Give it instead of labelDimension and labelValue'),
  locale: z.enum(['en', 'he', 'es']).optional()
    .describe('The language for the free-text in the answer; omit for English'),
}).strict();

export type ExplainFigureInput = z.infer<typeof explainFigureInput>;

/** The files attached to a document, by its id (documents linked to the invoice or bill). */
async function attachmentCounts(db: Firestore, workspaceId: string, documentIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (!documentIds.length) return counts;
  try {
    const rows = await db.readRows<{ id: string; n: number }>(
      `select data->>'linkedId' as id, count(*)::int as n from ${db.tableSource('documents')}
        where workspace_id = $1 and data->>'linkedId' = any($2) group by 1`,
      [workspaceId, documentIds],
    );
    for (const row of rows) counts.set(row.id, row.n);
  } catch {
    // attachments are a courtesy; a missing documents table must not stop the answer
  }
  return counts;
}

export interface ExplainFigureAnswer {
  tool: 'explain-figure';
  completeness: Explanation['completeness'];
  currency: string;
  period: { startDate: string | null; endDate: string | null };
  /** the one sentence the books say about what this figure is, in the asked language */
  completenessNote: string;
  totalCents: number;
  entries: number;
  accountNames: Record<string, string>;
  labelScope?: { expression: string; description: string };
  lines: Array<{
    key: string;
    transactionId: string | null;
    date: string;
    description: string;
    payee?: string;
    accountId: string;
    accountName: string;
    amountCents: number;
    document: { type: 'invoice' | 'bill'; id: string } | null;
    bankMatched: boolean;
    attachments: number;
    opening?: boolean;
    link: string | null;
    sourceLink: string | null;
  }>;
  linesNotShown: number;
  unknownAccountIds: string[];
}

const NOTES: Record<Explanation['completeness'], LocalizedText> = {
  activity: {
    en: 'Movements in the period.',
    he: 'תנועות בתוך התקופה.',
    es: 'Movimientos en el período.',
  },
  balance: {
    en: 'Everything to the date, including the accounts’ own opening balances.',
    he: 'כל מה עד התאריך, כולל היתרות ההתחלתיות של החשבונות.',
    es: 'Todo hasta la fecha, incluidos los saldos iniciales de las cuentas.',
  },
  'labelled-balance': {
    en: 'Every labelled entry to the date, without the accounts’ own opening balances, which carry no label.',
    he: 'כל רישום עם תווית עד התאריך, בלי היתרות ההתחלתיות של החשבונות, שאין בהם תווית.',
    es: 'Todos los asientos con etiquetas hasta la fecha, sin los saldos iniciales de las cuentas, que no llevan etiquetas.',
  },
};

/**
 * The entries behind a figure: the same explanation as `/explain`, the files attached to each
 * document, and the links to the records involved.
 */
export async function runExplainFigure(db: Firestore, ctx: BooksToolsContext, input: ExplainFigureInput): Promise<ExplainFigureAnswer> {
  if (input.startDate && input.endDate && input.startDate > input.endDate) {
    throw new LabelFilterRefusal('INVALID_INPUT', 'startDate must be on or before endDate');
  }
  let labels: ResolvedLabelExpression | null;
  try {
    const expr = labelExpressionFromParams({ labels: input.labels, labelDimension: input.labelDimension, labelValue: input.labelValue });
    labels = await resolveRequestLabels(db, ctx.workspaceId, ctx.workspace, expr, FULL_LABEL_SUPPORT);
  } catch (error) {
    if (error instanceof LabelFilterRefusal) throw error;
    throw new LabelFilterRefusal('INVALID_INPUT', error instanceof Error ? error.message : 'Could not read the label filter');
  }
  const wanted = new Set(input.accountIds);
  const snap = await db.collection('chartAccounts').where('workspaceId', '==', ctx.workspaceId).get();
  const accounts: ChartAccount[] = snap.docs.map(doc => ({ id: doc.id, ...doc.data() }) as ChartAccount);
  const missing = input.accountIds.filter(id => !accounts.some(a => a.id === id));
  const transactions: Transaction[] = await loadTransactions(db, ctx.workspaceId, input.startDate, input.endDate);
  // A label expression is checked against the workspace's catalog above; a single pair is passed
  // as the filter itself, exactly as the /explain route passes it.
  const explanation = explainFigure(accounts, transactions, {
    homeCurrency: ctx.currency,
    accountIds: input.accountIds,
    ...(input.startDate ? { startDate: input.startDate } : {}),
    ...(input.endDate ? { endDate: input.endDate } : {}),
    ...(input.labelDimension && input.labelValue ? { label: { dimensionId: input.labelDimension, value: input.labelValue } } : {}),
  }, labels);
  const documentIds = [...new Set(explanation.lines
    .map(line => (line.document?.type === 'invoice' || line.document?.type === 'bill') ? line.document.id : undefined)
    .filter((id): id is string => Boolean(id)))];
  const counts = await attachmentCounts(db, ctx.workspaceId, documentIds);
  const app = appUrl();
  const accountNames = Object.fromEntries(accounts.filter(a => wanted.has(a.id)).map(a => [a.id, a.name]));
  const lines = explanation.lines.map(line => {
    const document = line.document && line.document.type !== 'transaction' ? { type: line.document.type as 'invoice' | 'bill', id: line.document.id } : null;
    return {
      key: line.key,
      transactionId: line.transactionId,
      date: line.date,
      description: line.description,
      ...(line.payee ? { payee: line.payee } : {}),
      accountId: line.accountId,
      accountName: line.accountName,
      amountCents: line.amountCents,
      document,
      bankMatched: line.bankMatched,
      attachments: document ? (counts.get(document.id) || 0) : 0,
      ...(line.opening ? { opening: true } : {}),
      link: line.transactionId ? recordLink(app, 'transaction', line.transactionId) : null,
      sourceLink: document ? recordLink(app, document.type, document.id) : null,
    };
  });
  return {
    tool: 'explain-figure',
    completeness: explanation.completeness,
    currency: ctx.currency,
    period: { startDate: input.startDate ?? null, endDate: input.endDate ?? null },
    completenessNote: textFor(NOTES[explanation.completeness], input.locale ?? 'en'),
    totalCents: explanation.totalCents,
    entries: explanation.entries,
    accountNames,
    ...(explanation.labelScope ? { labelScope: explanation.labelScope } : {}),
    lines: lines.slice(0, EXPLAIN_FIGURE_LINES_MAX),
    linesNotShown: Math.max(0, lines.length - EXPLAIN_FIGURE_LINES_MAX),
    unknownAccountIds: missing,
  };
}
