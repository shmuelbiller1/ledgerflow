/**
 * The sales area's browser-safe entry: what other areas and screens may use of the sales rules.
 * Pure rules only — no I/O, no database, no wall clock.
 */
export { heldBackCents, heldBackDay, keptBackCents, HELD_BACK_DAY } from './domain/heldBack';
export type { HeldBackDocument, HeldBackState, HeldBackRow } from './domain/heldBack';
export { SALES_AUTHZ_ACTIONS } from './domain/actions';
