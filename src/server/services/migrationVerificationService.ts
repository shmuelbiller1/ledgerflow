import type { DocumentData, Firestore } from '../db/firestore';
import type { ChartAccount } from '../../types';
import { resolveAccountRole } from '../../lib/accountUtils';
import { DEFAULT_ACCOUNT_SLOTS, accountInUse } from '../../lib/accountDefaults';
import type { LedgerRow } from '../../lib/importAcceptance';

/**
 * A-154 / AU-4 server-side migration control snapshot.
 * Computes the 5 authoritative LedgerFlow migration totals (Trial Balance debits,
 * A/R, A/P, Cash, and Tax Payable) from the server chart + trial balance AND
 * independently totals open A/R and open A/P documents (invoices, credit notes,
 * bills, vendor credits) as of `asOfDate` so the migration proof screen can verify
 * both account-by-account ledger balances and subledger-to-GL agreement before
 * displaying "You are ready".
 */

export interface MigrationGlControls {
  trialBalanceCents: number;
  arCents: number;
  apCents: number;
  cashCents: number;
  taxPayableCents: number;
  taxAccountName: string | null;
}

export interface MigrationSubledgerControls {
  openArCount: number;
  openArCents: number;
  openApCount: number;
  openApCents: number;
}

export interface ServerMigrationControls {
  currency: string;
  asOfDate: string | null;
  chartAccounts: Array<Pick<ChartAccount, 'id' | 'code' | 'name' | 'type' | 'category'>>;
  defaultAccountMappings?: Record<string, string | undefined>;
  glControls: MigrationGlControls;
  subledgerControls: MigrationSubledgerControls;
}

function docDateOf(row: DocumentData): string {
  const raw = String(row.issueDate || row.date || '').trim();
  return raw ? raw.slice(0, 10) : '';
}

function isOnOrBefore(row: DocumentData, asOfDate?: string): boolean {
  if (!asOfDate) return true;
  const d = docDateOf(row);
  return !d || d <= asOfDate;
}

function toBaseMinorUnits(amountMinor: number, row: DocumentData, baseCurrency: string): number {
  const docCurrency = typeof row.currency === 'string' && row.currency.trim()
    ? row.currency.trim().toUpperCase()
    : baseCurrency.toUpperCase();
  if (docCurrency === baseCurrency.toUpperCase()) return amountMinor;
  if (typeof row.exchangeRate === 'number' && Number.isFinite(row.exchangeRate) && row.exchangeRate > 0) {
    return Math.round(amountMinor * row.exchangeRate);
  }
  return amountMinor;
}

export function computeGlMigrationControls(
  accounts: ChartAccount[],
  ledgerRows: LedgerRow[],
  defaultAccountMappings?: Record<string, string | undefined>,
): MigrationGlControls {
  const ledgerOf = new Map(ledgerRows.map(r => [r.id, (Number(r.debit) || 0) - (Number(r.credit) || 0)]));
  const taxSlot = DEFAULT_ACCOUNT_SLOTS.find(s => s.key === 'tax payable');
  const tax = taxSlot ? accountInUse(taxSlot, accounts, defaultAccountMappings).account : undefined;
  const sum = (pick: (a: ChartAccount) => boolean) =>
    accounts.filter(pick).reduce((s, a) => s + (ledgerOf.get(a.id) || 0), 0);

  const trialBalanceCents = ledgerRows.reduce((s, r) => s + Math.max(0, (Number(r.debit) || 0) - (Number(r.credit) || 0)), 0);
  const arCents = sum(a => resolveAccountRole(a) === 'ar');
  const apCents = -1 * sum(a => resolveAccountRole(a) === 'ap' && a.id !== tax?.id);
  const cashCents = sum(a => resolveAccountRole(a) === 'cash');
  const taxPayableCents = -1 * sum(a => Boolean(tax && a.id === tax.id));

  return {
    trialBalanceCents,
    arCents,
    apCents,
    cashCents,
    taxPayableCents,
    taxAccountName: tax ? tax.name : null,
  };
}

export async function computeSubledgerMigrationControls(
  db: Firestore,
  workspaceId: string,
  baseCurrency: string,
  asOfDate?: string,
): Promise<MigrationSubledgerControls> {
  const [invSnap, cnSnap, billSnap, vcSnap] = await Promise.all([
    db.collection('invoices').where('workspaceId', '==', workspaceId).get(),
    db.collection('creditNotes').where('workspaceId', '==', workspaceId).get(),
    db.collection('bills').where('workspaceId', '==', workspaceId).get(),
    db.collection('vendorCredits').where('workspaceId', '==', workspaceId).get(),
  ]);

  let openArCount = 0;
  let openArCents = 0;
  for (const doc of invSnap.docs) {
    const row = doc.data();
    const status = String(row.status || '').toLowerCase();
    if (status === 'draft' || status === 'void' || status === 'cancelled' || status === 'paid') continue;
    if (!isOnOrBefore(row, asOfDate)) continue;
    const due = Math.max(0, (Number(row.amountCents) || 0) - (Number(row.amountPaidCents) || 0) - (Number(row.depositCents) || 0));
    if (due <= 0) continue;
    openArCount += 1;
    openArCents += toBaseMinorUnits(due, row, baseCurrency);
  }
  for (const doc of cnSnap.docs) {
    const row = doc.data();
    const status = String(row.status || '').toLowerCase();
    if (status === 'draft' || status === 'void' || status === 'applied') continue;
    if (!isOnOrBefore(row, asOfDate)) continue;
    const rem = Math.max(0, typeof row.remainingCents === 'number' ? row.remainingCents : (Number(row.amountCents) || 0));
    if (rem <= 0) continue;
    openArCount += 1;
    openArCents -= toBaseMinorUnits(rem, row, baseCurrency);
  }

  let openApCount = 0;
  let openApCents = 0;
  for (const doc of billSnap.docs) {
    const row = doc.data();
    const status = String(row.status || '').toLowerCase();
    if (status === 'draft' || status === 'void' || status === 'cancelled' || status === 'paid') continue;
    if (!isOnOrBefore(row, asOfDate)) continue;
    const due = Math.max(0, (Number(row.amountCents) || 0) - (Number(row.amountPaidCents) || 0) - (Number(row.depositCents) || 0));
    if (due <= 0) continue;
    openApCount += 1;
    openApCents += toBaseMinorUnits(due, row, baseCurrency);
  }
  for (const doc of vcSnap.docs) {
    const row = doc.data();
    const status = String(row.status || '').toLowerCase();
    if (status === 'draft' || status === 'void' || status === 'applied') continue;
    if (!isOnOrBefore(row, asOfDate)) continue;
    const rem = Math.max(0, typeof row.remainingCents === 'number' ? row.remainingCents : (Number(row.amountCents) || 0));
    if (rem <= 0) continue;
    openApCount += 1;
    openApCents -= toBaseMinorUnits(rem, row, baseCurrency);
  }

  return { openArCount, openArCents, openApCount, openApCents };
}

export async function buildServerMigrationControls(
  db: Firestore,
  workspaceId: string,
  accounts: ChartAccount[],
  ledgerRows: LedgerRow[],
  baseCurrency: string,
  asOfDate?: string,
  defaultAccountMappings?: Record<string, string | undefined>,
): Promise<ServerMigrationControls> {
  const glControls = computeGlMigrationControls(accounts, ledgerRows, defaultAccountMappings);
  const subledgerControls = await computeSubledgerMigrationControls(db, workspaceId, baseCurrency, asOfDate);
  return {
    currency: baseCurrency,
    asOfDate: asOfDate || null,
    chartAccounts: accounts.map(a => ({
      id: a.id,
      code: a.code || '',
      name: a.name,
      type: a.type,
      category: a.category,
    })),
    ...(defaultAccountMappings ? { defaultAccountMappings } : {}),
    glControls,
    subledgerControls,
  };
}
