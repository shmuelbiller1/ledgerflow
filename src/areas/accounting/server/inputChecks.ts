import type { Firestore } from '../../../server/db/firestore';
import type { ChartAccount } from '../../../types';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { bookCurrencyFrom } from '../../../lib/bookCurrency';
import { entryInputProblem, missingPartyProblem } from '../domain/entryInputGuards';
import {
  currencyMismatchProblem,
  dateInSaneRangeProblem,
  entryPartyRefs,
  ledgerPartyRequiredProblem,
  singleCurrencyBooksProblem,
  unnecessaryZeroLineProblem,
} from '../domain/inputChecks';

export interface InputCheckFailure {
  message: string;
  status: number;
  code: string;
  details?: unknown;
}

export function inputCheckFailure(message: string, status = 400, details?: unknown): InputCheckFailure {
  return { message, status, code: status === 403 ? 'WRONG_WORKSPACE' : 'INVALID_INPUT', ...(details !== undefined ? { details } : {}) };
}

type ValidationAccount = {
  id?: string;
  workspaceId?: string;
  name?: string;
  type?: string;
  category?: string;
  subtype?: string;
  role?: string;
  currency?: string;
};

function asChartAccount(id: string, account: ValidationAccount): ChartAccount {
  return { ...(account as object), id } as ChartAccount;
}

async function chartOf(db: Firestore, workspaceId: string, accountsMap?: Map<string, ValidationAccount | undefined>): Promise<Map<string, ChartAccount>> {
  if (accountsMap) {
    const out = new Map<string, ChartAccount>();
    for (const [id, account] of accountsMap) {
      if (account) out.set(id, asChartAccount(id, account));
    }
    return out;
  }
  const docs = (await db.collection('chartAccounts').where('workspaceId', '==', workspaceId).get()).docs;
  return new Map(docs.map(doc => [doc.id, { id: doc.id, ...doc.data() } as ChartAccount]));
}

async function partyProblem(
  db: Firestore,
  workspaceId: string,
  kind: 'customer' | 'supplier',
  id: unknown,
): Promise<InputCheckFailure | null> {
  if (typeof id !== 'string' || !id.trim() || id === 'null' || id === 'undefined') return null;
  const collection = kind === 'customer' ? 'customers' : 'vendors';
  const stored = (await db.collection(collection).doc(id).get()).data() as { workspaceId?: unknown } | undefined;
  if (stored && stored.workspaceId === workspaceId) return null;
  const base = missingPartyProblem(kind, id, false) || `That ${kind} does not exist in these books (${id}); choose one from the ${kind} list`;
  if (stored) return inputCheckFailure(`${base}; it belongs to another workspace`, 403);
  return inputCheckFailure(base, 400);
}

async function itemProblem(db: Firestore, workspaceId: string, id: unknown): Promise<InputCheckFailure | null> {
  if (typeof id !== 'string' || !id.trim()) return null;
  const stored = (await db.collection('inventory').doc(id).get()).data() as { workspaceId?: unknown } | undefined;
  if (stored && stored.workspaceId === workspaceId) return null;
  if (stored) {
    return inputCheckFailure(`That item belongs to another workspace (${id}); choose one from this workspace's items list`, 403);
  }
  return inputCheckFailure(`That item does not exist in this workspace (${id}); choose one from the items list`, 400);
}

async function taxCodeProblem(db: Firestore, workspaceId: string, id: unknown): Promise<InputCheckFailure | null> {
  if (typeof id !== 'string' || !id.trim()) return null;
  const stored = (await db.collection('taxRates').doc(id).get()).data() as { workspaceId?: unknown } | undefined;
  if (stored && stored.workspaceId === workspaceId) return null;
  if (stored) {
    return inputCheckFailure(`That tax code belongs to another workspace (${id}); choose one from this workspace's tax list`, 403);
  }
  return inputCheckFailure(`That tax code does not exist in this workspace (${id}); choose one from the tax list`, 400);
}

/** F-22 checks over a journal entry about to be written. One shared helper for every ledger door. */
export async function ledgerInputRefusal(
  db: Firestore,
  workspaceId: string,
  workspace: Record<string, unknown> | undefined,
  entry: Record<string, unknown>,
  accountsMap?: Map<string, ValidationAccount | undefined>,
): Promise<InputCheckFailure | null> {
  const chart = await chartOf(db, workspaceId, accountsMap);
  const roleOf = (accountId: string) => resolveAccountRole(chart.get(accountId));

  // TB-14 rules first, with their exact existing words.
  const baseline = entryInputProblem(entry as never, roleOf);
  if (baseline) return inputCheckFailure(baseline, 400);

  for (const field of ['date', 'dueDate', 'paymentDate'] as const) {
    const problem = dateInSaneRangeProblem(field, entry[field]);
    if (problem) return inputCheckFailure(problem, 400);
  }

  const booksCurrency = bookCurrencyFrom(workspace) || String(entry.currency || 'USD').trim().toUpperCase();
  const entryCurrency = String(entry.currency || booksCurrency).trim().toUpperCase();
  const mismatch = singleCurrencyBooksProblem(workspace, entryCurrency, entry.exchangeRate, { field: 'Currency' });
  if (mismatch) return inputCheckFailure(mismatch, 400);

  const lines = Array.isArray(entry.lines) ? entry.lines as Array<Record<string, unknown>> : [];
  const rate = Number(entry.exchangeRate);
  const hasRate = Number.isFinite(rate) && rate > 0 && rate !== 1;
  const forcedSingle = workspace?.multiCurrency === false || workspace?.multipleCurrencies === false;
  for (const [index, line] of lines.entries()) {
    const accountId = String(line.accountId || '');
    const account = chart.get(accountId);
    if (!account || account.workspaceId !== workspaceId) {
      return inputCheckFailure(`Account ${accountId} on line ${index + 1} does not exist or does not belong to this workspace; choose an account from the chart`, 400);
    }
    const accountCurrency = typeof account.currency === 'string' ? account.currency.trim().toUpperCase() : '';
    if ((!hasRate || forcedSingle) && accountCurrency && accountCurrency !== entryCurrency) {
      const problem = currencyMismatchProblem('Line', entryCurrency, accountCurrency, 'account', String(account.name || accountId));
      if (problem) return inputCheckFailure(problem, 400, { line: index + 1, accountId });
    }
  }

  const zero = unnecessaryZeroLineProblem(lines);
  if (zero) return inputCheckFailure(zero, 400);
  const party = entryPartyRefs(entry as never);
  const partyMissing = ledgerPartyRequiredProblem(lines, roleOf, party);
  if (partyMissing) return inputCheckFailure(partyMissing, 400);

  const customerProblem = await partyProblem(db, workspaceId, 'customer', party.customerId);
  if (customerProblem) return customerProblem;
  const vendorProblem = await partyProblem(db, workspaceId, 'supplier', party.vendorId);
  if (vendorProblem) return vendorProblem;

  const entryMeta = entry.metadata && typeof entry.metadata === 'object' && !Array.isArray(entry.metadata)
    ? entry.metadata as Record<string, unknown> : {};
  for (const [index, line] of lines.entries()) {
    const lineMeta = line.metadata && typeof line.metadata === 'object' && !Array.isArray(line.metadata)
      ? line.metadata as Record<string, unknown> : {};
    const item = await itemProblem(db, workspaceId, lineMeta.itemId ?? line.itemId);
    if (item) return { ...item, details: { line: index + 1, ...(item.details ? { more: item.details } : {}) } };
    const tax = await taxCodeProblem(db, workspaceId, line.taxCodeId ?? lineMeta.taxCodeId ?? entryMeta.taxCodeId);
    if (tax) return { ...tax, details: { line: index + 1 } };
  }
  return null;
}
