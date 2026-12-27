/**
 * The person's screen setup: where each button sits, pinned pages, bookmarks, the dashboard's
 * widgets, which columns show, chart kinds and speed dials. Each piece is kept in this browser's
 * localStorage by its own screen; this module names those keys so the whole setup can be
 *  - reset to the defaults in one step (Settings → Appearance), and
 *  - copied to the person's profile (`user.preferences` → `layoutPreferences`) so it comes back
 *    after signing out, in another browser or on another device.
 *
 * Only setup is copied, never book data: every key here holds an order, a list of page ids, column
 * choices, or what a person saved to look at the books again (a filter with its name). Appearance
 * (font size, theme, density) and that saved work are copied too but are not part of the reset.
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
const OWN_PAGES = ['ledgerflow:own-pages:v1:', 'ledgerflow:own-pages:v2:'] as const;
/** What a person saved under a name of their own, and two small habits; copied since EASE P-15, and kept by a layout reset. */
const SAVED_WORK = ['lf_saved_views_v3:', '["lf_list_filters_v1"', '["lf_report_views_v1"', '["lf_export_templates_v1"', 'lf_compare_layouts:', 'lf_document_more_options:'] as const;
const PAPER_KEY = 'lf_print_paper';
/**
 * Says, per person, that the saved work here (or in a saved copy) is kept together with the profile: only then does
 * a missing entry mean it was deleted. Before that, what each browser has is joined, so nothing saved is lost.
 * In a saved copy it is '1', or the list of the keys that were too large to go along.
 */
const COVERS = 'lf_layout_covers:';
export const coversKey = (uid: string): string => `${COVERS}${uid}:v1`;
/** Families whose key names the person they belong to; another person's are never copied, put back or reset. */
const PERSON_SCOPED = ['ledgerflow:button-order:v1:', 'ledgerflow:bookmarks:v1:', 'lf_dashboard_layout_v1:', '["lf_list_columns_v1"', 'lf_tx_layout_', 'lf_tx_hidden_columns_', 'lf_chart_kind_v1:', '["lf_report_order_v1"', '["lf_report_periods_v1"', PERSONAL_CURRENCY_PREFIX, ...OWN_PAGES, COVERS, ...SAVED_WORK] as const;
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
/** Saved work, which a copy made before EASE P-15 says nothing about. */
export const isSavedWork = (key: string): boolean => key === PAPER_KEY || key.startsWith(COVERS) || OWN_PAGES.some(p => key.startsWith(p)) || SAVED_WORK.some(p => key.startsWith(p));
export function isSyncedKey(key: string): boolean {
  return isLayoutKey(key) || isSavedWork(key) || (APPEARANCE_KEYS as readonly string[]).includes(key) || key === APP_LANGUAGE_KEY || key.startsWith(PERSONAL_CURRENCY_PREFIX) || OWN_PAGES.some(p => key.startsWith(p));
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
  const keys = keysOf(store, k => isSyncedKey(k) && belongsTo(k, uid));
  // should there ever be too many, the setup itself comes before the saved work
  const kept = keys.length <= MAX_LAYOUT_KEYS ? keys : [...keys.filter(k => !isSavedWork(k)), ...keys.filter(isSavedWork).sort((a, b) => Number(b.startsWith(COVERS)) - Number(a.startsWith(COVERS)))].slice(0, MAX_LAYOUT_KEYS).sort((a, b) => a.localeCompare(b));
  for (const key of kept) {
    const value = store.getItem(key);
    if (value !== null && fits(key, value)) values[key] = value;
  }
  // saved work that did not fit is named, so that no other browser takes it for deleted
  const covers = coversKey(uid ?? '');
  if (covers in values) {
    const left = keys.filter(key => isSavedWork(key) && !(key in values));
    const said = left.length ? JSON.stringify(left) : '1';
    if (fits(covers, said)) values[covers] = said; else delete values[covers];
  }
  return values;
}

/** What was saved under a name in two places, joined: the profile's come first, and one with the same id or name counts once. */
export function joinSavedWork(saved: string, here: string): string {
  const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { return null; } };
  const listIn = (value: unknown): { list: unknown[]; put: (list: unknown[]) => unknown } | null => {
    if (Array.isArray(value)) return { list: value, put: list => list };
    if (!value || typeof value !== 'object') return null;
    const found = Object.entries(value).find(([, inner]) => Array.isArray(inner));
    return found ? { list: found[1] as unknown[], put: list => ({ ...value, [found[0]]: list }) } : null;
  };
  const nameOf = (item: unknown): string => { const { id, name } = (item ?? {}) as { id?: unknown; name?: unknown }; return String(id ?? name ?? JSON.stringify(item)); };
  const one = listIn(parse(saved)), two = listIn(parse(here));
  if (!one || !two) return saved;
  const known = new Set(one.list.map(nameOf));
  const more = two.list.filter(item => !known.has(nameOf(item)));
  return more.length ? JSON.stringify(one.put([...one.list, ...more])) : saved;
}

/** Whether the setup here (`now`) was changed after `copy` was saved; a copy from before the saved work was kept says nothing about that work. */
export function editedSince(copy: string, now: Record<string, string>, uid: string): boolean {
  const all = copy.includes(JSON.stringify(coversKey(uid)));
  return JSON.stringify(Object.fromEntries(Object.entries(now).filter(([key]) => all || !isSavedWork(key)))) !== copy;
}

/** The first time only: joins the profile's saved work into what is here, for when the rest of the setup here is newer and stays. */
export function takeSavedWork(values: Record<string, string>, uid: string, store: Store | undefined = browserStore()): void {
  if (!store || store.getItem(coversKey(uid)) !== null) return;
  for (const [key, value] of Object.entries(values)) {
    if (!isSavedWork(key) || !belongsTo(key, uid) || typeof value !== 'string' || key === coversKey(uid)) continue;
    const here = store.getItem(key);
    store.setItem(key, here === null ? value : joinSavedWork(value, here));
  }
}

const keysNamed = (marker: string | undefined): string[] => {
  if (!marker?.startsWith('[')) return [];
  try { const list: unknown = JSON.parse(marker); return Array.isArray(list) ? list.filter((key): key is string => typeof key === 'string') : []; } catch { return []; }
};

/** Puts a saved setup back. Returns true when anything in this browser changed. */
export function applyLayout(values: Record<string, string>, uid?: string, store: Store | undefined = browserStore()): boolean {
  if (!store) return false;
  let changed = false;
  const covers = coversKey(uid ?? '');
  const joined = store.getItem(covers) !== null;
  const tooLarge = new Set(keysNamed(values[covers]));
  // a setup key this browser has but the saved setup does not was reset on another device
  for (const key of keysOf(store, k => isSyncedKey(k) && belongsTo(k, uid))) {
    // a setup saved before the language was part of it says nothing about the language
    if (key === APP_LANGUAGE_KEY || key === covers) continue;
    // nor does a missing saved view mean it was deleted, until both sides kept the saved work together
    if (isSavedWork(key) && (!(joined && covers in values) || tooLarge.has(key))) continue;
    // the live program does not know the new page key: it leaves the key out of the profile, never empty
    if (key.startsWith('ledgerflow:own-pages:v2:')) continue;
    // only an entry the profile could have held is gone because of a reset; a full profile proves nothing
    if (!(key in values) && fits(key, store.getItem(key)) && Object.keys(values).length < MAX_LAYOUT_KEYS) { store.removeItem(key); changed = true; }
  }
  for (const [key, value] of Object.entries(values)) {
    if (!isSyncedKey(key) || !belongsTo(key, uid) || typeof value !== 'string') continue;
    const here = store.getItem(key);
    // what is here was never in the profile when it is too large for it: joined too, not replaced
    const join = here !== null && isSavedWork(key) && (!joined || !fits(key, here));
    const next = key === covers ? '1' : join ? joinSavedWork(value, here) : value;
    if (here !== next) { store.setItem(key, next); changed = true; }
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
