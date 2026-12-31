import type { ChartAccount } from '../types';
import { resolveAccountRole } from './accountUtils';
import { generateImportIdentity } from './algorithmInternals/merchantIdentity';

/**
 * When a line of a bank statement is one the books have already (#1659). Statements are downloaded twice, overlap, and come
 * oldest or newest first, so a line is known by what it says: its bank account, day, amount and text. Two lines that say the
 * same are two payments: the second one is new when the books have only one of them.
 */
export interface StatementLine { id?: string; date?: string; amountCents?: number; description?: string; accountId?: string | null; importIdentity?: string }

const says = (line: StatementLine) => JSON.stringify([String(line.date ?? '').slice(0, 10), Number(line.amountCents) || 0, String(line.description ?? '').toLowerCase().trim().replace(/\s+/g, ' ')]);
/** A number the bank or an app gave the line itself, which is better than what the line says. Ours are only made of what it says. */
const ownNumber = (line: StatementLine) => (line.importIdentity && !/^[\w-]+:(?!id:)[\w-]+:[0-9a-f]{16}$/.test(line.importIdentity) ? line.importIdentity : undefined);
/** A line that names no bank account may be of any. */
const sameAccount = (a: StatementLine, b: StatementLine) => !a.accountId || !b.accountId || a.accountId === b.accountId;

/**
 * Which of `lines` (by position) are among `stored` already. Lines without an identity were not read from a
 * statement and always count, unless `allAreStatements` says the caller is importing statement lines: then the
 * server matches them by what they say, so the check does not depend on a browser-made fingerprint. A line whose
 * own id is already stored is left for the normal "already exists" refusal instead of being skipped here.
 */
export function linesHadAlready(lines: readonly StatementLine[], stored: readonly StatementLine[], allAreStatements = false): Set<number> {
  const left = new Map<string, StatementLine[]>();
  for (const line of stored) left.set(says(line), [...(left.get(says(line)) ?? []), line]);
  const numbers = stored.filter(ownNumber), had = new Set<number>();
  lines.forEach((line, i) => {
    if (!line.importIdentity && !allAreStatements) return;
    const number = ownNumber(line);
    if (number) {
      if (numbers.some(other => other.importIdentity === number && sameAccount(line, other))) had.add(i);
      else numbers.push(line);
      return;
    }
    const alike = left.get(says(line)) ?? [];
    if (!line.importIdentity && line.id && alike.some(other => other.id === line.id)) return;
    // one that names the same account first, so that one without an account is left for a line that has no better
    const exact = alike.findIndex(other => (other.accountId || '') === (line.accountId || ''));
    const at = exact >= 0 ? exact : alike.findIndex(other => sameAccount(line, other));
    if (at < 0) return;
    alike.splice(at, 1);
    had.add(i);
  });
  return had;
}

/** The bank accounts a statement can belong to. */
export const openBankAccounts = (accounts: readonly ChartAccount[]) => accounts.filter(a => resolveAccountRole(a) === 'cash' && !a.archived && !a.isArchived && a.isActive !== false);

/** The identities of a statement's lines, in their order: lines that say the same are numbered. */
export function statementIdentities(lines: ReadonlyArray<{ date: string; amountCents: number; description: string }>): string[] {
  const seen = new Map<string, number>();
  return lines.map(({ date, amountCents, description }) => {
    const nth = seen.get(says({ date, amountCents, description })) ?? 0;
    seen.set(says({ date, amountCents, description }), nth + 1);
    return generateImportIdentity('statement_csv', 'line', { date, amountCents, description }, nth);
  });
}
