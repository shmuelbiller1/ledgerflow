/**
 * T-10 EC Sales List and T-11 Intrastat for one workspace (src/areas/tax/domain/tax/euTradeReports.ts). Read-only:
 * loads the posted documents, the parties, the items and the books' country and currency, and
 * never writes. The books' country is the books' tax profile place (Settings → Taxes).
 */
import type { DocumentData, Firestore } from '../db/firestore';
import type { TaxProfiles } from '../../areas/tax/domain/tax/profile';
import {
  buildEcSalesList, buildIntrastat, euReportPeriod,
  type EuPurchaseDocument, type EuReportItem, type EuReportParty, type EuSaleCredit, type EuSaleDocument,
} from '../../areas/tax/domain/tax/euTradeReports';

export class EuTradeReportError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function load<T>(db: Firestore, table: string, workspaceId: string): Promise<T[]> {
  const snap = await db.collection(table).where('workspaceId', '==', workspaceId).get();
  return snap.docs.map(d => ({ ...(d.data() as DocumentData), id: d.id }) as T);
}

async function books(db: Firestore, workspaceId: string) {
  const workspace = (await db.collection('workspaces').doc(workspaceId).get()).data() as { currency?: string; taxProfiles?: TaxProfiles } | undefined;
  if (!workspace) throw new EuTradeReportError(404, 'Workspace not found');
  // amounts are never shown without their currency, and none is assumed
  if (!workspace.currency) throw new EuTradeReportError(409, 'Set the books\' currency in Settings first');
  return { booksCurrency: workspace.currency, booksCountry: workspace.taxProfiles?.books?.place?.country };
}

export async function ecSalesListFor(db: Firestore, workspaceId: string, period: string) {
  const bounds = euReportPeriod(period);
  if (!bounds) throw new EuTradeReportError(400, 'Choose a quarter (2026-Q3) or a month (2026-07)');
  const [b, invoices, creditNotes, customers, items] = await Promise.all([
    books(db, workspaceId),
    load<EuSaleDocument>(db, 'invoices', workspaceId),
    load<EuSaleCredit>(db, 'creditNotes', workspaceId),
    load<EuReportParty>(db, 'customers', workspaceId),
    load<EuReportItem>(db, 'inventory', workspaceId),
  ]);
  return buildEcSalesList({ ...bounds, ...b, invoices, creditNotes, customers, items });
}

export async function intrastatFor(db: Firestore, workspaceId: string, month: string) {
  const bounds = /^\d{4}-\d{2}$/.test(month) ? euReportPeriod(month) : null;
  if (!bounds) throw new EuTradeReportError(400, 'Choose a month (2026-07)');
  const [b, invoices, bills, customers, vendors, items] = await Promise.all([
    books(db, workspaceId),
    load<EuSaleDocument>(db, 'invoices', workspaceId),
    load<EuPurchaseDocument>(db, 'bills', workspaceId),
    load<EuReportParty>(db, 'customers', workspaceId),
    load<EuReportParty>(db, 'vendors', workspaceId),
    load<EuReportItem>(db, 'inventory', workspaceId),
  ]);
  return buildIntrastat({ ...bounds, ...b, invoices, bills, customers, vendors, items });
}
