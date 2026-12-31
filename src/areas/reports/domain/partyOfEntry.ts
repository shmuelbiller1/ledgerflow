/**
 * Who an entry is with. The program's own entries say it by id (the customer's or supplier's, or the document's); their description
 * is a sentence about the document ("Bill B-1 - Claywork"), so a list made by description counts every bill as a supplier of its own.
 */
import type { ChartAccount, Transaction } from '../../../types';
import { isBetweenCompanies, isUndepositedFundsAccount, resolveAccountRole } from '../../../lib/accountUtils';
import { isCostOfGoods } from '../../../lib/costOfGoods';
import { isExpenseAccount, isRevenueAccount } from '../../../lib/txFilters';

type Side = 'customer' | 'vendor';
interface Named { id: string; name?: string; email?: string; createdAt?: string }
interface Paper { id: string; customerId?: string; customerName?: string; vendorId?: string; vendorName?: string }
export interface Papers { customers?: readonly Named[]; vendors?: readonly Named[]; invoices?: readonly unknown[]; bills?: readonly unknown[]; payments?: readonly unknown[]; creditNotes?: readonly unknown[]; vendorCredits?: readonly unknown[] }

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/**
 * What each customer or supplier is called in a report's rows. Two of one name are two people: each is told by its email
 * address, else by a number, oldest first. A name alone (an entry that says no id) means neither of them.
 */
export function partyTitles(people: readonly Named[]): Map<string, string> {
  const alike = new Map<string, Named[]>();
  for (const person of people) {
    const key = text(person.name).toLowerCase();
    if (key) alike.set(key, [...(alike.get(key) ?? []), person]);
  }
  const found = new Map<string, string>(), taken = new Set(alike.keys());
  /** a title made up here is never what somebody is really called, nor another's title */
  const free = (made: (n: number) => string, n: number) => {
    while (taken.has(made(n).toLowerCase())) n++;
    taken.add(made(n).toLowerCase());
    return made(n);
  };
  for (const same of alike.values()) {
    const emails = same.map(person => text(person.email).toLowerCase()), told = emails.every(Boolean) && new Set(emails).size === same.length;
    [...same].sort((a, b) => text(a.createdAt).localeCompare(text(b.createdAt)) || a.id.localeCompare(b.id))
      .forEach((person, i) => {
        const name = text(person.name);
        if (same.length === 1) found.set(person.id, name);
        else found.set(person.id, free(told ? n => `${name} (${text(person.email)}${n > 1 ? `, ${n}` : ''})` : n => `${name} (${n})`, told ? 1 : i + 1));
      });
  }
  return found;
}

/** The name an entry's own ids lead to on one side: the party's, its document's, its payment's, or those of the entry it takes back. */
export function namedParty(side: Side, papers: Papers | undefined, entries: readonly Transaction[]): (tx: Transaction) => string {
  const byId = partyTitles((side === 'customer' ? papers?.customers : papers?.vendors) ?? []);
  const index = (list: readonly unknown[] | undefined) => new Map((list as readonly Paper[] | undefined ?? []).map(p => [p.id, p]));
  const sold = index(side === 'customer' ? papers?.invoices : papers?.bills), credited = index(side === 'customer' ? papers?.creditNotes : papers?.vendorCredits);
  const payments = index(papers?.payments);
  const entry = new Map(entries.map(tx => [tx.id, tx]));
  const named = (tx: Transaction, first = true): string => {
    const meta = (tx.metadata ?? {}) as Record<string, unknown>;
    const document = sold.get(text(meta[side === 'customer' ? 'invoiceId' : 'billId'])) ?? credited.get(text(meta[side === 'customer' ? 'creditNoteId' : 'vendorCreditId']));
    const payment = payments.get(text(meta.paymentId));
    const found = byId.get(text(meta[`${side}Id`])) || byId.get(text(document?.[`${side}Id`])) || text(document?.[`${side}Name`]) || byId.get(text(payment?.[`${side}Id`]));
    if (found) return found;
    // what takes an entry back is with the same party
    const original = first ? entry.get(text(meta.reversesTxId)) : undefined;
    return original ? named(original, false) : '';
  };
  return named;
}

/** The name of the customer or supplier of each entry; an entry that names nobody is known by its payee, else by its description. */
export function partyOfEntries(side: Side, papers: Papers | undefined, entries: readonly Transaction[]): (tx: Transaction) => string {
  const people = (side === 'customer' ? papers?.customers : papers?.vendors) ?? [];
  const byName = new Map(people.map(p => [text(p.name).toLowerCase(), text(p.name)]));
  const named = namedParty(side, papers, entries);
  return tx => {
    const written = named(tx) || text(tx.payee) || text(tx.description);
    return byName.get(written.toLowerCase()) ?? written;
  };
}

/** Who an entry is with, whichever side: its customer or supplier, else its payee, else its description. */
export function payeeOfEntries(papers: Papers | undefined, entries: readonly Transaction[]): (tx: Transaction) => string {
  const customer = namedParty('customer', papers, entries), vendor = namedParty('vendor', papers, entries);
  return tx => customer(tx) || vendor(tx) || text(tx.payee) || text(tx.description);
}

/** Who an entry is with when a description is not a party: its customer or supplier, else its payee, else nobody. */
export function realPartyOfEntries(papers: Papers | undefined, entries: readonly Transaction[]): (tx: Transaction) => string {
  const customer = namedParty('customer', papers, entries), vendor = namedParty('vendor', papers, entries);
  return tx => customer(tx) || vendor(tx) || text(tx.payee);
}

/** Entries that were taken back, and the entries that took them back: together they are nothing. */
export function takenBackEntries(entries: readonly Transaction[]): Set<string> {
  const ids = new Set<string>();
  for (const tx of entries) {
    const { reversesTxId, reversedTransactionId, isReversal } = (tx.metadata ?? {}) as Record<string, unknown>;
    const original = reversesTxId || (isReversal && reversedTransactionId);
    if (typeof original === 'string' && original) ids.add(tx.id).add(original);
  }
  return ids;
}

/** An account a purchase lands on: a cost, stock, or another asset that is not money held or owed to the business. */
export function isPurchase(account: ChartAccount | undefined): boolean {
  if (!account) return false;
  if (isCostOfGoods(account) || isExpenseAccount(account)) return true;
  const role = resolveAccountRole(account);
  return role === 'inventory' || (role === 'asset' && !isUndepositedFundsAccount(account) && !isBetweenCompanies(account));
}

/** An account that says what an entry was for: income, or what was bought. The bank or the debt on its other side does not. An unknown account is not ruled out. */
export const saysWhatFor = (account: ChartAccount | undefined): boolean => !account || isPurchase(account) || isRevenueAccount(account);
