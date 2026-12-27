/**
 * The same customers, vendors, accounts, labels and rules in new books kept in another currency (#1319 ANY-8 b). Every
 * record gets an id of its own, and what pointed to an old record points to its copy. Pure; used by the move command.
 *
 * Carried only when named here: a field nobody thought about stays behind instead of arriving wrong. Passwords, links that
 * open a page without signing in, people's access, plans and billing are never carried.
 */
import { convertMinorUnits } from './currencyMinorUnits';
import { resolveAccountRole } from './accountUtils';

export interface BookRow { collection: string; id: string; data: Record<string, unknown> }

/** The tables whose rows cross. */
export const CARRIED_TABLES = ['chartAccounts', 'customers', 'vendors', 'projects', 'dimensionNodes', 'taxRates', 'autoRules', 'rulePatterns', 'numberingSeries'] as const;
const CARRIED = new Set<string>(CARRIED_TABLES);

/** Never carried: totals that belong to the old books, private links, and the mark an import is undone by. */
const LEFT_BEHIND = new Set(['id', 'workspaceId', 'uid', 'balanceCents', 'openingBalanceCents', 'asOfDate', 'workpapers', 'importBatchId', 'portalToken', 'portalTokenAt', 'bankId', 'createdAt', 'updatedAt']);

/** Settings of the books that cross. Emails that go out by themselves, scheduled work and price lists are set up again. */
const SETTINGS = [
  'businessType', 'businessTypes', 'description', 'timezone', 'dateFormat', 'dimensions', 'defaultAccountMappings', 'fiscalYearStartMonth', 'fiscalYearStartDay', 'fiscalYearEnd',
  'taxRounding', 'paymentTermDays', 'paymentTypes', 'customerGroups', 'customFields', 'branding', 'brandingProfiles', 'entityProfiles', 'taxProfiles', 'factSources', 'emailTemplates',
  'modules', 'moneyDisplay', 'numberingSeries', 'invoiceApproval', 'budgetControl', 'budgetEditors', 'twoPersonRule', 'requireTwoStep', 'refuseNegativeStock', 'goodsLeaveWith', 'stockMovesAccountId',
] as const;

interface Copying { fromWorkspace: string; toWorkspace: string; uid: string; now: string; from: string; to: string; rate: number; newId: (collection: string) => string }

const POINTER = /(?:^id|Id|Ids|ID)$/;
type Json = unknown;
const isRecord = (value: Json): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

export function copyForNewBooks(rows: readonly BookRow[], workspace: Record<string, unknown>, at: Copying): { rows: BookRow[]; settings: Record<string, unknown>; ids: Map<string, string> } {
  const carried = rows.filter(row => CARRIED.has(row.collection));
  const ids = new Map<string, string>();
  const prefix = `${at.fromWorkspace}_`;
  // a label value's or a number series' id is made from the books' own id, so the program finds it by that rule
  for (const row of carried) ids.set(row.id, row.id.startsWith(prefix) ? `${at.toWorkspace}_${row.id.slice(prefix.length)}` : at.newId(row.collection));

  const convert = (amount: number) => convertMinorUnits(amount, at.rate, at.from, at.to);
  /** `money`: amounts here are in the home currency. An object that names its own currency keeps its amounts. */
  const carry = (value: Json, key: string, money: boolean): Json => {
    if (typeof value === 'string') return POINTER.test(key) ? ids.get(value) ?? value : value;
    if (typeof value === 'number') return money && key.endsWith('Cents') && Number.isSafeInteger(value) ? convert(value) : value;
    if (Array.isArray(value)) return value.map(item => carry(item, key, money));
    if (!isRecord(value)) return value;
    const own = money && typeof value.currency !== 'string';
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [ids.get(name) ?? name, carry(item, name, own)]));
  };

  const copies = carried.map(({ collection, id, data }): BookRow => {
    // a rule matches the amounts of a bank's own lines, and those stay in the bank's currency
    const money = collection === 'customers' || collection === 'vendors' || collection === 'projects';
    const fields = Object.entries(data).filter(([name]) => !LEFT_BEHIND.has(name)).map(([name, value]) => [name, carry(value, name, money)]);
    const copy: Record<string, unknown> = {
      // a label value keeps its short code: entries name it by that, not by the row's id
      ...(collection === 'dimensionNodes' && data.id ? { id: data.id } : {}),
      ...Object.fromEntries(fields), uid: at.uid, workspaceId: at.toWorkspace, createdAt: at.now, updatedAt: at.now,
    };
    if (collection === 'chartAccounts') {
      copy.balanceCents = 0;
      // money in a bank is in the bank's currency: an account that never said which is in the old one
      if (!copy.currency && resolveAccountRole(data as never) === 'cash') copy.currency = at.from;
      else if (String(copy.currency ?? '').toUpperCase() === at.from && resolveAccountRole(data as never) !== 'cash') copy.currency = at.to;
    }
    return { collection, id: ids.get(id)!, data: copy };
  });

  const settings: Record<string, unknown> = {};
  for (const name of SETTINGS) {
    const value = workspace[name];
    if (value === undefined || value === null) continue;
    settings[name] = name === 'defaultAccountMappings' && isRecord(value)
      ? Object.fromEntries(Object.entries(value).map(([role, account]) => [role, ids.get(String(account)) ?? account]))
      : carry(value, name, name === 'invoiceApproval' || name === 'taxProfiles');
  }
  return { rows: copies, settings, ids };
}
