/**
 * Historic exposure scan (audit #1002 follow-up): reads one workspace's journal entries, payments, invoices,
 * bills and bank lines and lists the records that may carry a defect fixed since (src/lib/historicExposure.ts).
 * Read-only: it writes nothing, not even an audit line; the CLI (scripts/historic-exposure-scan.ts) prints it.
 */
import { booksCurrency } from '../../lib/bookCurrency';
import type { Firestore } from '../db/firestore';
import { scanHistoricExposure, type ExposureFinding, type ExposureRecord } from '../../lib/historicExposure';

export interface HistoricExposureResult {
  workspaceId: string;
  baseCurrency: string;
  scanned: Record<string, number>;
  findings: ExposureFinding[];
}

const COLLECTIONS = ['transactions', 'payments', 'invoices', 'bills', 'bankLines'] as const;

export async function scanWorkspaceHistoricExposure(db: Firestore, input: { workspaceId: string; before?: string; windowSeconds?: number }): Promise<HistoricExposureResult> {
  const workspace = (await db.collection('workspaces').doc(input.workspaceId).get()).data();
  if (!workspace) throw new Error(`Workspace ${input.workspaceId} was not found.`);
  const baseCurrency = booksCurrency(workspace);
  const load = async (collection: string) =>
    (await db.collection(collection).where('workspaceId', '==', input.workspaceId).get()).docs.map(d => ({ ...d.data(), id: d.id }) as ExposureRecord);
  const [transactions, payments, invoices, bills, bankLines] = await Promise.all(COLLECTIONS.map(load));
  const findings = scanHistoricExposure({ baseCurrency, transactions, payments, invoices, bills, bankLines, before: input.before, windowSeconds: input.windowSeconds });
  return {
    workspaceId: input.workspaceId,
    baseCurrency,
    scanned: { transactions: transactions.length, payments: payments.length, invoices: invoices.length, bills: bills.length, bankLines: bankLines.length },
    findings,
  };
}
