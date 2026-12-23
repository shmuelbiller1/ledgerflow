import { allocateCents } from '../../lib/Allocation';
import { labelKey } from '../../kernel/templates/TransactionTemplates';
import type { ChartAccount, TransactionLine } from '../../types';
import { lineAccounts } from './postingCore';

type Account = { id: string; name: string };

/** Part of an amount, with the labels (branch, project…) and the account of the document line it belongs to. */
export interface LabelShare { cents: number; dimensions?: Record<string, string>; account?: Account }

type DocumentLine = { amountCents?: number; dimensions?: Record<string, string>; account?: Account };

/** A document line's labels without empty ones, as posting keeps them; undefined when it has none. */
export function lineLabels(line: { dimensions?: Record<string, string> } | undefined): Record<string, string> | undefined {
  const labels = Object.entries(line?.dimensions || {}).filter(([k, v]) => k && typeof v === 'string' && v.trim() !== '').map(([k, v]) => [k, v.trim()]);
  return labels.length ? Object.fromEntries(labels) : undefined;
}

/** The account chosen on a document line (by id, or by name for lines typed by hand), when it is one the credit can take back from. */
export function accountOf(line: { accountId?: string }, accounts: ChartAccount[], usable: (a: ChartAccount) => boolean): Account | undefined {
  const [found] = lineAccounts([line], accounts, { id: '', name: '' }, usable) || [];
  return found?.account.id ? found.account : undefined;
}

/** `cents` shared over document lines in proportion to their amounts, each share with its line's labels and account. */
export function sharesOver(lines: DocumentLine[] | undefined, cents: number): LabelShare[] {
  const weights = (lines || []).map(l => Math.max(0, Number(l.amountCents) || 0));
  if (!weights.some(w => w > 0)) return [{ cents }];
  return allocateCents(cents, weights).map((part, i) => ({ cents: part, dimensions: lineLabels(lines![i]), account: lines![i].account }));
}

/** `cents` shared over the labels the way `shares` are (another line of the entry, so not their accounts). */
export function sharesLike(shares: LabelShare[], cents: number, undoing: 1 | -1 = 1): LabelShare[] {
  // a cent that cannot be shared falls differently for a debit than for a credit: what undoes a credit is shared as one
  if (undoing === -1) return sharesLike(shares, -cents).map(s => ({ ...s, cents: 0 - s.cents }));
  return sharesOver(shares.map(s => ({ amountCents: s.cents, dimensions: s.dimensions })), cents);
}

/**
 * What a credit of the whole invoice takes back, exactly as the invoice's own entry shared it: a discount, a foreign
 * currency or tax can leave an odd cent with any branch, and working the shares out again can give it to another one.
 * Undefined when the credit is not for all of it, or the entry cannot say.
 */
export function wholeInvoice(entry: { lines: TransactionLine[] } | undefined, accounts: ChartAccount[], taxAccountId: string | undefined, credit: { net: number; tax: number }, invoiced: DocumentLine[]): { net: LabelShare[]; tax: LabelShare[] } | undefined {
  if (!entry) return undefined;
  const receivables = new Set(accounts.filter(a => a.type === 'asset').map(a => a.id));
  const byLabel = (lines: TransactionLine[]) => {
    const at = new Map<string, LabelShare>();
    for (const line of lines) {
      const labels = lineLabels(line);
      const key = labelKey(labels);
      at.set(key, { cents: (at.get(key)?.cents || 0) - line.amountCents, ...(labels ? { dimensions: labels } : {}) });
    }
    return [...at.values()].filter(s => s.cents !== 0);
  };
  const tax = byLabel(entry.lines.filter(l => l.accountId === taxAccountId));
  const net = byLabel(entry.lines.filter(l => l.accountId !== taxAccountId && !receivables.has(l.accountId)));
  const total = (shares: LabelShare[]) => shares.reduce((sum, s) => sum + s.cents, 0);
  if (total(net) !== credit.net || total(tax) !== credit.tax || [...net, ...tax].some(s => s.cents < 0)) return undefined;
  const linesOf = net.map(share => invoiced.filter(l => labelKey(lineLabels(l)) === labelKey(share.dimensions) && Number(l.amountCents) > 0));
  if (linesOf.some(lines => lines.length === 0)) return undefined;
  return { net: net.flatMap((share, i) => sharesOver(linesOf[i], share.cents)), tax };
}

export interface CreditLine {
  /** where the parts that name no account of their own go */
  account: Account;
  description: string;
  /** what the line posts, debit positive, in parts by label */
  shares: LabelShare[];
  more?: Partial<TransactionLine>;
}

/**
 * The lines of a credit's entry: each line's parts added up per set of labels, and the receivable (or payable) line
 * taking, per set of labels, whatever makes that slice balance. So a branch that a credit belongs to gets both sides
 * of it, as it got both sides of the invoice; a credit with no labels posts one line per account, as before.
 */
export function creditEntryLines(lines: CreditLine[], control: Pick<CreditLine, 'account' | 'description'> & { first?: boolean }): TransactionLine[] {
  const owed = new Map<string, LabelShare>();
  const add = (map: Map<string, LabelShare>, share: LabelShare, sign: 1 | -1) => {
    const labels = labelKey(share.dimensions);
    const key = `${share.account?.id || ''}|${labels}`;
    const at = map.get(key) || { cents: 0, ...(labels ? { dimensions: share.dimensions } : {}), ...(share.account ? { account: share.account } : {}) };
    map.set(key, { ...at, cents: at.cents + sign * share.cents });
  };
  const post = (line: Omit<CreditLine, 'shares'>, parts: Map<string, LabelShare>) => [...parts.values()].filter(p => p.cents !== 0).map(p => ({
    accountId: (p.account || line.account).id, accountName: (p.account || line.account).name, amountCents: p.cents, debitCents: Math.max(0, p.cents), creditCents: Math.max(0, -p.cents),
    description: line.description, ...line.more, ...(p.dimensions ? { dimensions: { ...p.dimensions } } : {}),
  }) as TransactionLine);
  const posted = lines.flatMap(line => {
    const parts = new Map<string, LabelShare>();
    for (const share of line.shares) { add(parts, share, 1); add(owed, { ...share, account: undefined }, -1); }
    return post(line, parts);
  });
  const settled = post({ account: control.account, description: control.description }, owed);
  return control.first ? [...settled, ...posted] : [...posted, ...settled];
}
