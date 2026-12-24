import { shortcutsWords } from '../locales/areas/shortcuts';
/**
 * Keyboard shortcuts (I-10): one list for the keys App.tsx listens to and the "Keyboard shortcuts"
 * card (press ?, or "Keyboard shortcuts" in the command palette). Keys are written as
 * useKeyboardShortcuts reads them: `mod` is ⌘ on a Mac and Ctrl elsewhere.
 *
 * Keys the browser or the system keeps are not used: ⌘Q quits the browser on a Mac, and ⌘F / ⌘P
 * are the browser's find and print.
 */
export type ShortcutId =
  | 'newInvoice' | 'newBill' | 'newJournalEntry'
  | 'palette' | 'quickEntry' | 'overview' | 'transactions' | 'ledger' | 'reports' | 'export'
  | 'import' | 'theme' | 'focus' | 'diagnostics' | 'architecture' | 'shortcuts' | 'pinPage' | 'listSearch';

export interface Shortcut {
  id: ShortcutId;
  /** the first one is shown; the others work too */
  keys: string[];
  label: string;
}

export const SHORTCUTS: Shortcut[] = [
  { id: 'newInvoice', keys: ['n i'], get label() { return shortcutsWords.t('shortcuts.newInvoice'); } },
  { id: 'newBill', keys: ['n b'], get label() { return shortcutsWords.t('shortcuts.newBill'); } },
  { id: 'newJournalEntry', keys: ['n j'], get label() { return shortcutsWords.t('shortcuts.newJournalEntry'); } },
  { id: 'palette', keys: ['mod+k'], get label() { return shortcutsWords.t('shortcuts.commandPaletteSearchGoAnywhere'); } },
  { id: 'listSearch', keys: ['/', 'shift+/'], get label() { return shortcutsWords.t('shortcuts.searchThisList'); } },
  { id: 'quickEntry', keys: ['mod+shift+e'], get label() { return shortcutsWords.t('shortcuts.quickEntry'); } },
  { id: 'overview', keys: ['mod+1'], get label() { return shortcutsWords.t('shortcuts.overview'); } },
  { id: 'transactions', keys: ['mod+2'], get label() { return shortcutsWords.t('shortcuts.transactions'); } },
  { id: 'ledger', keys: ['mod+3'], get label() { return shortcutsWords.t('shortcuts.ledgerJournal'); } },
  { id: 'reports', keys: ['mod+4'], get label() { return shortcutsWords.t('shortcuts.reports'); } },
  { id: 'export', keys: ['mod+e'], get label() { return shortcutsWords.t('shortcuts.exportTransactions'); } },
  { id: 'import', keys: ['mod+i'], get label() { return shortcutsWords.t('shortcuts.importBankStatement'); } },
  { id: 'theme', keys: ['mod+shift+d'], get label() { return shortcutsWords.t('shortcuts.lightDarkTheme'); } },
  { id: 'focus', keys: ['mod+shift+f'], get label() { return shortcutsWords.t('shortcuts.focusMode'); } },
  { id: 'diagnostics', keys: ['mod+shift+k'], get label() { return shortcutsWords.t('shortcuts.diagnosticConsole'); } },
  { id: 'architecture', keys: ['mod+shift+a'], get label() { return shortcutsWords.t('shortcuts.systemArchitecture'); } },
  { id: 'shortcuts', keys: ['?', 'mod+/'], get label() { return shortcutsWords.t('shortcuts.keyboardShortcuts'); } },
  { id: 'pinPage', keys: ['alt+p'], get label() { return shortcutsWords.t('shortcuts.pinUnpinPagePinnedPages'); } },
];

/** True on a Mac (⌘, ⇧ labels); Ctrl / Shift elsewhere. */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  return /mac|iphone|ipad/i.test(nav.userAgentData?.platform || nav.platform || nav.userAgent || '');
}

/** "mod+shift+e" → "⌘ ⇧ E" on a Mac, "Ctrl + Shift + E" elsewhere. */
export function shortcutLabel(keys: string, mac: boolean): string {
  if (keys.includes(' ')) return keys.split(' ').map(key => shortcutLabel(key, mac)).join(' then ');
  const parts = keys.split('+').map(part => {
    if (part === 'mod') return mac ? '⌘' : 'Ctrl';
    if (part === 'shift') return mac ? '⇧' : 'Shift';
    if (part === 'alt') return mac ? '⌥' : 'Alt';
    return part.length === 1 ? part.toUpperCase() : part;
  });
  return parts.join(mac ? ' ' : ' + ');
}

/** The key map useKeyboardShortcuts takes: every key of every shortcut → its action. */
export function shortcutKeyMap(actions: Record<ShortcutId, () => void>): Record<string, () => void> {
  const map: Record<string, () => void> = {};
  for (const s of SHORTCUTS) for (const key of s.keys) map[key] = actions[s.id];
  return map;
}
