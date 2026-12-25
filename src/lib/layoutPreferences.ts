/**
 * The person's screen setup: where each button sits, pinned pages, bookmarks, the dashboard's
 * widgets, which columns show, chart kinds and speed dials. Each piece is kept in this browser's
 * localStorage by its own screen; this module names those keys so the whole setup can be
 *  - reset to the defaults in one step (Settings → Appearance), and
 *  - copied to the person's profile (`user.preferences` → `layoutPreferences`) so it comes back
 *    after signing out, in another browser or on another device.
 *
 * Only setup is copied, never book data: every key here holds an order, a list of page ids or
 * column choices. Appearance (font size, theme, density) is copied too but is not part of the reset.
 */

/** Keys that hold where things are; the reset removes these. */
const LAYOUT_PREFIXES = [
  'ledgerflow:button-order:v1:',
  'ledgerflow:bookmarks:v1:',
  'lf_dashboard_layout_v1:',
  'lf_columns',
  '["lf_list_columns_v1"',
  'lf_tx_layout_',
  'lf_tx_hidden_columns_',
  'lf_chart_kind_v1:',
  'lf_hidden_tabs',
  '["lf_report_order_v1"',
  '["lf_report_periods_v1"',
] as const;
const LAYOUT_KEYS = ['lf_speed_dials', 'ledgerflow_speed_dial_tools', 'lf_flo_launcher_v1'] as const;
/** "My usual currency" (personalCurrency.ts): copied to the profile like the setup, but kept by a layout reset. */
export const PERSONAL_CURRENCY_PREFIX = 'lf_currency_default_v1:';
/** Pages a person put together (ownPages.ts): theirs, so a layout reset leaves them. */
const OWN_PAGES = 'ledgerflow:own-pages:v1:';
/** Families whose key names the person they belong to; another person's are never copied, put back or reset. */
const PERSON_SCOPED = ['ledgerflow:button-order:v1:', 'ledgerflow:bookmarks:v1:', 'lf_dashboard_layout_v1:', '["lf_list_columns_v1"', 'lf_tx_layout_', 'lf_tx_hidden_columns_', 'lf_chart_kind_v1:', '["lf_report_order_v1"', '["lf_report_periods_v1"', PERSONAL_CURRENCY_PREFIX, OWN_PAGES] as const;
// Pinned pages are not here: they already follow the person through report preferences
// (useReportPreferencesSync), and the reset clears them there.

/** How the screen looks; copied to the profile but kept by the reset. */
const APPEARANCE_KEYS = [
  'lf_font_size_scale', 'lf_font_size_preset', 'lf_font_family', 'lf_row_density', 'lf_accent_color',
  'lf_high_contrast', 'lf_reduce_motion', 'lf_theme', 'lf_date_format', 'lf_number_decimals', 'lf_default_landing',
] as const;
/** The language of the app. It follows the person like the rest, and is how the server knows which language to email them in. */
export const APP_LANGUAGE_KEY = 'lf_language';

export const MAX_LAYOUT_KEYS = 300;
export const MAX_LAYOUT_VALUE = 20_000;
export const MAX_LAYOUT_KEY = 1_000;
/** Whether an entry fits what the profile keeps; one that does not is never copied, and so never treated as reset */
const fits = (key: string, value: string | null) => value !== null && key.length <= MAX_LAYOUT_KEY && value.length <= MAX_LAYOUT_VALUE;

export function isLayoutKey(key: string): boolean {
  return (LAYOUT_KEYS as readonly string[]).includes(key) || LAYOUT_PREFIXES.some(p => key.startsWith(p));
}
export function isSyncedKey(key: string): boolean {
  return isLayoutKey(key) || (APPEARANCE_KEYS as readonly string[]).includes(key) || key === APP_LANGUAGE_KEY || key.startsWith(PERSONAL_CURRENCY_PREFIX) || key.startsWith(OWN_PAGES);
}
/** A person-scoped key belongs to `uid` only when it names them; unscoped keys are this browser's. */
export function belongsTo(key: string, uid: string | undefined): boolean {
  if (!PERSON_SCOPED.some(p => key.startsWith(p))) return true;
  return Boolean(uid) && (key.includes(JSON.stringify(uid)) || key.includes(JSON.stringify(JSON.stringify(uid)).slice(1, -1)) || key.includes(`:${uid}:`) || key.endsWith(`_${uid}`));
}

type Store = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;
const browserStore = (): Store | undefined => { try { return typeof localStorage === 'undefined' ? undefined : localStorage; } catch { return undefined; } };

function keysOf(store: Store, match: (key: string) => boolean): string[] {
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k !== null && match(k)) keys.push(k); }
  return keys.sort((a, b) => a.localeCompare(b));
}

/** The setup kept in this browser, as the profile stores it (too-large values are left out); null when storage cannot be read. */
export function snapshotLayout(uid?: string, store: Store | undefined = browserStore()): Record<string, string> | null {
  if (!store) return null;
  try { void store.length; } catch { return null; }
  const values: Record<string, string> = {};
  for (const key of keysOf(store, k => isSyncedKey(k) && belongsTo(k, uid)).slice(0, MAX_LAYOUT_KEYS)) {
    const value = store.getItem(key);
    if (value !== null && fits(key, value)) values[key] = value;
  }
  return values;
}

/** Puts a saved setup back. Returns true when anything in this browser changed. */
export function applyLayout(values: Record<string, string>, uid?: string, store: Store | undefined = browserStore()): boolean {
  if (!store) return false;
  let changed = false;
  // a setup key this browser has but the saved setup does not was reset on another device
  for (const key of keysOf(store, k => isSyncedKey(k) && belongsTo(k, uid))) {
    // a setup saved before the language was part of it says nothing about the language
    if (key === APP_LANGUAGE_KEY) continue;
    // only an entry the profile could have held is gone because of a reset; a full profile proves nothing
    if (!(key in values) && fits(key, store.getItem(key)) && Object.keys(values).length < MAX_LAYOUT_KEYS) { store.removeItem(key); changed = true; }
  }
  for (const [key, value] of Object.entries(values)) {
    if (!isSyncedKey(key) || !belongsTo(key, uid) || typeof value !== 'string') continue;
    if (store.getItem(key) !== value) { store.setItem(key, value); changed = true; }
  }
  return changed;
}

/** Removes every layout choice in this browser, so each screen falls back to its default. */
export function resetLayout(uid?: string, store: Store | undefined = browserStore()): number {
  if (!store) return 0;
  const keys = keysOf(store, k => isLayoutKey(k) && belongsTo(k, uid));
  for (const key of keys) store.removeItem(key);
  return keys.length;
}
