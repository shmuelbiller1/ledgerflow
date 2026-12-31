import { parseCsv } from './csv';
import { parseMoneyCents } from './recordImport';
import { compareImport, readSourceTrialBalance, type Acceptance, type AcceptanceLine, type AccountChoices } from './importAcceptance';
import { formatDecimal } from './moneyFormat';
import type { ChartAccount } from '../types';
import { importWords } from '../locales/areas/import-words';

/**
 * E-57: read-only comparison of a QuickBooks Trial Balance CSV with the full-history
 * LedgerFlow server trial balance. No browser-cache fallback and no posting.
 * This does not replace AU-4's server-side, one-snapshot migration verification.
 */
export interface SourceTrialBalance {
  accounts: Array<{ name: string; debitCents: number; creditCents: number }>;
  totalDebitCents: number;
  totalCreditCents: number;
}

export interface ServerTrialBalanceAccount {
  id: string;
  name: string;
  debit: number;
  credit: number;
}

export interface ServerTrialBalanceSnapshot {
  accounts: ServerTrialBalanceAccount[];
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
}

export interface TrialBalanceDifference {
  /** Stable row identity from the real server account id, or the source account name. */
  accountId: string;
  account: string;
  sourceCents: number;
  ledgerCents: number;
  differenceCents: number;
  problem: 'difference' | 'missing-in-ledger' | 'extra-in-ledger' | 'ambiguous-name';
}

const keyOf = (name: string) => name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en-US');
const safeCents = (n: number): boolean => Number.isSafeInteger(n) && Math.abs(n) <= 900_000_000_000_000;
const addSafe = (a: number, b: number): number => {
  const result = a + b;
  if (!safeCents(result)) throw new Error(importWords.t('migrationTrialBalanceProof.trialBalanceTotalsExceedSafe'));
  return result;
};

function readAmount(raw: string, row: number, field: string): number {
  if (!raw.trim()) return 0;
  // Unlike generic record imports, migration proof must NEVER round a source
  // amount to cents: that can make genuinely different books appear equal.
  // QuickBooks US Trial Balance exports use a dot as decimal separator.
  if (!/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw.trim())) {
    throw new Error(importWords.t('migrationTrialBalanceProof.rowMustBeNonnegativeAmount', { row, field }));
  }
  const cents = parseMoneyCents(raw);
  if (cents === null || !safeCents(cents) || cents < 0) {
    throw new Error(importWords.t('migrationTrialBalanceProof.rowMustBeNonnegativeAmount', { row, field }));
  }
  return cents;
}

export function parseQuickBooksTrialBalance(text: string): SourceTrialBalance {
  if (text.length > 2_000_000) throw new Error(importWords.t('migrationTrialBalanceProof.trialBalanceFileExceeds2'));
  const table = parseCsv(text);
  const header = table.findIndex(row => {
    const cells = row.map(keyOf);
    return cells.includes('account') && cells.includes('debit') && cells.includes('credit');
  });
  if (header < 0 || header > 12) {
    throw new Error(importWords.t('migrationTrialBalanceProof.expectedQuickbooksTrialBalanceColumns'));
  }
  const fields = table[header].map(keyOf);
  const accountCol = fields.indexOf('account');
  const debitCol = fields.indexOf('debit');
  const creditCol = fields.indexOf('credit');
  const seen = new Set<string>();
  const accounts: SourceTrialBalance['accounts'] = [];
  let totalDebitCents = 0;
  let totalCreditCents = 0;
  let declaredTotals: { debit: number; credit: number } | undefined;

  for (let i = header + 1; i < table.length; i++) {
    const row = table[i];
    const name = String(row[accountCol] ?? '').trim();
    if (!name && row.every(cell => !cell.trim())) continue;
    if (!name) throw new Error(importWords.t('migrationTrialBalanceProof.rowAccountNameMissing', { i: i + 1 }));
    const debit = readAmount(row[debitCol] ?? '', i + 1, 'Debit');
    const credit = readAmount(row[creditCol] ?? '', i + 1, 'Credit');
    if (keyOf(name) === 'total' || keyOf(name) === 'total for all accounts') {
      if (declaredTotals || i !== table.length - 1) {
        throw new Error(importWords.t('migrationTrialBalanceProof.onlyOneFinalTotalRow'));
      }
      declaredTotals = { debit, credit };
      continue;
    }
    if (debit && credit) throw new Error(importWords.t('migrationTrialBalanceProof.rowOneAccountCannotHave', { i: i + 1 }));
    const key = keyOf(name);
    if (seen.has(key)) throw new Error(importWords.t('migrationTrialBalanceProof.rowDuplicateAccountUseUnique', { i: i + 1, name }));
    seen.add(key);
    totalDebitCents = addSafe(totalDebitCents, debit);
    totalCreditCents = addSafe(totalCreditCents, credit);
    accounts.push({ name, debitCents: debit, creditCents: credit });
  }
  if (!accounts.length) throw new Error(importWords.t('migrationTrialBalanceProof.trialBalanceFileHasNo'));
  if (declaredTotals && (declaredTotals.debit !== totalDebitCents || declaredTotals.credit !== totalCreditCents)) {
    throw new Error(importWords.t('migrationTrialBalanceProof.quickbooksTotalRowDoesNot'));
  }
  return { accounts, totalDebitCents, totalCreditCents };
}

export function compareTrialBalances(source: SourceTrialBalance, server: ServerTrialBalanceSnapshot) {
  if (!server || !Array.isArray(server.accounts) ||
      !safeCents(server.totalDebit) || !safeCents(server.totalCredit) ||
      typeof server.isBalanced !== 'boolean') {
    throw new Error(importWords.t('migrationTrialBalanceProof.serverTrialBalanceUnavailableInvalid'));
  }
  const ledgerByName = new Map<string, { id: string; name: string; net: number; repeated: boolean }>();
  const seenAccountIds = new Set<string>();
  let rawDebit = 0;
  let rawCredit = 0;
  let ledgerDebitCents = 0;
  let ledgerCreditCents = 0;
  for (const acc of server.accounts) {
    if (!acc || typeof acc.id !== 'string' || !acc.id.trim() ||
        typeof acc.name !== 'string' || !acc.name.trim() ||
        !safeCents(acc.debit) || !safeCents(acc.credit) || acc.debit < 0 || acc.credit < 0) {
      throw new Error(importWords.t('migrationTrialBalanceProof.serverReturnedInvalidAccountBalance'));
    }
    if (seenAccountIds.has(acc.id)) throw new Error(importWords.t('migrationTrialBalanceProof.serverReturnedDuplicateAccountId'));
    seenAccountIds.add(acc.id);
    rawDebit = addSafe(rawDebit, acc.debit);
    rawCredit = addSafe(rawCredit, acc.credit);
    const net = addSafe(acc.debit, -acc.credit);
    ledgerDebitCents = addSafe(ledgerDebitCents, Math.max(0, net));
    ledgerCreditCents = addSafe(ledgerCreditCents, Math.max(0, -net));
    const key = keyOf(acc.name);
    const old = ledgerByName.get(key);
    ledgerByName.set(key, {
      id: old?.id ?? acc.id, name: acc.name, net: old ? addSafe(old.net, net) : net, repeated: Boolean(old),
    });
  }
  // Do not silently accept a partial, malformed or internally inconsistent response.
  if (rawDebit !== server.totalDebit || rawCredit !== server.totalCredit ||
      server.isBalanced !== (rawDebit === rawCredit)) {
    throw new Error(importWords.t('migrationTrialBalanceProof.serverTrialBalanceDoesNot'));
  }

  const differences: TrialBalanceDifference[] = [];
  const sourceNames = new Set<string>();
  for (const acc of source.accounts) {
    const key = keyOf(acc.name);
    sourceNames.add(key);
    const found = ledgerByName.get(key);
    const expected = acc.debitCents - acc.creditCents;
    if (!found) {
      differences.push({ accountId: `source:${key}`, account: acc.name, sourceCents: expected, ledgerCents: 0, differenceCents: -expected, problem: 'missing-in-ledger' });
    } else if (found.repeated) {
      differences.push({ accountId: found.id, account: acc.name, sourceCents: expected, ledgerCents: found.net, differenceCents: found.net - expected, problem: 'ambiguous-name' });
    } else if (found.net !== expected) {
      differences.push({ accountId: found.id, account: acc.name, sourceCents: expected, ledgerCents: found.net, differenceCents: found.net - expected, problem: 'difference' });
    }
  }
  for (const [key, account] of ledgerByName) {
    if (!sourceNames.has(key)) {
      differences.push({ accountId: account.id, account: account.name, sourceCents: 0, ledgerCents: account.net, differenceCents: account.net, problem: 'extra-in-ledger' });
    }
  }
  // Even an entirely matching trial balance does NOT establish A/R, A/P, cash or tax
  // payable document-level correctness. AU-4 must supply consistent certified figures.
  return {
    sourceDebitCents: source.totalDebitCents,
    sourceCreditCents: source.totalCreditCents,
    ledgerDebitCents,
    ledgerCreditCents,
    debitDifferenceCents: ledgerDebitCents - source.totalDebitCents,
    creditDifferenceCents: ledgerCreditCents - source.totalCreditCents,
    differences,
    accountsMatch: differences.length === 0 &&
      ledgerDebitCents === source.totalDebitCents &&
      ledgerCreditCents === source.totalCreditCents,
    financialMigrationVerified: false as const,
  };
}

export interface ServerMigrationControlsSnapshot {
  currency: string;
  asOfDate: string | null;
  chartAccounts: Array<Pick<ChartAccount, 'id' | 'code' | 'name' | 'type' | 'category'>>;
  defaultAccountMappings?: Record<string, string | undefined>;
  glControls: {
    trialBalanceCents: number;
    arCents: number;
    apCents: number;
    cashCents: number;
    taxPayableCents: number;
    taxAccountName: string | null;
  };
  subledgerControls: {
    openArCount: number;
    openArCents: number;
    openApCount: number;
    openApCents: number;
  };
}

export interface MigrationReadinessResult {
  currency: string;
  sourceDebitCents: number;
  sourceCreditCents: number;
  ledgerDebitCents: number;
  ledgerCreditCents: number;
  debitDifferenceCents: number;
  creditDifferenceCents: number;
  checks: Acceptance['checks'];
  differences: AcceptanceLine[];
  agreeing: number;
  problems: string[];
  hasServerControls: boolean;
  tbMatch: boolean;
  ready: boolean;
  subledgerControls?: ServerMigrationControlsSnapshot['subledgerControls'];
  glControls?: ServerMigrationControlsSnapshot['glControls'];
}

/**
 * A-154 / AU-4: evaluates a QuickBooks, Xero, or generic CSV Trial Balance against the
 * server's trial-balance + migrationControls snapshot across any book currency (USD, JPY, KWD, ILS).
 * Certifies `ready: true` ("You are ready") ONLY when `migrationControls` is supplied by the server,
 * the server trial balance reconciles internally, all 5 control totals and every account agree,
 * and any open A/R or open A/P documents tie to the GL A/R and A/P controls.
 */
export function evaluateMigrationReadiness(
  sourceFile: string | string[][],
  server: ServerTrialBalanceSnapshot & { migrationControls?: ServerMigrationControlsSnapshot },
  fallbackCurrency: string,
  choices?: AccountChoices,
): MigrationReadinessResult {
  if (!server || !Array.isArray(server.accounts) ||
      !safeCents(server.totalDebit) || !safeCents(server.totalCredit) ||
      typeof server.isBalanced !== 'boolean') {
    throw new Error(importWords.t('migrationTrialBalanceProof.serverTrialBalanceUnavailableInvalid'));
  }
  const seenAccountIds = new Set<string>();
  let rawDebit = 0;
  let rawCredit = 0;
  let ledgerDebitCents = 0;
  let ledgerCreditCents = 0;
  for (const acc of server.accounts) {
    if (!acc || typeof acc.id !== 'string' || !acc.id.trim() ||
        typeof acc.name !== 'string' || !acc.name.trim() ||
        !safeCents(acc.debit) || !safeCents(acc.credit) || acc.debit < 0 || acc.credit < 0) {
      throw new Error(importWords.t('migrationTrialBalanceProof.serverReturnedInvalidAccountBalance'));
    }
    if (seenAccountIds.has(acc.id)) throw new Error(importWords.t('migrationTrialBalanceProof.serverReturnedDuplicateAccountId'));
    seenAccountIds.add(acc.id);
    rawDebit = addSafe(rawDebit, acc.debit);
    rawCredit = addSafe(rawCredit, acc.credit);
    const net = addSafe(acc.debit, -acc.credit);
    ledgerDebitCents = addSafe(ledgerDebitCents, Math.max(0, net));
    ledgerCreditCents = addSafe(ledgerCreditCents, Math.max(0, -net));
  }
  if (rawDebit !== server.totalDebit || rawCredit !== server.totalCredit ||
      server.isBalanced !== (rawDebit === rawCredit)) {
    throw new Error(importWords.t('migrationTrialBalanceProof.serverTrialBalanceDoesNot'));
  }

  const controls = server.migrationControls;
  const currency = controls?.currency || fallbackCurrency;
  const source = readSourceTrialBalance(sourceFile, currency);
  if (source.lines.length === 0) {
    throw new Error(source.problems[0] || importWords.t('migrationTrialBalanceProof.trialBalanceFileHasNo'));
  }

  const chart: ChartAccount[] = controls
    ? controls.chartAccounts.map(c => ({
        id: c.id,
        uid: '',
        workspaceId: '',
        code: c.code || '',
        name: c.name,
        type: c.type,
        category: c.category,
        balanceCents: 0,
      }))
    : server.accounts.map(a => ({
        id: a.id,
        uid: '',
        workspaceId: '',
        code: '',
        name: a.name,
        type: 'asset' as ChartAccount['type'],
        category: 'Cash' as ChartAccount['category'],
        balanceCents: 0,
      }));

  const acceptance = compareImport(source, chart, server.accounts, controls?.defaultAccountMappings, choices);
  const subledgerProblems: string[] = [];
  if (controls) {
    const { glControls, subledgerControls } = controls;
    if (subledgerControls.openArCount > 0 && subledgerControls.openArCents !== glControls.arCents) {
      subledgerProblems.push(
        importWords.t('migrationTrialBalanceProof.openRDocumentsDoNot', { openAr: formatDecimal(subledgerControls.openArCents, currency), ar: formatDecimal(glControls.arCents, currency) }),
      );
    }
    if (subledgerControls.openApCount > 0 && subledgerControls.openApCents !== glControls.apCents) {
      subledgerProblems.push(
        importWords.t('migrationTrialBalanceProof.openPDocumentsDoNot', { openAp: formatDecimal(subledgerControls.openApCents, currency), ap: formatDecimal(glControls.apCents, currency) }),
      );
    }
  }

  const problems = [...acceptance.problems, ...subledgerProblems];
  const tbMatch = acceptance.differences.length === 0 &&
    ledgerDebitCents === source.totalDebitCents &&
    ledgerCreditCents === source.totalCreditCents &&
    acceptance.problems.length === 0;
  const ready = Boolean(
    controls &&
    server.isBalanced &&
    acceptance.accepted &&
    subledgerProblems.length === 0 &&
    ledgerDebitCents === source.totalDebitCents &&
    ledgerCreditCents === source.totalCreditCents,
  );

  return {
    currency,
    sourceDebitCents: source.totalDebitCents,
    sourceCreditCents: source.totalCreditCents,
    ledgerDebitCents,
    ledgerCreditCents,
    debitDifferenceCents: ledgerDebitCents - source.totalDebitCents,
    creditDifferenceCents: ledgerCreditCents - source.totalCreditCents,
    checks: controls ? acceptance.checks : [],
    differences: acceptance.differences,
    agreeing: acceptance.agreeing,
    problems,
    hasServerControls: Boolean(controls),
    tbMatch,
    ready,
    ...(controls ? { subledgerControls: controls.subledgerControls, glControls: controls.glControls } : {}),
  };
}
