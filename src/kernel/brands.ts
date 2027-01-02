/**
 * Shared branded primitives for the permission redesign (spec section 5).
 *
 * Brands vanish at run time, so they cost nothing. They keep a workspace id, a record id and a
 * whole minor-unit amount apart at compile time. This module is pure: no I/O, no wall clock.
 */
import { convertMinorUnits } from '../lib/currencyMinorUnits';

declare const workspaceBrand: unique symbol;
declare const recordBrand: unique symbol;
declare const minorBrand: unique symbol;
declare const rateBrand: unique symbol;

/** A workspace id. Only a workspace-scoped reader or parseIdIn may tie a record id to one. */
export type WorkspaceId = string & { readonly [workspaceBrand]: 'WorkspaceId' };

/** A record id tied to its table and the workspace decide() allowed. */
export type RecordId<T extends string, W extends WorkspaceId = WorkspaceId> = string & {
  readonly [recordBrand]: T;
  readonly workspace: W;
};

/** A whole amount in the minor units of currency C. */
export type Minor<C extends string = string> = number & { readonly [minorBrand]: C };

/** An exchange rate from currency F to currency T. */
export type Rate<F extends string = string, T extends string = string> = number & {
  readonly [rateBrand]: `${F}->${T}`;
};

/** Make a workspace id from a non-empty string. */
export function workspaceIdOf(raw: string): WorkspaceId {
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error('A workspace id must be a non-empty string');
  return raw as WorkspaceId;
}

/**
 * Make a record id only after checking that the stored row belongs to the allowed workspace.
 * Another workspace's id therefore cannot be used as a record id of this workspace.
 */
export function parseIdIn<T extends string, W extends WorkspaceId>(
  workspace: W,
  table: T,
  raw: string,
  storedWorkspace: string | null | undefined,
): RecordId<T, W> {
  if (typeof raw !== 'string' || raw === '') throw new Error(`A ${table} record id must be a non-empty string`);
  if (storedWorkspace !== workspace) {
    throw new Error(`Record ${raw} of ${table} is not in the allowed workspace`);
  }
  return raw as RecordId<T, W>;
}

/** Make a safe integer amount in whole minor units of currency C. */
export function minor<C extends string>(amount: number, currency: C): Minor<C> {
  if (!Number.isSafeInteger(amount)) {
    throw new Error(`Amount must be a safe whole number in minor units of ${currency}`);
  }
  return amount as Minor<C>;
}

/** Add two amounts of the same currency. A currency mismatch is a programming error. */
export function addMinor<C extends string>(a: Minor<C>, b: Minor<C>, currency?: C): Minor<C> {
  if (currency !== undefined && !sameCurrency(currency, currency)) throw new Error('Currency mismatch');
  return minor(a + b, (currency ?? '') as C);
}

/** Compare two currency codes at run time. */
export function sameCurrency(a: string, b: string): boolean {
  return a === b;
}

/**
 * Convert an amount with one rate. The result is rounded to a whole minor unit and checked.
 * The caller supplies the source and target currency codes at run time: the brand is compile-time
 * only, and the currencies may have different minor-unit precision (JPY 0, USD 2, KWD 3).
 */
export function convert<F extends string, T extends string>(
  a: Minor<F>,
  rate: Rate<F, T>,
  from: F,
  to: T,
): Minor<T> {
  if (!Number.isFinite(rate) || rate <= 0) throw new Error('An exchange rate must be positive and finite');
  const converted = convertMinorUnits(a, rate, from, to);
  if (!Number.isSafeInteger(converted)) throw new Error('Converted amount is outside safe integer range');
  return converted as Minor<T>;
}
