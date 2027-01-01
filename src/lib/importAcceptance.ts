/**
 * AU-4: accepting an import by reconciliation, not by a record count. The source system's own trial balance
 * (QuickBooks Reports → Trial Balance → Export to CSV, or any "Account, Debit, Credit" file) is set against
 * LedgerFlow's trial balance on the same date, account by account, and the totals that matter after a move —
 * the trial balance itself, A/R, A/P, cash and tax payable — are compared. Every difference is named: an account
 * whose balance differs, a source line with no account here, an account here with a balance the source does not
 * have. Nothing is matched by guess: a source line is an account here when its code or its name is the same.
 */
import { parseCsv } from './csv';
import { resolveAccountRole } from './accountUtils';
import { taxPayableInUse } from '../areas/accounting/domain/accountClassification';
import type { ChartAccount } from '../types';
import { splitLeadingCode } from './textShape';
import { currencyDigits } from './currencyMinorUnits';
import { formatDecimal } from './moneyFormat';

import { BRAND_NAME } from '../config/brand';
import { importWords } from '../locales/areas/import-words';
/** One line of the source trial balance: its balance as a debit (a credit balance is negative). */
export interface SourceLine { row: number; account: string; code?: string; debitCents: number }

export interface SourceTrialBalance { currency?: string; lines: SourceLine[]; totalDebitCents: number; totalCreditCents: number; problems: string[] }

/** A trial balance row as LedgerFlow's report gives it (GET /reports/trial-balance). */
export interface LedgerRow { id: string; debit: number; credit: number }

export type CheckKey = 'trial-balance' | 'ar' | 'ap' | 'cash' | 'tax';

export interface AcceptanceLine {
  accountId?: string;
  label: string;
  /** the balance as a debit (credit balances negative); null when that side has no such line */
  sourceCents: number | null;
  ledgerCents: number | null;
  differenceCents: number;
  why?: string;
}

export interface Acceptance {
  checks: Array<{ key: CheckKey; label: string; sourceCents: number; ledgerCents: number; differenceCents: number }>;
  /** every account or source line with a difference (accounts that agree are counted, not listed) */
  differences: AcceptanceLine[];
  agreeing: number;
  /** true when every check and every line agrees */
  accepted: boolean;
  problems: string[];
}

/** Source major-unit text → exact minor units of the supplied books currency (two decimals for legacy callers). Fractions of a minor unit and unsafe amounts are refused, never rounded. */
export function amountCents(text: string, currency?: string): number | null {
  const raw = text.trim().replace(/[\s$€£₪¥]/g, '').replace(/,/g, '');
  if (raw === '' || raw === '-') return 0;
  const negative = /^\(.*\)$/.test(raw) || raw.startsWith('-');
  const digits = raw.replace(/^\(|\)$/g, '').replace(/^-/, '');
  const precision = currencyDigits(currency);
  const pattern = precision === 0 ? /^\d+$/ : new RegExp(`^\\d+(\\.\\d{1,${precision}})?$`);
  if (!pattern.test(digits)) return null;
  const [whole, part = ''] = digits.split('.');
  const significant = (whole + part.padEnd(precision, '0')).replace(/^0+/, '') || '0';
  if (significant.length > 16) return null;
  const cents = Number(BigInt(significant));
  if (!Number.isSafeInteger(cents)) return null;
  return negative ? -cents : cents;
}

const norm = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

/** QuickBooks leaves the header over the account names empty, and its desktop export also leaves columns before them empty. */
function nameColumn(header: string[], below: string[][], firstAmount: number): number {
  const named = header.findIndex(h => h === 'account' || h === 'account name' || h === 'name');
  if (named >= 0) return named;
  const filled = (col: number) => below.filter(r => (r[col] || '').trim()).length;
  let best = 0;
  for (let col = 1; col < firstAmount; col++) if (filled(col) > filled(best)) best = col;
  return best;
}

/** The source file read: the header row with Debit and Credit, then one line per account; the total row is checked, not counted. */
export function readSourceTrialBalance(file: string | string[][], currency?: string): SourceTrialBalance {
  const money = (amount: number) => formatDecimal(amount, currency);
  const rows = typeof file === 'string' ? parseCsv(file) : file;
  const problems: string[] = [];
  const headerAt = rows.findIndex(r =>
    r.some(c => /^(?:ytd\s+)?debit$/i.test(c.trim())) &&
    r.some(c => /^(?:ytd\s+)?credit$/i.test(c.trim())),
  );
  if (headerAt < 0) return { lines: [], totalDebitCents: 0, totalCreditCents: 0, problems: [importWords.t('importAcceptance.noHeaderRowDebitCredit')] };
  const header = rows[headerAt].map(c => c.trim().replace(/\s+/g, ' ').toLowerCase());
  const debitCol = header.findIndex(h => h === 'debit' || h === 'ytd debit');
  const creditCol = header.findIndex(h => h === 'credit' || h === 'ytd credit');
  const codeCol = header.findIndex(h => ['code', 'account code', 'account #', 'account no', 'account number', 'num'].includes(h));
  const accountCol = nameColumn(header, rows.slice(headerAt + 1), Math.min(debitCol, creditCol));
  const lines: SourceLine[] = [];
  let fileTotal: { debit: number; credit: number } | null = null;
  rows.slice(headerAt + 1).forEach((r, i) => {
    const row = headerAt + i + 2;
    const name = (r[accountCol] || '').trim();
    // a line without any amount is a heading or the export's own footer ("Accrual Basis Monday, January 5 …")
    if (!(r[debitCol] || '').trim() && !(r[creditCol] || '').trim()) return;
    const debit = amountCents(r[debitCol] || '', currency);
    const credit = amountCents(r[creditCol] || '', currency);
    if (debit === null || credit === null) { problems.push(importWords.t('importAcceptance.rowNotAmount', { row, r: r[debitCol] || '', r2: r[creditCol] || '' })); return; }
    if (/^total\b/i.test(name)) { fileTotal = { debit, credit }; return; }
    if (!name) { problems.push(importWords.t('importAcceptance.rowAmountNoAccount', { row })); return; }
    // QuickBooks writes "1200 Accounts Receivable (A/R)": a leading number is the account's code
    const lead = splitLeadingCode(name);
    const code = codeCol >= 0 ? (r[codeCol] || '').trim() || undefined : lead?.code;
    lines.push({ row, account: codeCol < 0 && lead ? lead.rest : name, ...(code ? { code } : {}), debitCents: debit - credit });
  });
  const totalDebitCents = lines.reduce((s, l) => s + Math.max(0, l.debitCents), 0);
  const totalCreditCents = lines.reduce((s, l) => s + Math.max(0, -l.debitCents), 0);
  const total = fileTotal as { debit: number; credit: number } | null;
  if (total && (total.debit !== totalDebitCents || total.credit !== totalCreditCents)) {
    problems.push(importWords.t('importAcceptance.filesOwnTotalRowNot', { amount: money(total.debit), amount2: money(total.credit), amount3: money(totalDebitCents), amount4: money(totalCreditCents) }));
  }
  return { ...(currency ? { currency } : {}), lines, totalDebitCents, totalCreditCents, problems };
}

/** The account a person picked for a source line that has none of its own here, by `sourceLineKey`. */
export type AccountChoices = Readonly<Record<string, string>>;
export const sourceLineKey = (line: SourceLine): string => `${norm(line.code || '')}|${norm(line.account)}`;

/** The account of each source line: the one a person picked, else the one with its code, else the one with its name. */
export function sourceLineAccounts(accounts: ChartAccount[], choices: AccountChoices = {}) {
  const byId = new Map(accounts.map(a => [a.id, a]));
  const byCode = new Map(accounts.filter(a => a.code).map(a => [norm(String(a.code)), a]));
  const byName = new Map(accounts.map(a => [norm(a.name), a]));
  return (line: SourceLine) => {
    const picked = byId.get(choices[sourceLineKey(line)] ?? '');
    const byItsCode = line.code ? byCode.get(norm(line.code)) : undefined;
    // QuickBooks names its own two accounts "Accounts receivable (A/R)" and "Accounts payable (A/P)"
    const byItsName = byName.get(norm(line.account)) || byName.get(norm(line.account.replace(/\(A\/[RP]\)$/i, '').trim()));
    return { account: picked || byItsCode || byItsName, picked, byItsCode, byItsName };
  };
}

/** The source set against LedgerFlow: every account, and the five totals that say whether the move is complete. */
export function compareImport(source: SourceTrialBalance, accounts: ChartAccount[], ledger: LedgerRow[], mappings?: Record<string, string | undefined>, choices?: AccountChoices): Acceptance {
  const money = (amount: number) => formatDecimal(amount, source.currency);
  const accountOf = sourceLineAccounts(accounts, choices);
  const ledgerOf = new Map(ledger.map(r => [r.id, r.debit - r.credit]));
  const sourceOf = new Map<string, number>();
  const differences: AcceptanceLine[] = [];
  const unmatched: SourceLine[] = [];
  // #898: a match must be unambiguous. Distinct source accounts landing on one account (a repeated or
  // conflicting code), or a code that points at one account while the name names another, would be summed
  // and certified as "every account agrees"; they block acceptance and are named instead.
  const ambiguity: string[] = [];
  const nameCount = new Map<string, number>();
  for (const a of accounts) nameCount.set(norm(a.name), (nameCount.get(norm(a.name)) || 0) + 1);
  const namesAt = new Map<string, Array<{ name: string; row: number }>>();
  for (const line of source.lines) {
    const { account, picked, byItsCode, byItsName } = accountOf(line);
    // Gitar/Codex on #975: chart names need not be unique, so a name only contradicts the code when the
    // code's own account has another name and the name points to exactly one account
    const nameIsUnique = (nameCount.get(norm(line.account)) || 0) === 1;
    if (!picked && byItsCode && byItsName && nameIsUnique && byItsCode.id !== byItsName.id && norm(byItsCode.name) !== norm(line.account)) {
      ambiguity.push(importWords.t('importAcceptance.rowHasCodeButIts', { row: line.row, account: line.account, code: String(line.code), name: byItsCode.name, value: byItsName.code ? `${byItsName.code} ` : '', name2: byItsName.name }));
    }
    if (!account) { unmatched.push(line); continue; }
    sourceOf.set(account.id, (sourceOf.get(account.id) || 0) + line.debitCents);
    if (picked) continue; // a person joined these accounts on purpose
    const seen = namesAt.get(account.id) || [];
    seen.push({ name: norm(line.account), row: line.row });
    namesAt.set(account.id, seen);
  }
  for (const [accountId, seen] of namesAt) {
    if (new Set(seen.map(s => s.name)).size < 2) continue;
    const a = accounts.find(x => x.id === accountId)!;
    ambiguity.push(importWords.t('importAcceptance.rowsDifferentSourceAccountsAll', { seen: seen.map(s => s.row).join(', '), value: a.code ? `${a.code} ` : '', name: a.name }));
  }
  let agreeing = 0;
  const ordered = [...accounts].sort((a, b) => String(a.code || '￿').localeCompare(String(b.code || '￿'), 'en', { numeric: true }) || a.name.localeCompare(b.name, 'en'));
  for (const a of ordered) {
    const src = sourceOf.has(a.id) ? sourceOf.get(a.id)! : null;
    const own = ledgerOf.get(a.id) || 0;
    if (src === null && own === 0) continue;
    const label = `${a.code ? `${a.code} ` : ''}${a.name}`;
    if (src === null) { differences.push({ accountId: a.id, label, sourceCents: null, ledgerCents: own, differenceCents: own, why: importWords.t('importAcceptance.notSource') }); continue; }
    if (src === own) { agreeing++; continue; }
    differences.push({ accountId: a.id, label, sourceCents: src, ledgerCents: own, differenceCents: own - src, why: importWords.t('importAcceptance.balanceDiffers') });
  }
  for (const l of unmatched) {
    differences.push({ label: importWords.t('importAcceptance.row', { value: l.code ? `${l.code} ` : '', account: l.account, row: l.row }), sourceCents: l.debitCents, ledgerCents: null, differenceCents: -l.debitCents, why: importWords.t('importAcceptance.not', { product: BRAND_NAME }) });
  }

  const tax = taxPayableInUse(accounts, mappings);
  const sum = (pick: (a: ChartAccount) => boolean, side: Map<string, number>) => accounts.filter(pick).reduce((s, a) => s + (side.get(a.id) || 0), 0);
  // A/P and tax payable are credit balances: shown as what is owed (positive)
  const roll = (key: CheckKey, label: string, pick: (a: ChartAccount) => boolean, sign: 1 | -1) => {
    const sourceCents = sign * sum(pick, sourceOf) || 0; // not -0, which is written "-$0.00"
    const ledgerCents = sign * sum(pick, ledgerOf) || 0;
    return { key, label, sourceCents, ledgerCents, differenceCents: ledgerCents - sourceCents };
  };
  const ledgerDebits = ledger.reduce((s, r) => s + Math.max(0, r.debit - r.credit), 0);
  const checks: Acceptance['checks'] = [
    { key: 'trial-balance', label: importWords.t('importAcceptance.trialBalanceDebits'), sourceCents: source.totalDebitCents, ledgerCents: ledgerDebits, differenceCents: ledgerDebits - source.totalDebitCents },
    roll('ar', importWords.t('importAcceptance.accountsReceivable'), a => resolveAccountRole(a) === 'ar', 1),
    // tax payable is its own line, not a trade payable (resolveAccountRole reads "payable" in its name as A/P)
    roll('ap', importWords.t('importAcceptance.accountsPayable'), a => resolveAccountRole(a) === 'ap' && a.id !== tax?.id, -1),
    roll('cash', importWords.t('importAcceptance.cashBank'), a => resolveAccountRole(a) === 'cash', 1),
    roll('tax', tax ? importWords.t('importAcceptance.taxPayable', { name: tax.name }) : importWords.t('importAcceptance.taxPayableNoAccountSet'), a => a.id === tax?.id, -1),
  ];
  const problems = [...source.problems, ...ambiguity, ...(source.totalDebitCents !== source.totalCreditCents ? [importWords.t('importAcceptance.sourceFileDoesNotBalance', { amount: money(source.totalDebitCents), amount2: money(source.totalCreditCents) })] : [])];
  return { checks, differences, agreeing, accepted: differences.length === 0 && checks.every(c => c.differenceCents === 0) && problems.length === 0, problems };
}
