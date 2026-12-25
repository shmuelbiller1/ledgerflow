/**
 * Merging two accounts (CA-33): a duplicate account ("Office supplies" and "Office Supplies 2") is
 * folded into the one kept. Everything that points at the merged account (entry and document lines,
 * items, rules, budgets, loans, assets, workspace defaults, child accounts) points at the kept one
 * afterwards, and the merged account is removed. Pure helpers here; the server does the merge in one
 * database transaction (src/server/services/accountMergeService.ts).
 */
import type { ChartAccount } from '../types';

import { BRAND_NAME } from '../config/brand';
import { booksWords } from '../locales/areas/books-words';
import { booksShared } from '../locales/areas/books-shared';
/** Why the two accounts cannot be merged, or null. */
export function mergeProblem(from: ChartAccount | undefined, into: ChartAccount | undefined): string | null {
  if (!from || !into) return booksShared.t('accountMerge.bothAccountsMustBeWorkspace');
  if (from.id === into.id) return booksShared.t('accountMerge.chooseTwoDifferentAccounts');
  if (kindOf(from) !== kindOf(into)) return booksShared.t('accountMerge.onlyAccountsSameKindCan', { name: from.name, article: article(from.type), name2: into.name, article2: article(into.type) });
  if (from.currency && into.currency && from.currency !== into.currency) return booksShared.t('accountMerge.isInAndIn', { name: from.name, currency: from.currency, name2: into.name, currency2: into.currency });
  if (from.isSystem || from.role) return booksShared.t('accountMerge.usedItselfCannotBeMerged', { name: from.name, product: BRAND_NAME });
  if (from.asOfDate && into.asOfDate && from.asOfDate.slice(0, 10) !== into.asOfDate.slice(0, 10) && (from.openingBalanceCents || 0) !== 0 && (into.openingBalanceCents || 0) !== 0) {
    return booksShared.t('accountMerge.twoOpeningBalancesDifferentDates', { asOfDate: from.asOfDate.slice(0, 10), asOfDate2: into.asOfDate.slice(0, 10) });
  }
  return null;
}

/** An account of income may be kept as "revenue", its older name. */
const kindOf = (account: ChartAccount) => (account.type === 'revenue' ? 'income' : account.type);

function article(type: string): string {
  return /^[aeiou]/i.test(type) ? booksShared.t('accountMerge.account', { type }) : booksShared.t('accountMerge.account2', { type });
}

const KINDS = 'account|customer|client|contact|part(?:y|ies)|payee|payer|vendor|supplier|subcontractor|product|item|project|employee';
const RECORDS = `${KINDS}|transaction|entr(?:y|ies)|journal|invoice|bill|payment|estimate|quote|order|user|member|workspace|asset|lease|loan|dimension|node|template|schedule|statement|document|file|attachment|rule|stage|task|batch|receipt|event|ticket|contract|connection|operation|series|class|location|period|partner`;
const ID_OF = new RegExp(`(${RECORDS})Ids?$`, 'i'), IS_A = new RegExp(`^(${KINDS})s?$`, 'i'), KEPT_BY = new RegExp(`^(${KINDS})s?(?=[A-Z]|$)`);
/** The kind of record a field speaks of ("customerAccountId" an account), or nothing: a default account may have any name. */
const kindIn = (field: string) => (ID_OF.exec(field) ?? IS_A.exec(field))?.[1].toLowerCase();
/** Whether what is kept by id under this name is by another kind of record: shares by project are not by account. */
export const keptByAnother = (field: string, own: RegExp) => { const kind = KEPT_BY.exec(field)?.[1]; return kind !== undefined && !own.test(kind); };

/**
 * Whether a field that holds the id of a record being merged holds it by chance, since an import may give an account, a
 * customer and a project one and the same id: the record's own id and number, an id of another kind of record, and the
 * value of a label. `own` says the kinds that are the merged one's.
 */
export function speaksOfAnother(field: string, own: RegExp, holder?: Record<string, unknown>, holderField = ''): boolean {
  if (/^(id|uid|workspaceId|number|reference|poId|poItemId)$/.test(field)) return true;
  const kind = kindIn(field);
  if (kind) return !own.test(kind);
  if (holderField === 'dimensions' || (field === 'value' && holder?.dimensionId !== undefined)) {
    return !own.test(kindIn(holderField === 'dimensions' ? field : String(holder?.dimensionId)) ?? '');
  }
  const of = field === 'entityId' ? holder?.entityType : field === 'linkedId' ? holder?.linkedCollection : undefined;
  return typeof of === 'string' && of !== '' && !own.test(of);
}

/**
 * Replaces the merged account's id with the kept one's everywhere in a stored record: as a value (a
 * line's `accountId`, a default account, a parent, a list member) and as a key (amounts by account,
 * added together when both are numbers). A line whose account changed takes the kept account's
 * name. A field that speaks of another kind of record stays. Returns the new record and how many places changed (0: leave
 * the record alone).
 */
export function replaceAccountId<T>(value: T, from: string, into: string, intoName: string): { value: T; changes: number } {
  let changes = 0;
  const walk = (node: unknown, field = '', holder?: Record<string, unknown>, holderField = ''): unknown => {
    const others = field !== '' && speaksOfAnother(field, /account/i, holder, holderField);
    if (node === from) { if (others) return node; changes++; return into; }
    if (Array.isArray(node)) {
      const out = node.map(v => walk(v, field, holder, holderField));
      // a list of account ids that held both keeps one of them
      return !others && out.every(v => typeof v === 'string') && node.includes(from) && node.includes(into) ? [...new Set(out)] : out;
    }
    if (!node || typeof node !== 'object') return node;
    const out: Record<string, unknown> = {};
    let renamedLine = false;
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      const next = walk(child, key, node as Record<string, unknown>, field);
      if (key === 'accountId' && child === from) renamedLine = true;
      const moved = key === from && !keptByAnother(field, /account/i), target = moved ? into : key;
      if (moved) changes++;
      if (Object.prototype.hasOwnProperty.call(out, target)) {
        // both accounts had an entry: numbers are added; otherwise the kept account's own one stays
        const first = out[target];
        out[target] = typeof first === 'number' && typeof next === 'number' ? first + next : moved ? first : next;
      } else {
        out[target] = next;
      }
    }
    if (renamedLine && 'accountName' in out) out.accountName = intoName;
    return out;
  };
  const result = walk(value) as T;
  return { value: changes ? result : value, changes };
}

/** The kept account after the merge: opening balances, the stored balance and project shares added up. */
export function mergedAccount(from: ChartAccount, into: ChartAccount): Partial<ChartAccount> {
  const allocations: Record<string, number> = { ...(into.projectAllocations || {}) };
  for (const [project, cents] of Object.entries(from.projectAllocations || {})) allocations[project] = (allocations[project] || 0) + (Number(cents) || 0);
  const fromOpening = from.openingBalanceCents || 0;
  return {
    balanceCents: (into.balanceCents || 0) + (from.balanceCents || 0),
    ...(fromOpening ? { openingBalanceCents: (into.openingBalanceCents || 0) + fromOpening, ...(into.asOfDate ? {} : from.asOfDate ? { asOfDate: from.asOfDate } : {}) } : {}),
    ...(from.projectAllocations ? { projectAllocations: allocations } : {}),
    // the kept account must not end up under the account that disappears
    ...(into.parentId === from.id ? { parentId: from.parentId || '' } : {}),
  };
}

const WHAT: Record<string, [string, string]> = {
  transactions: ['entry', 'entries'], journalEntries: ['journal entry', 'journal entries'], invoices: ['invoice', 'invoices'],
  bills: ['bill', 'bills'], payments: ['payment', 'payments'], creditNotes: ['credit note', 'credit notes'], vendorCredits: ['vendor credit', 'vendor credits'],
  autoRules: ['rule', 'rules'], budgets: ['budget', 'budgets'], inventory: ['item', 'items'], chartAccounts: ['sub-account', 'sub-accounts'],
  recurring: ['recurring schedule', 'recurring schedules'], bankLines: ['bank line', 'bank lines'], loans: ['loan', 'loans'], assets: ['fixed asset', 'fixed assets'],
  externalEntityLinks: ['external account link', 'external account links'],
  settings: ['workspace setting', 'workspace settings'],
};

/** What a merge moves, in words: "12 entries, 1 bill, 2 rules". */
export function describeChanges(changes: Record<string, number>): string {
  const parts = Object.entries(changes).filter(([, n]) => n > 0)
    .map(([table, n]) => { const [one, many] = WHAT[table] || [booksWords.t('accountMerge.otherRecord'), booksWords.t('accountMerge.otherRecords')]; return `${n} ${n === 1 ? one : many}`; });
  return parts.length ? parts.join(', ') : booksWords.t('accountMerge.nothingElse');
}
