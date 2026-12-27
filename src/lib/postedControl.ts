import type { ChartAccount, Transaction } from '../types';
import { resolveAccountRole, tradeFirst } from './accountUtils';
import { chosenKind } from '../areas/accounting/domain/accountKind';
import { BILL_ACCRUAL_TYPE } from './billStock';

/** The entry that puts a document (or a credit) on what customers owe or suppliers are owed, and the side it takes there. */
const ISSUED: Record<string, { control: 'ar' | 'ap'; sign: 1 | -1 }> = {
  'invoice-accrual': { control: 'ar', sign: 1 },
  'credit-note-issuance': { control: 'ar', sign: -1 },
  [BILL_ACCRUAL_TYPE]: { control: 'ap', sign: -1 },
  'vendor-credit-issuance': { control: 'ap', sign: 1 },
};
// What an account is said to be today (its kind) does not change where an entry put the debt: only the older signs are read.
const roleOf = (a: ChartAccount) => resolveAccountRole({ ...a, subtype: undefined });
const holds = {
  ar: (a: ChartAccount) => a.type === 'asset' && (a.category === 'Receivables' || (a.name || '').toLowerCase().includes('receivable') || a.code === '1100' || roleOf(a) === 'ar'),
  ap: (a: ChartAccount) => a.type === 'liability' && (a.category === 'Payables' || a.code === '2000' || roleOf(a) === 'ap'),
};

/**
 * The account a document's own entry really put the debt on. What settles it (a payment, a credit, a write-off) goes to
 * that same account, whatever default would be picked today: with another one, both accounts would stay open for a
 * document that is paid. Undefined when its entry names none (an imported balance), or when all of it is kept back.
 */
export function postedControl(entries: readonly Transaction[], accounts: readonly ChartAccount[], document: { amountCents?: number; retainageCents?: number } = {}): ChartAccount | undefined {
  const entry = entries.find(t => ISSUED[String(t.metadata?.type)]);
  if (!entry || (Number(document.retainageCents) || 0) >= (Number(document.amountCents) || Infinity)) return undefined;
  const { control, sign } = ISSUED[String(entry.metadata!.type)];
  const used = new Set(entry.lines.filter(l => l.amountCents * sign > 0).map(l => l.accountId));
  const named = accounts.filter(a => used.has(a.id) && (control === 'ar' ? a.type === 'asset' : a.type === 'liability'));
  const said = named.filter(a => chosenKind(a) === (control === 'ar' ? 'receivable' : 'payable'));
  const known = tradeFirst(said.length ? said : named.filter(holds[control]))[0];
  // the kind was taken back or changed since, and the name never said it: the only such account in the entry holds the debt
  return known ?? (named.length === 1 && roleOf(named[0]) === (control === 'ar' ? 'asset' : 'liability') ? named[0] : undefined);
}
