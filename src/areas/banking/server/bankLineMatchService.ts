/** Reads what `matchBankLines` compares: the waiting bank lines of one workspace against its open invoices and bills. Writes nothing. */
import type { Firestore, Transaction as DbTransaction } from '../../../server/db/firestore';
import { bookCurrencyFrom } from '../../../lib/bookCurrency';
import { calculateAmountDue } from '../../../lib/documentMath';
import { cashLegsOf } from '../domain/reconciliationSuggestions';
import { billAwaitsApproval } from '../../../server/services/billApprovalGuard';
import { resolveAccountRole } from '../../../lib/accountUtils';
import { isPostable, lineAmount } from '../../../lib/txFilters';
import { isReturnedByBank } from '../domain/bankClearance';
import { matchBankLines, SAME_MONEY_DAYS, type BankLineMatch, type MatchParty, type OpenDocument, type RecordedMovement, type WaitingBankLine } from '../domain/bankLineMatches';
import { matchLinesByRules, type RuledBankLine, type SettledBankLine } from '../domain/bankLineRules';
import { rateKey, type RateOf } from '../../../lib/dayRates';
import { dayRateOf } from '../../../server/services/dayRateService';
import { loadBankRuleInputs } from './bankRuleService';
import type { AutoRule, BankStatementLine, Bill, ChartAccount, Invoice, Transaction, TransactionLine } from '../../../types';

/** Rows of one kind that are read at most. Past it a match is never called clear. */
export const MATCH_ROWS = 5000;
/** Rates read for one look at the books. */
const RATES_AT_ONCE = 24;
const OPEN = `lower(coalesce(data->>'status','')) not in ('draft','void','cancelled','rejected','paid')`;
const code = (value: unknown) => String(value || '').trim().toUpperCase();
const shift = (date: string, days: number) => { const at = Date.parse(`${date}T00:00:00Z`); return Number.isFinite(at) ? new Date(at + days * 86_400_000).toISOString().slice(0, 10) : ''; };

type RowReader = Pick<Firestore, 'readRows'>;
interface BankRead { id: string; accountId?: string; syncLoopStart?: unknown; syncLease?: { until?: number } | null }
/** A long bank history arrives in steps: until the last one, a line that came early may still be corrected or withdrawn. */
export const bankStillReading = (bank: Omit<BankRead, 'id'>, now = Date.now()) => typeof bank.syncLoopStart === 'string' || Number(bank.syncLease?.until ?? 0) > now;

/** `ruled`: lines an approved rule covers (PLAN §20). Empty unless an owner approved a rule. */
export interface BankLineMatches { matches: BankLineMatch[]; ruled: RuledBankLine[]; waiting: number; incomplete: boolean }
/** Rates read before a save, by `rateKey`. A save reads none: it uses these, and one that is not here means it asks. */
export type ReadRates = Map<string, number>;

/**
 * `trying`: a rule as it would be once an owner approves it, to show what that would record.
 * `saving`: the same look inside a save, at the waiting lines of one amount. Everything it says rests on rows read in that
 * database transaction, so a bill, an entry or another bank line saved meanwhile either shows here or makes the save start again.
 */
export async function findBankLineMatches(db: Firestore, workspaceId: string, workspace: { currency?: unknown }, { trying, saving, rates = new Map() }: { trying?: AutoRule; saving?: { tx: DbTransaction; amountCents: number }; rates?: ReadRates } = {}): Promise<BankLineMatches> {
  // a save has one database connection, so its reads go one after another
  let turn: Promise<unknown> = Promise.resolve();
  const reader: RowReader = saving ? { readRows: (sql, params) => { const next = turn.then(() => saving.tx.readRows(sql, params)); turn = next; return next as never; } } : db;
  const home = bookCurrencyFrom(workspace as never) ?? '';
  let incomplete = false;
  const read = async <T>(table: string, where = '', extra: unknown[] = []): Promise<T[]> => {
    const rows = await reader.readRows<{ id: string; data?: Record<string, unknown> }>(
      `select id, data from ${db.tableSource(table)} where workspace_id = $1 ${where} order by id asc limit $2`, [workspaceId, MATCH_ROWS, ...extra]);
    if (rows.length >= MATCH_ROWS) incomplete = true;
    return rows.map(row => ({ ...row.data, id: String(row.id) }) as T);
  };
  const stored = await read<BankStatementLine>('bankLines', `and coalesce(data->>'status','pending') = 'pending'${saving ? ` and data->>'amountCents' = $3` : ''}`, saving ? [String(saving.amountCents)] : []);
  if (!stored.length || !home) return { matches: [], ruled: [], waiting: stored.length, incomplete };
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
    ...(line.source === 'plaid' && reading.has(line.accountId ?? '') ? { stillReading: true } : {}), ...(line.source ? { source: line.source } : {}), suggestion: line.suggestion ?? null,
  }));
  const documents: OpenDocument[] = [
    ...invoices.map(row => ({ id: row.id, kind: 'invoice' as const, number: row.number, partyId: row.customerId, partyName: row.customerName || nameOf.get(row.customerId),
      currency: code(row.currency) || home, ...rateOfDocument(row), dueCents: Math.trunc(calculateAmountDue(row)), date: (row as { issueDate?: string }).issueDate || row.date })),
    ...bills.map(row => ({ id: row.id, kind: 'bill' as const, number: row.number, partyId: row.vendorId, partyName: row.vendorName || nameOf.get(row.vendorId),
      currency: code(row.currency) || home, ...rateOfDocument(row), dueCents: Math.trunc(calculateAmountDue(row)), date: row.issueDate || row.date, waitsForApproval: billAwaitsApproval(row, workspace as never) })),
  ].filter(row => row.dueCents > 0);
  const wanted = new Set(documents.map(row => `${row.kind}|${row.currency}|${row.dueCents}`));
  const hopeful = lines.filter(line => line.date && wanted.has(`${line.amountCents > 0 ? 'invoice' : 'bill'}|${line.currency}|${Math.abs(line.amountCents)}`));
  const { rules, context } = trying || (await anyApproved(db, reader, workspaceId)) ? await loadBankRuleInputs(db, saving?.tx ?? null, workspaceId) : { rules: [], context: {} };
  const input = { workspaceId, home, rules: trying ? rules.map(rule => (rule.id === trying.id ? trying : rule)) : rules, context, documents };
  // once without the slower reads: only lines a rule covers need them
  const covered = rules.length ? matchLinesByRules({ ...input, lines, settled: [], movements: [] }).map(found => found.line) : [];
  const looked = [...hopeful, ...covered.filter(line => line.date && !hopeful.includes(line))];
  const movements = looked.length ? await recordedMovements(db, read, looked, accounts, home) : [];
  const settled = covered.length ? await settledLines(read, covered) : [];
  const parties: MatchParty[] = [
    ...customers.map(row => ({ id: row.id, kind: 'customer' as const, name: row.name })), ...vendors.map(row => ({ id: row.id, kind: 'vendor' as const, name: row.name })),
  ];
  const rateOf: RateOf = (currency, date) => rates.get(rateKey(currency, date));
  if (!saving) await readRates(rates, home, hopeful, documents);
  const matches = matchBankLines({ home, lines, documents, movements, parties, incomplete, rateOf });
  const ruled = covered.length ? matchLinesByRules({ ...input, lines, settled, movements, incomplete }) : [];
  return { matches, ruled, waiting: stored.length, incomplete };
}

const rateOfDocument = (row: { exchangeRate?: number }) => (typeof row.exchangeRate === 'number' && row.exchangeRate > 0 ? { exchangeRate: row.exchangeRate } : {});

/** The rates the lines in another currency need: on the day the money moved, and on the day of the document it may pay. */
async function readRates(rates: ReadRates, home: string, lines: WaitingBankLine[], documents: OpenDocument[]) {
  const wanted = new Map<string, [string, string]>();
  for (const line of lines) {
    if (line.currency === home) continue;
    const days = documents.filter(doc => doc.currency === line.currency && doc.dueCents === Math.abs(line.amountCents)).map(doc => String(doc.date || '').slice(0, 10));
    for (const date of [line.date, ...days]) if (date && !rates.has(rateKey(line.currency, date))) wanted.set(rateKey(line.currency, date), [line.currency, date]);
  }
  // many lines at once must not hold the page up: the rest have no rate and are asked about
  await Promise.all([...wanted].slice(0, RATES_AT_ONCE).map(async ([at, [currency, date]]) => {
    const rate = await dayRateOf(currency, home, date);
    if (rate) rates.set(at, rate);
  }));
}

const anyApproved = async (db: Firestore, reader: RowReader, workspaceId: string) => (await reader.readRows<{ id: string }>(
  `select id from ${db.tableSource('autoRules')} where workspace_id = $1 and jsonb_typeof(data->'recordAlone') = 'object' limit 1`, [workspaceId])).length > 0;

/** Lines that no longer wait, for the same amounts and near the same dates: the same money may have come in twice. */
async function settledLines(read: <T>(table: string, where?: string, extra?: unknown[]) => Promise<T[]>, lines: WaitingBankLine[]): Promise<SettledBankLine[]> {
  const dates = lines.map(line => line.date).sort((a, b) => a.localeCompare(b));
  const rows = await read<BankStatementLine>('bankLines', `and coalesce(data->>'status','pending') <> 'pending' and data->>'amountCents' = any($3::text[])
    and left(data->>'date', 10) between $4 and $5`, [[...new Set(lines.map(line => String(line.amountCents)))], shift(dates[0], -SAME_MONEY_DAYS), shift(dates[dates.length - 1], SAME_MONEY_DAYS)]);
  return rows.map(row => ({ id: row.id, date: String(row.date).slice(0, 10), amountCents: Number(row.amountCents), ...(row.accountId ? { accountId: row.accountId } : {}), ...(row.source ? { source: row.source } : {}) }));
}

const reverses = (entry: Transaction) => {
  const said = entry.metadata as { reversesTxId?: string; reversedTransactionId?: string } | undefined;
  return said?.reversesTxId || said?.reversedTransactionId;
};

/** Bank movements near the lines' dates that no bank line is matched to: the money may be in the books already. */
async function recordedMovements(db: Firestore, read: <T>(table: string, where?: string, extra?: unknown[]) => Promise<T[]>, lines: WaitingBankLine[], accounts: ChartAccount[], home: string): Promise<RecordedMovement[]> {
  const dates = lines.map(line => line.date).sort((a, b) => a.localeCompare(b));
  const cash = new Set(accounts.filter(account => resolveAccountRole(account) === 'cash').map(account => account.id));
  const foreign = [...new Set(lines.filter(line => line.currency !== home).map(line => line.accountId ?? ''))];
  const amounts = [...new Set(lines.flatMap(line => [line.amountCents, -line.amountCents]))].map(String);
  const entries = await read<Transaction>('transactions',
    `and data->>'date' >= $3 and left(data->>'date', 10) <= $4 and coalesce(data->>'status','') not in ('void','draft','failed')
      and (data->>'totalAmountCents' = any($5::text[]) or data->'metadata'->>'type' in ('payment-posting', 'credit-refund') or coalesce(data->>'exchangeRate','1') <> '1' or exists (
        select 1 from jsonb_array_elements(case when jsonb_typeof(data->'lines') = 'array' then data->'lines' else '[]'::jsonb end) as l
         where l->>'amountCents' = any($5::text[]) or l->>'baseAmountCents' = any($5::text[]) or l->>'accountId' = any($6::text[])))`,
    [shift(dates[0], -SAME_MONEY_DAYS), shift(dates[dates.length - 1], SAME_MONEY_DAYS), amounts, foreign]);
  // matched at one bank, a transfer still waits for the other bank's line
  const matched = new Set((entries.length ? await read<BankStatementLine>('bankLines', `and data->>'status' = 'matched' and data->>'matchedTransactionId' = any($3::text[])`, [entries.map(entry => entry.id)]) : [])
    .map(line => `${line.matchedTransactionId}|${line.accountId || Math.sign(line.amountCents)}`));
  // an entry taken back on its own day moved no money: neither it nor its reversal counts. Any other day, both did
  const day = new Map(entries.map(entry => [entry.id, String(entry.date).slice(0, 10)]));
  const takenBack = new Set(entries.flatMap(entry => {
    const of = reverses(entry);
    return of && !isReturnedByBank(entry) && day.get(of) === day.get(entry.id) ? [of, entry.id] : [];
  }));
  return entries.filter(entry => isPostable(entry) && !takenBack.has(entry.id)).flatMap(entry => {
    const legs = cashLegsOf(entry, cash, line => lineAmount(line as TransactionLine, entry, home));
    return [...legs.byAccount].filter(([accountId, cents]) => !matched.has(`${entry.id}|${accountId}`) && !matched.has(`${entry.id}|${Math.sign(cents)}`)).map(([accountId, amountCents]) => ({ entryId: entry.id, date: String(entry.date).slice(0, 10), accountId, amountCents }));
  });
}
