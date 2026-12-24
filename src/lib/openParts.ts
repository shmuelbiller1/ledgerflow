/**
 * HARD-10: the one calculation of what a settlement takes off an invoice, a bill or a credit.
 *
 * What is open is a list of parts: one for each label (branch, project…) and account the document's own entry put it on.
 * Each part has two amounts: `cents` in the document's currency, and `base`, what the books hold for it in theirs. Every
 * settlement (payment, advance, credit, refund, write-off) takes from that list with `takeParts`, posts exactly what it
 * took and keeps it on its row, so the next one starts from what is really left.
 *
 * The rule that keeps the books clean: whoever takes the last of a part takes all of its `base`. Amounts converted one by
 * one can add up to a cent more or less than the whole; that cent is the settlement's rounding difference, never
 * something left open.
 *
 * A label that only got the discount of a document (a line below zero) has a part below zero: it owes less than nothing.
 * What is taken of it is below zero too, and whoever takes the last of the document takes that as well.
 */
import { allocateCents, labelKey, shareOverLines } from '../kernel/templates/TransactionTemplates';

export type LabelShare = { cents: number; dimensions?: Record<string, string> };

export interface OpenPart extends LabelShare {
  /** what the books hold for `cents`, in the books' minor units */
  base: number;
  /** the account it stands on; none when no entry says so */
  accountId?: string;
  /** kept back until the end of the work (retainage): settled only after everything else is */
  kept?: true;
}

const sum = <T,>(list: readonly T[], of: (item: T) => number) => list.reduce((total, item) => total + of(item), 0);
export const centsOf = (parts: readonly LabelShare[]) => sum(parts, p => p.cents);
export const baseOf = (parts: readonly { base: number }[]) => sum(parts, p => p.base);

/** The entry with its total read from its own lines: a label below zero (a discount) makes the debits more than the amount paid. */
export const withTotal = <T extends { lines: readonly { amountCents: number }[] }>(entry: T) => ({ ...entry, totalAmountCents: sum(entry.lines, l => Math.max(0, l.amountCents)) });

type AmountLines = readonly { accountId: string; amountCents: number }[];
/** Entries that settle something: what a person calls their amount is what was paid, not the debits of the lines. */
const SETTLES = new Set(['payment-posting', 'payment-application', 'credit-refund', 'invoice-bad-debt-writeoff']);
export const settles = (entry: { metadata?: object | null }) => SETTLES.has(String((entry.metadata as { type?: unknown } | null | undefined)?.type));

/**
 * What an entry moved between accounts, each account counted once whatever its labels: the amount paid, for a payment or
 * a refund. The entry's total is the debits of its lines, which is more when a branch stands below zero (its lines on the
 * bank and the receivables are then the other way round). Read an amount paid here, never from the total.
 */
export function amountMoved(entry: { totalAmountCents?: number; lines?: AmountLines | null }, total?: number): number {
  const lines = entry.lines || [];
  const accounts = new Map<string, number>();
  for (const l of lines) accounts.set(l.accountId, (accounts.get(l.accountId) ?? 0) + l.amountCents);
  const debits = sum(lines, l => Math.max(0, l.amountCents)), once = sum([...accounts.values()], cents => Math.max(0, cents));
  return (total ?? (Math.abs(Number(entry.totalAmountCents) || 0) || debits)) - (debits - once);
}

const sameLabels = (a: LabelShare, b: LabelShare) => labelKey(a.dimensions) === labelKey(b.dimensions);
const keyOf = (p: OpenPart) => `${p.kept ? 'kept' : ''}|${p.accountId || ''}|${labelKey(p.dimensions)}`;

/** One part for each label and account. */
export function mergedParts(parts: readonly OpenPart[]): OpenPart[] {
  const found = new Map<string, OpenPart>();
  for (const part of parts) {
    const at = found.get(keyOf(part));
    if (at) { at.cents += part.cents; at.base += part.base; } else found.set(keyOf(part), { ...part });
  }
  return [...found.values()];
}

/** How many cents each part gives: what is kept back last, the labels in `prefer` first, the rest by what each has open. */
function centsTaken(open: readonly OpenPart[], cents: number, prefer: readonly LabelShare[]): number[] {
  const left = open.map(p => p.cents);
  let rest = cents;
  const net = (from: number[]) => sum(from, i => left[i]);
  const take = (from: number[], amount: number) => {
    if (!amount || !from.length) return;
    shareOverLines(Math.abs(amount), from.map(i => Math.abs(left[i]))).forEach((part, n) => { left[from[n]] -= Math.sign(amount) * part; });
    rest -= amount;
  };
  for (const kept of [false, true]) {
    const here = open.flatMap((p, i) => (Boolean(p.kept) === kept ? [i] : []));
    if (rest <= 0 || net(here) <= 0) continue;
    // all that is open here: every part whole, also the ones below zero
    if (rest >= net(here)) { rest -= net(here); here.forEach(i => { left[i] = 0; }); continue; }
    const wanted = prefer.some(s => s.cents > 0) ? shareOverLines(rest, prefer.map(s => s.cents)) : [];
    const own = (share: LabelShare, sign: number) => here.filter(i => sameLabels(open[i], share) && Math.sign(left[i]) === sign);
    // the ones below zero first: they make room for as much of the others
    prefer.forEach((share, n) => { if (wanted[n] < 0) take(own(share, -1), Math.max(wanted[n], net(own(share, -1)))); });
    prefer.forEach((share, n) => { if (wanted[n] > 0) take(own(share, 1), Math.min(wanted[n], rest, net(own(share, 1)))); });
    const others = shareOverLines(rest, here.map(i => left[i]));
    if (rest > 0) here.forEach((i, n) => { left[i] -= others[n]; });
    rest = 0;
  }
  return open.map((p, i) => p.cents - left[i]);
}

/**
 * Takes `cents` (at most what is open) off the parts. `base`: what that amount is in the books' currency at the
 * document's rate. A part that is taken whole gives everything the books hold for it; the others share what remains of
 * `base`. So the total taken can differ from `base` by a cent or two: the rounding difference of this settlement.
 * `prefer`: labels to take first, by weight (a credit clears its own branch before another).
 */
export function takeParts(open: readonly OpenPart[], cents: number, base: number, prefer: readonly LabelShare[] = []): { taken: OpenPart[]; left: OpenPart[] } {
  const amounts = centsTaken(open, cents, prefer);
  const whole = (i: number) => amounts[i] === open[i].cents;
  const shared = open.flatMap((_, i) => (amounts[i] !== 0 && !whole(i) ? [i] : []));
  const rest = base - sum(open.filter((_, i) => amounts[i] !== 0 && whole(i)), p => p.base);
  const byItself = shared.some(i => open[i].cents < 0) || rest < 0;
  const parts = new Map(byItself ? shared.map(i => [i, Math.round(open[i].base * amounts[i] / open[i].cents)])
    : shared.length ? allocateCents(rest, shared.map(i => amounts[i])).map((part, n) => [shared[n], part]) : []);
  const taken: OpenPart[] = [], left: OpenPart[] = [];
  open.forEach((part, i) => {
    if (!amounts[i]) { left.push({ ...part }); return; }
    // never more than the books hold for it: many tiny parts of a yen amount would otherwise overdraw it
    const itsBase = whole(i) ? part.base : part.cents < 0 ? Math.max(parts.get(i)!, part.base) : Math.min(parts.get(i)!, part.base);
    taken.push({ ...part, cents: amounts[i], base: itsBase });
    if (!whole(i)) left.push({ ...part, cents: part.cents - amounts[i], base: part.base - itsBase });
  });
  return { taken, left };
}

/** Takes off what an earlier settlement's row says it took. What no longer matches a part comes off the others. */
export function takeRecorded(open: readonly OpenPart[], taken: readonly OpenPart[]): OpenPart[] {
  let left = open.map(p => ({ ...p }));
  for (const part of taken) {
    const at = left.find(p => keyOf(p) === keyOf(part)) ?? left.find(p => sameLabels(p, part) && Boolean(p.kept) === Boolean(part.kept));
    const here = at && Math.sign(at.cents) === Math.sign(part.cents) ? at.cents : 0;
    const cents = Math.sign(part.cents) * Math.min(Math.abs(part.cents), Math.abs(here));
    const all = cents === part.cents;
    const base = all ? part.base : Math.round(part.base * cents / part.cents);
    if (at) { at.cents -= cents; at.base -= base; }
    if (!all && part.cents > 0) left = takeParts(left, Math.min(part.cents - cents, centsOf(left)), part.base - base, [part]).left;
  }
  return left.filter(p => p.cents !== 0 || p.base !== 0);
}

/** The same parts holding another total in the books' currency, shared by their amounts. */
export function withBase(parts: readonly OpenPart[], base: number): OpenPart[] {
  return shareOverLines(base, parts.map(p => p.cents)).map((share, i) => ({ ...parts[i], base: share }));
}

/** The parts as they are kept on a settlement's row; nothing when there is one plain part, which its totals already say. */
export function partsToKeep(parts: readonly OpenPart[]): OpenPart[] | undefined {
  return parts.length > 1 || parts.some(p => p.dimensions || p.kept) ? parts.map(p => ({ ...p })) : undefined;
}
