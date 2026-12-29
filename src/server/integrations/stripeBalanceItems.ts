/** Stripe balance-transaction cursor and item building, split from stripeConnectService.ts. */
import { fromStripeAmount } from '../../lib/stripeAmount';
import type { ExternalSyncItem } from './syncEngine';
/**
 * OPEN-027 (#1096): Stripe lists balance transactions newest first. The sync used to page with
 * `starting_after` and keep the oldest id as its cursor, so after the first run every later run asked
 * only for rows older than that one, and no new charge or fee was ever booked.
 *
 * The cursor now holds a floor (`created` in seconds): each run lists everything created at or after
 * it, newest first, paging down with `starting_after`; when the run reaches the end, the floor moves
 * up to the newest row seen. Rows on the floor's own second are listed again and skipped as unchanged
 * (the import is idempotent by id and content). An old cursor (a bare id) starts again from the
 * beginning once, which books whatever the old cursor missed.
 */
export interface StripeSyncCursor {
  v: 2;
  floor: number;
  top: number;
  after: string | null;
  /**
   * M1 (#1372): refunds, Stripe fees and other balance types are booked automatically only from this
   * time (seconds) on. On a connection that synced before they were booked, older ones are listed as
   * exceptions (a retry books one), so a refund someone already entered by hand is not booked twice;
   * a new connection books them all (0).
   */
  wide: number;
}

/** A row Stripe makes visible a little after its `created` time is still listed by the next run. */
export const FLOOR_LOOKBACK_SECONDS = 3600;

export function parseStripeSyncCursor(cursor: string | null, nowSeconds = Math.floor(Date.now() / 1000)): StripeSyncCursor {
  if (cursor && cursor.startsWith('{')) {
    try {
      const parsed = JSON.parse(cursor) as Partial<StripeSyncCursor>;
      if (parsed.v === 2 && Number.isSafeInteger(parsed.floor) && Number.isSafeInteger(parsed.top)) {
        return {
          v: 2,
          floor: parsed.floor as number,
          top: parsed.top as number,
          after: typeof parsed.after === 'string' && parsed.after ? parsed.after : null,
          wide: Number.isSafeInteger(parsed.wide) ? (parsed.wide as number) : nowSeconds,
        };
      }
    } catch { /* an unreadable cursor starts again from the beginning */ }
  }
  // No cursor: a connection's first sync books every type. An old or unreadable cursor: the sync
  // already ran, so the newly booked types start now.
  return { v: 2, floor: 0, top: 0, after: null, wide: cursor ? nowSeconds : 0 };
}

/** H2 (#1372): why a Stripe amount in `currency` cannot be booked in these books, or null when it can. */
export function currencyRefusal(currency: string, bookCurrency: string | undefined, what: string): ExternalSyncItem['refusal'] | null {
  if (!bookCurrency) {
    const detail = `${what} is in ${currency || 'no currency'}, and the workspace has no currency set.`;
    return { reasonCode: 'CURRENCY_MISMATCH', detail, message: `${detail} Set the workspace currency, then retry this item.` };
  }
  if (!currency) {
    const detail = `${what} has no currency.`;
    return { reasonCode: 'CURRENCY_MISMATCH', detail, message: `${detail} It is not booked.` };
  }
  if (currency !== bookCurrency) {
    const detail = `${what} is in ${currency}, but the books are in ${bookCurrency}.`;
    return {
      reasonCode: 'CURRENCY_MISMATCH',
      detail,
      message: `${detail} It is not booked at 1:1; record it by hand at the rate used, then mark this item ignored.`,
    };
  }
  return null;
}

/** Why an amount in a currency whose units at Stripe are not known is not booked. */
export function unknownUnits(what: string, currency: string): NonNullable<ExternalSyncItem['refusal']> {
  return { reasonCode: 'VALIDATION_REFUSED', message: `${what} is in ${currency}, and how Stripe counts ${currency} is not known here. Record it by hand against the Stripe clearing account, then mark this item resolved.` };
}

interface StripeBalanceRow {
  id: string;
  amount: number;
  fee: number;
  net: number;
  currency: string;
  created: number;
  type: string;
  status?: string | null;
  description?: string | null;
  /** set once the amounts are in the books' units (inBookUnits); without it they are as Stripe sent them */
  units?: 'book';
}

/**
 * A row with its amounts in the units the books count its currency in (Stripe counts forints in hundredths). The net is
 * worked out from the other two, so the entry still balances when a fee was a part of a forint. A currency whose units
 * at Stripe are not known stays as it is, and is listed for a person instead of being booked.
 */
export function inBookUnits<T extends StripeBalanceRow>(row: T): T {
  if (row.units === 'book') return row;
  const amount = fromStripeAmount(row.amount, row.currency), fee = fromStripeAmount(row.fee, row.currency);
  return amount === null || fee === null ? row : { ...row, amount, fee, net: amount - fee, units: 'book' };
}

/** Balance types that are payouts: booked from the payout webhooks, not from the balance list. */
export const PAYOUT_BALANCE_TYPES = new Set(['payout', 'payout_cancel', 'payout_failure', 'payout_minimum_balance_hold', 'payout_minimum_balance_release']);
/** Sales and their refunds go against revenue (a refund as a reduction); Stripe's own fees to the fee account. */
const SALE_BALANCE_TYPES = new Set(['charge', 'payment', 'refund', 'payment_refund']);
const FEE_BALANCE_TYPES = new Set(['stripe_fee', 'tax_fee', 'application_fee', 'application_fee_refund']);

function balanceKind(type: string): 'sale' | 'fee' | 'other' {
  if (SALE_BALANCE_TYPES.has(type)) return 'sale';
  if (FEE_BALANCE_TYPES.has(type)) return 'fee';
  return 'other';
}

/**
 * The journal entry for one Stripe balance transaction. The diagnostic payload keeps every field the
 * entry is built from (`kind: 'stripe_balance_transaction'`), so a row quarantined for its currency
 * can be rebuilt on retry once the books can take it (#1372 H2, audit B1).
 */
export function buildBalanceTransactionItem(
  workspaceId: string,
  btxn: StripeBalanceRow,
  accounts: { cashAccountId: string; revenueAccountId: string; feeAccountId: string },
  bookCurrency: string | undefined,
): ExternalSyncItem {
  const { cashAccountId, revenueAccountId, feeAccountId } = accounts;
  const dateIso = new Date(btxn.created * 1000).toISOString().slice(0, 10);
  const currency = btxn.currency.toUpperCase();
  const description = btxn.description?.trim() || `Stripe ${btxn.type} ${btxn.id}`;
  const what = `Stripe ${btxn.type} ${btxn.id}`;
  const kind = balanceKind(btxn.type);
  // M1 (#1372): a balance type this sync cannot place is listed for a person instead of being skipped,
  // so the clearing account's difference from the payouts can be explained.
  const refusal = currencyRefusal(currency, bookCurrency, what)
    ?? (btxn.units !== 'book' ? unknownUnits(what, currency) : null)
    ?? (kind === 'other'
      ? { reasonCode: 'VALIDATION_REFUSED' as const, message: `${what} is not booked automatically: record it by hand against the Stripe clearing account, then mark this item resolved.` }
      : kind === 'fee' && !feeAccountId
        ? { reasonCode: 'UNMAPPED_ACCOUNT' as const, message: `${what} is a Stripe fee, and the connection has no fee account: set one, then retry this item.` }
        : null);
  const lines = kind === 'fee'
    ? [
        { accountId: cashAccountId, amountCents: btxn.net, description },
        { accountId: feeAccountId, amountCents: -btxn.net, description },
      ]
    : btxn.fee !== 0 && feeAccountId
      ? [
          { accountId: cashAccountId, amountCents: btxn.net, description },
          { accountId: feeAccountId, amountCents: btxn.fee, description: `Stripe fee (${btxn.id})` },
          { accountId: revenueAccountId, amountCents: -btxn.amount, description },
        ]
      : [
          { accountId: cashAccountId, amountCents: btxn.net, description },
          { accountId: revenueAccountId, amountCents: -btxn.net, description },
        ];
  return {
    entityType: 'transaction',
    externalId: btxn.id,
    externalVersion: btxn.status ?? 'available',
    commandName: 'journal.create',
    input: {
      transaction: {
        workspaceId,
        date: dateIso,
        description,
        currency,
        totalAmountCents: Math.abs(btxn.amount),
        status: 'completed',
        type: 'actual',
        lines,
      },
    },
    diagnosticPayload: {
      kind: 'stripe_balance_transaction',
      id: btxn.id,
      type: btxn.type,
      currency,
      amount: btxn.amount,
      fee: btxn.fee,
      net: btxn.net,
      ...(btxn.units ? { units: btxn.units } : {}),
      created: btxn.created,
      status: btxn.status ?? null,
      description: btxn.description ?? null,
    },
    ...(refusal ? { refusal } : {}),
  };
}

/** A saved balance-transaction payload as the row it came from, in the books' units, or null when it is not one. */
export function buildPayoutSyncItem(opts: {
  workspaceId: string;
  payoutId: string;
  amountCents: number;
  currency: string;
  dateIso: string;
  description: string;
  clearingAccountId: string;
  payoutBankAccountId: string;
}): ExternalSyncItem {
  const { workspaceId, payoutId, amountCents, currency, dateIso, description, clearingAccountId, payoutBankAccountId } = opts;
  return {
    entityType: 'transaction',
    externalId: payoutId,
    externalVersion: 'paid',
    commandName: 'journal.create',
    input: {
      transaction: {
        workspaceId,
        date: dateIso,
        description,
        currency,
        totalAmountCents: amountCents,
        status: 'completed',
        type: 'actual',
        lines: [
          { accountId: payoutBankAccountId, amountCents, description },
          { accountId: clearingAccountId, amountCents: -amountCents, description },
        ],
      },
    },
    diagnosticPayload: {
      kind: 'stripe_payout',
      payoutId,
      amountCents,
      amount: amountCents,
      currency,
      date: dateIso,
      description,
    },
  };
}

export function balanceRowFromSaved(saved: Record<string, unknown>, externalId: string): StripeBalanceRow | null {
  const int = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
  const amount = int(saved.amount);
  const fee = int(saved.fee);
  const net = int(saved.net);
  const created = int(saved.created);
  const type = typeof saved.type === 'string' ? saved.type : '';
  const currency = typeof saved.currency === 'string' ? saved.currency.trim() : '';
  if (saved.id !== externalId || amount === null || fee === null || net === null || created === null) return null;
  if (!type || PAYOUT_BALANCE_TYPES.has(type) || amount === 0 || net !== amount - fee) return null;
  return inBookUnits({
    id: externalId,
    amount,
    fee,
    net,
    currency,
    created,
    type,
    status: typeof saved.status === 'string' ? saved.status : null,
    description: typeof saved.description === 'string' ? saved.description : null,
    ...(saved.units === 'book' ? { units: 'book' as const } : {}),
  });
}
