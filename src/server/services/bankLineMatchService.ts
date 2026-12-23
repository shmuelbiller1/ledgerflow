/** Reads what `matchBankLines` compares: the waiting bank lines of one workspace against its open invoices and bills. Writes nothing. */
import type { Firestore } from '../db/firestore';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { calculateAmountDue } from '../../lib/documentMath';
import { cashLegsOf } from '../../lib/reconciliationSuggestions';
import { billAwaitsApproval } from './billApprovalGuard';
import { resolveAccountRole } from '../../lib/accountUtils';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { matchBankLines, SAME_MONEY_DAYS, type BankLineMatch, type MatchParty, type OpenDocument, type RecordedMovement, type WaitingBankLine } from '../../lib/bankLineMatches';
import type { BankStatementLine, Bill, ChartAccount, Invoice, Transaction, TransactionLine } from '../../types';

/** Rows of one kind that are read at most. Past it a match is never called clear. */
export const MATCH_ROWS = 5000;
const OPEN = `lower(coalesce(data->>'status','')) not in ('draft','void','cancelled','rejected','paid')`;
const code = (value: unknown) => String(value || '').trim().toUpperCase();
const shift = (date: string, days: number) => { const at = Date.parse(`${date}T00:00:00Z`); return Number.isFinite(at) ? new Date(at + days * 86_400_000).toISOString().slice(0, 10) : ''; };

interface BankRead { id: string; accountId?: string; syncLoopStart?: unknown; syncLease?: { until?: number } | null }
/** A long bank history arrives in steps: until the last one, a line that came early may still be corrected or withdrawn. */
export const bankStillReading = (bank: Omit<BankRead, 'id'>, now = Date.now()) => typeof bank.syncLoopStart === 'string' || Number(bank.syncLease?.until ?? 0) > now;

export interface BankLineMatches { matches: BankLineMatch[]; waiting: number; incomplete: boolean }

export async function findBankLineMatches(db: Firestore, workspaceId: string, workspace: { currency?: unknown }): Promise<BankLineMatches> {
  const home = bookCurrencyFrom(workspace as never) ?? '';
  let incomplete = false;
  const read = async <T>(table: string, where = '', extra: unknown[] = []): Promise<T[]> => {
    const rows = await db.readRows<{ id: string; data?: Record<string, unknown> }>(
      `select id, data from ${db.tableSource(table)} where workspace_id = $1 ${where} order by id asc limit $2`, [workspaceId, MATCH_ROWS, ...extra]);
    if (rows.length >= MATCH_ROWS) incomplete = true;
    return rows.map(row => ({ ...row.data, id: String(row.id) }) as T);
  };
  const stored = await read<BankStatementLine>('bankLines', `and coalesce(data->>'status','pending') = 'pending'`);
  if (!stored.length || !home) return { matches: [], waiting: stored.length, incomplete };
  const [accounts, invoices, bills, customers, vendors, banks] = await Promise.all([
    read<ChartAccount & { currency?: string }>('chartAccounts'), read<Invoice>('invoices', `and ${OPEN}`), read<Bill>('bills', `and ${OPEN}`),
    read<{ id: string; name?: string }>('customers'), read<{ id: string; name?: string }>('vendors'), read<BankRead>('banks'),
  ]);
  const reading = new Set(banks.filter(bank => bankStillReading(bank)).map(bank => bank.accountId ?? ''));
  const accountCurrency = new Map(accounts.map(account => [account.id, code(account.currency)]));
  const nameOf = new Map([...customers, ...vendors].map(party => [party.id, party.name]));
  // a line and a document without a currency of their own are the books' money, as paying from a line reads them
  const lines: WaitingBankLine[] = stored.map(line => ({
    id: line.id, date: String(line.date || '').slice(0, 10), description: String(line.description || ''), amountCents: Math.trunc(Number(line.amountCents) || 0),
    currency: code(line.currency) || accountCurrency.get(line.accountId ?? '') || home,
    ...(line.accountId ? { accountId: line.accountId } : {}), ...(line.bankChange ? { bankChange: line.bankChange } : {}), ...(line.recordedAlone ? { undone: true } : {}),
    ...(line.source === 'plaid' && reading.has(line.accountId ?? '') ? { stillReading: true } : {}), suggestion: line.suggestion ?? null,
  }));
  const documents: OpenDocument[] = [
    ...invoices.map(row => ({ id: row.id, kind: 'invoice' as const, number: row.number, partyId: row.customerId, partyName: row.customerName || nameOf.get(row.customerId),
      currency: code(row.currency) || home, dueCents: Math.trunc(calculateAmountDue(row)), date: (row as { issueDate?: string }).issueDate || row.date })),
    ...bills.map(row => ({ id: row.id, kind: 'bill' as const, number: row.number, partyId: row.vendorId, partyName: row.vendorName || nameOf.get(row.vendorId),
      currency: code(row.currency) || home, dueCents: Math.trunc(calculateAmountDue(row)), date: row.issueDate || row.date, waitsForApproval: billAwaitsApproval(row, workspace as never) })),
  ].filter(row => row.dueCents > 0);
  const wanted = new Set(documents.map(row => `${row.kind}|${row.currency}|${row.dueCents}`));
  const hopeful = lines.filter(line => line.date && wanted.has(`${line.amountCents > 0 ? 'invoice' : 'bill'}|${line.currency}|${Math.abs(line.amountCents)}`));
  const movements = hopeful.length ? await recordedMovements(db, read, hopeful, accounts, home) : [];
  const parties: MatchParty[] = [
    ...customers.map(row => ({ id: row.id, kind: 'customer' as const, name: row.name })), ...vendors.map(row => ({ id: row.id, kind: 'vendor' as const, name: row.name })),
  ];
  return { matches: matchBankLines({ home, lines, documents, movements, parties, incomplete }), waiting: stored.length, incomplete };
}

const reverses = (entry: Transaction) => {
  const said = entry.metadata as { reversesTxId?: string; reversedTransactionId?: string } | undefined;
  return said?.reversesTxId || said?.reversedTransactionId;
};

/** Bank movements near the lines' dates that no bank line is matched to: the money may be in the books already. */
async function recordedMovements(db: Firestore, read: <T>(table: string, where?: string, extra?: unknown[]) => Promise<T[]>, lines: WaitingBankLine[], accounts: ChartAccount[], home: string): Promise<RecordedMovement[]> {
  const dates = lines.map(line => line.date).sort((a, b) => a.localeCompare(b));
  const cash = new Set(accounts.filter(account => resolveAccountRole(account) === 'cash').map(account => account.id));
  const amounts = [...new Set(lines.flatMap(line => [line.amountCents, -line.amountCents]))].map(String);
  const entries = await read<Transaction>('transactions',
    `and data->>'date' >= $3 and left(data->>'date', 10) <= $4 and coalesce(data->>'status','') not in ('void','draft','failed')
      and (data->>'totalAmountCents' = any($5::text[]) or coalesce(data->>'exchangeRate','1') <> '1' or exists (
        select 1 from jsonb_array_elements(case when jsonb_typeof(data->'lines') = 'array' then data->'lines' else '[]'::jsonb end) as l
         where l->>'amountCents' = any($5::text[]) or l->>'baseAmountCents' = any($5::text[])))
      and not exists (select 1 from ${db.tableSource('bankLines')} m where m.workspace_id = $1 and m.data->>'matchedTransactionId' = "transactions".id and m.data->>'status' = 'matched')`,
    [shift(dates[0], -SAME_MONEY_DAYS), shift(dates[dates.length - 1], SAME_MONEY_DAYS), amounts]);
  // an entry taken back on its own day moved no money: neither it nor its reversal counts. Any other day, both did
  const day = new Map(entries.map(entry => [entry.id, String(entry.date).slice(0, 10)]));
  const takenBack = new Set(entries.flatMap(entry => {
    const of = reverses(entry);
    return of && day.get(of) === day.get(entry.id) ? [of, entry.id] : [];
  }));
  return entries.filter(entry => isPostable(entry) && !takenBack.has(entry.id)).flatMap(entry => {
    const legs = cashLegsOf(entry, cash, line => lineAmount(line as TransactionLine, entry, home));
    return [...legs.byAccount].map(([accountId, amountCents]) => ({ entryId: entry.id, date: String(entry.date).slice(0, 10), accountId, amountCents }));
  });
}
