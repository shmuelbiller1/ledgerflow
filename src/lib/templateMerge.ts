import type { ChartAccount } from '../types';
import { BUSINESS_TEMPLATES } from './businessTemplates';

type TemplateAccount = Partial<ChartAccount>;

const sameName = (name: unknown) => String(name || '').trim().toLowerCase();

/** Accounts every business has once, whatever a ready-made list calls them: a second one would split its balance. */
const ONCE: ReadonlyArray<{ type: string; name: RegExp }> = [
  { type: 'asset', name: /accounts receivable/i },
  { type: 'liability', name: /accounts payable/i },
  { type: 'asset', name: /checking|operating account|main bank account|daily deposits|parent treasury/i },
];
const onceOf = (account: TemplateAccount) => ONCE.findIndex(one => one.type === account.type && one.name.test(String(account.name || '')));

/** The next number nobody uses: first among its neighbours (4000 → 4010, 4020 …), then one by one. */
function freeCode(code: string, taken: ReadonlySet<string>): string {
  const start = Number(code);
  if (!Number.isInteger(start)) return code;
  const end = (Math.floor(start / 1000) + 1) * 1000;
  for (const step of [10, 1]) {
    for (let next = start + step; next < end; next += step) if (!taken.has(String(next))) return String(next);
  }
  return code;
}

/**
 * One chart for a business that does several things. Every account of every chosen list is kept: the ready-made
 * lists all start their own accounts at 4000 and 5000, so an account whose number is taken gets the next free one
 * instead of being dropped. The same account in two lists is added once.
 */
export function mergedTemplateAccounts(templateIds: readonly string[]): TemplateAccount[] {
  const merged: TemplateAccount[] = [];
  const names = new Set<string>();
  const codes = new Set<string>();
  const once = new Set<number>();
  for (const id of new Set(templateIds)) {
    // only the first bank, receivable or payable of a list stands for the one that is already there: a list that
    // keeps two bank accounts apart does so on purpose
    const here = new Set<number>();
    for (const account of BUSINESS_TEMPLATES[id]?.accounts || []) {
      const name = sameName(account.name);
      const kind = onceOf(account);
      const first = kind >= 0 && !here.has(kind);
      if (first) here.add(kind);
      if (names.has(name) || (first && once.has(kind))) continue;
      const code = account.code && codes.has(account.code) ? freeCode(account.code, codes) : account.code;
      merged.push(code === account.code ? account : { ...account, code });
      names.add(name);
      if (code) codes.add(code);
    }
    for (const kind of here) once.add(kind);
  }
  return merged.sort((a, b) => String(a.code || '').localeCompare(String(b.code || '')));
}
