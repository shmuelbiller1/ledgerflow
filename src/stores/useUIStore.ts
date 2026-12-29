import { parsePinned, togglePinned, type PinnedPage } from '../lib/pinnedPages';
import {
  MAX_RECENT_REPORTS,
  normalizeRecentReports,
  parseRecentReports,
  RECENT_REPORTS_KEY,
  type ReportPreferencesSyncStatus,
} from '../lib/reportPreferences';
import { create } from 'zustand';
import { isLanguage, type Language } from '../locales/config';
import type { AppTab, FilterCriteria } from '../types';
import { parseRecordHash, recordHash, newRecordHash, NEW_RECORD_TABS } from '../lib/recordLinks';
import { setDateDisplayFormat } from '../lib/utils';
import { confirmUnsavedLeave } from '../hooks/useDialog';
import type { NewRecordType, RecordRef } from '../lib/recordLinks';

/** A file being read into transactions (shown above the transaction list). */
export interface ParsingItem { id: string; name: string; status: 'uploading' | 'parsing' | 'done' | 'error'; idempotencyKey?: string }

/** A saved display choice, or the default when it is missing, unknown or storage is blocked. */
function storedChoice<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const value = localStorage.getItem(key);
    return allowed.includes(value as T) ? (value as T) : fallback;
  } catch {
    return fallback;
  }
}

export const SIDEBAR_OPEN_KEY = 'lf_sidebar_open';

/** The saved desktop menu choice, or open when it is missing or storage is blocked. */
export function storedSidebarOpen(): boolean {
  try {
    const value = typeof localStorage !== 'undefined' ? localStorage.getItem(SIDEBAR_OPEN_KEY) : null;
    return value === null ? true : value !== 'false';
  } catch {
    return true;
  }
}

/** The saved app language, or English when it is missing or not a language the app knows. */
function storedLanguage(): Language {
  try {
    const value = localStorage.getItem('lf_language');
    return isLanguage(value) ? value : 'en';
  } catch {
    return 'en';
  }
}

/** The tabs a workspace hides from the sidebar (Settings → Blueprint), saved per workspace. */
function storedHiddenTabs(workspaceId: string | null | undefined): string[] {
  try {
    const key = workspaceId ? `lf_hidden_tabs_${workspaceId}` : 'lf_hidden_tabs';
    let saved = localStorage.getItem(key);
    if (!saved && workspaceId) saved = localStorage.getItem('lf_hidden_tabs');
    const parsed: unknown = saved ? JSON.parse(saved) : [];
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === 'string') : [];
  } catch {
    return [];
  }
}

const initialHash = typeof window !== 'undefined' ? parseRecordHash(window.location.hash) : { tab: '' };
const initialHashSub = (() => {
  if (typeof window === 'undefined' || (initialHash.tab !== 'reports' && initialHash.tab !== 'settings')) return '';
  const parts = window.location.hash.replace(/^#/, '').split('/');
  if (parts.length !== 2 || parts[0] !== initialHash.tab || parts[1].includes('=')) return '';
  try { return decodeURIComponent(parts[1]); } catch { return ''; }
})();

interface UIState {
  activeTab: AppTab;
  /** The record a link (`#sales/invoice/<id>`) points to; its screen highlights and opens it (Z-32). */
  focusRecord: RecordRef | null;
  openRecord: (record: RecordRef) => void;
  clearFocusRecord: () => void;
  /** the record whose own page is on screen (useShownRecord), so it can be bookmarked */
  shownRecord: RecordRef | null;
  newRecord: NewRecordType | null;
  openNewRecord: (type: NewRecordType) => void;
  clearNewRecord: () => void;
  isSidebarOpen: boolean;
  isCompactMode: boolean;
  isProMode: boolean;
  /** Developer switch (Settings → Developer): shows demo screens that run on made-up data. Per device. */
  developerMode: boolean;
  setDeveloperMode: (on: boolean) => void;
  isQuickEntryOpen: boolean;
  isHealthCheckOpen: boolean;
  isCommandPaletteOpen: boolean;
  isImporterOpen: boolean;
  isQBOMigrationOpen: boolean;
  isTemplateSelectorOpen: boolean;
  isAIBlueprintOpen: boolean;
  isCommandCenterOpen: boolean;
  isConverterOpen: boolean;
  isEntanglementOpen: boolean;
  isDiagnosticConsoleOpen: boolean;
  isGuideOpen: boolean;
  isFocusMode: boolean;
  isPrivacyMode: boolean;
  isShortcutOverlayOpen: boolean;
  isOnline: boolean;
  isSyncing: boolean;
  language: Language;
  setLanguage: (language: Language) => void;
  filterCriteria: FilterCriteria | null;
  parsingQueue: ParsingItem[];
  splittingTxId: string | null;
  isDevMode: boolean;
  theme: 'light' | 'dark' | 'system';
  isQuietMode: boolean;
  activeIntelChannel: string;
  lexiconOverrides: Record<string, Partial<Record<Language, string>>>;
  
  // Customization & Accessibility Preferences
  fontSizeScale: number; // 80 - 150 (%)
  fontSizePreset: 'small' | 'normal' | 'medium' | 'large' | 'xlarge';
  fontFamily: 'system' | 'inter' | 'jakarta' | 'serif' | 'mono';
  rowDensity: 'compact' | 'normal' | 'comfortable';
  accentColor: 'emerald' | 'indigo' | 'amber' | 'teal' | 'violet' | 'rose' | 'slate';
  highContrast: boolean;
  reduceMotion: boolean;
  defaultLandingTab: string;
  dateFormatPref: string;
  numberDecimals: number;

  // Actions
  setFontSizeScale: (scale: number) => void;
  setFontSizePreset: (preset: 'small' | 'normal' | 'medium' | 'large' | 'xlarge') => void;
  setFontFamily: (font: 'system' | 'inter' | 'jakarta' | 'serif' | 'mono') => void;
  setRowDensity: (density: 'compact' | 'normal' | 'comfortable') => void;
  setAccentColor: (color: 'emerald' | 'indigo' | 'amber' | 'teal' | 'violet' | 'rose' | 'slate') => void;
  setHighContrast: (val: boolean) => void;
  setReduceMotion: (val: boolean) => void;
  setDefaultLandingTab: (tab: string) => void;
  setDateFormatPref: (fmt: string) => void;
  setNumberDecimals: (num: number) => void;
  
  setActiveTab: (tab: AppTab) => void;
  setActiveIntelChannel: (channel: string) => void;
  activeSettingsTab: string;
  setActiveSettingsTab: (tab: string) => void;
  activeReportTab: string;
  setActiveReportTab: (tab: string) => void;
  /** Z-20: the period a statement hands to Group Summary (account by account); taken once when it opens */
  groupSummaryRequest: { startDate: string; endDate: string } | null;
  openGroupSummary: (period: { startDate: string; endDate: string }) => void;
  takeGroupSummaryRequest: () => { startDate: string; endDate: string } | null;
  /** A search figure question opens one report for its own period; the report fetches the figure. */
  reportPeriodRequest: { sub: string; startDate: string; endDate: string } | null;
  openReportPeriod: (sub: string, startDate: string, endDate: string) => void;
  clearReportPeriodRequest: () => void;
  /** A help result opens the help page on its article. */
  helpFocus: { articleId?: string; query: string; at: number } | null;
  openHelpFocus: (focus: { articleId?: string; query: string }) => void;
  clearHelpFocus: () => void;
  /** "Nothing found" offers Flo with the same words. */
  floDraft: { text: string; at: number } | null;
  askFlo: (text: string) => void;
  clearFloDraft: () => void;
  navigateTool: (id: string) => void;
  toggleSidebar: () => void;
  setSidebarOpen: (val: boolean) => void;
  /** Change the desktop menu and keep that choice on this device. */
  setDesktopSidebarOpen: (val: boolean) => void;
  toggleQuietMode: () => void;
  toggleFocusMode: () => void;
  setCompactMode: (val: boolean) => void;
  setProMode: (val: boolean) => void;
  setQuickEntryOpen: (val: boolean) => void;
  setHealthCheckOpen: (val: boolean) => void;
  setCommandPaletteOpen: (val: boolean) => void;
  setImporterOpen: (val: boolean) => void;
  setTemplateSelectorOpen: (val: boolean) => void;
  setAIBlueprintOpen: (val: boolean) => void;
  setCommandCenterOpen: (val: boolean) => void;
  setConverterOpen: (val: boolean) => void;
  setEntanglementOpen: (val: boolean) => void;
  setDiagnosticConsoleOpen: (val: boolean) => void;
  setGuideOpen: (val: boolean) => void;
  togglePrivacyMode: () => void;
  setShortcutOverlayOpen: (val: boolean) => void;
  setFilterCriteria: (val: FilterCriteria | null) => void;
  setIsOnline: (val: boolean) => void;
  setIsSyncing: (val: boolean) => void;
  setParsingQueue: (queue: ParsingItem[]) => void;
  setSplittingTxId: (id: string | null) => void;
  addParsingItem: (item: ParsingItem) => void;
  updateParsingItem: (id: string, updates: Partial<ParsingItem>) => void;
  setDevMode: (val: boolean) => void;
  setLexiconOverride: (key: string, lang: Language, value: string) => void;
  resetLexiconOverrides: () => void;
  setTheme: (theme: 'light' | 'dark' | 'system') => void;
  hiddenTabs: string[];
  /** a workspace was opened: its own hidden tabs (they used to carry over from the last one) */
  loadHiddenTabs: (workspaceId: string | null) => void;
  toggleTabVisibility: (id: string) => void;
  speedDials: Record<string, string>;
  setSpeedDial: (key: string, tabId: string) => void;
  removeSpeedDial: (key: string) => void;
  /** Pinned pages (I-21/D-47): buttons on every page, Alt+1 … Alt+9. */
  pinnedPages: PinnedPage[];
  togglePinnedPage: (page: PinnedPage) => void;
  recentReports: string[];
  recordRecentReport: (reportId: string) => void;
  reportPreferencesStatus: ReportPreferencesSyncStatus;
  reportPreferencesDeviceError: boolean;
  /** A normal list opened with a chosen order, and optionally only late documents. */
  listSortRequest: { tab: 'sales' | 'purchases'; columnId: string; direction: 'asc' | 'desc'; lateOnly?: boolean; at: number } | null;
  goToPage: (page: PinnedPage, sort?: { columnId: string; direction: 'asc' | 'desc'; lateOnly?: boolean }) => void;
  clearListSortRequest: () => void;
}

export const useUIStore = create<UIState>((set, get) => ({
  activeTab: (initialHash.tab || 'dashboard') as AppTab,
  focusRecord: initialHash.record || null,
  shownRecord: null,
  listSortRequest: null,
  newRecord: initialHash.create || null,
  openNewRecord: (type) => {
    // pushState avoids a delayed hashchange re-delivering a consumed creation request.
    if (typeof window !== 'undefined') window.history.pushState(null, '', `#${newRecordHash(type)}`);
    set({ activeTab: NEW_RECORD_TABS[type] as AppTab, focusRecord: null, newRecord: type,
      // on a phone the menu lies over the form; on a wide screen it stays as the person left it
      ...(typeof window !== 'undefined' && window.innerWidth < 1024 ? { isSidebarOpen: false } : {}) });
  },
  clearNewRecord: () => {
    if (typeof window !== 'undefined') {
      const target = parseRecordHash(window.location.hash);
      if (target.create) window.history.replaceState(null, '', `#${target.tab}`);
    }
    set({ newRecord: null });
  },
  openRecord: (record) => {
    const { tab } = parseRecordHash(recordHash(record));
    if (typeof window !== 'undefined') window.location.hash = recordHash(record);
    set({ activeTab: tab as AppTab, focusRecord: record, newRecord: null });
  },
  clearFocusRecord: () => {
    if (typeof window !== 'undefined') {
      const target = parseRecordHash(window.location.hash);
      if (target.record) window.history.replaceState(null, '', `#${target.tab}`);
    }
    set({ focusRecord: null });
  },
  isSidebarOpen: typeof window === 'undefined' || window.innerWidth < 1024 ? true : storedSidebarOpen(),
  isCompactMode: false,
  isProMode: false,
  developerMode: (() => { try { return typeof localStorage !== 'undefined' && localStorage.getItem('lf_developer_mode') === 'true'; } catch { return false; } })(),
  isQuickEntryOpen: false,
  isHealthCheckOpen: false,
  isCommandPaletteOpen: false,
  isImporterOpen: false,
  isQBOMigrationOpen: false,
  isTemplateSelectorOpen: false,
  isAIBlueprintOpen: false,
  isCommandCenterOpen: false,
  isConverterOpen: false,
  isEntanglementOpen: false,
  isDiagnosticConsoleOpen: false,
  isGuideOpen: false,
  isFocusMode: false,
  isPrivacyMode: false,
  isShortcutOverlayOpen: false,
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  isSyncing: false,
  language: storedLanguage(),
  filterCriteria: {
    startDate: `${new Date().getFullYear()}-01-01`,
    endDate: `${new Date().getFullYear()}-12-31`
  },
  parsingQueue: [],
  splittingTxId: null,
  isDevMode: false,
  theme: (() => {
    try {
      return (localStorage.getItem('lf_theme') as 'light' | 'dark' | 'system') || 'system';
    } catch {
      return 'system';
    }
  })(),
  isQuietMode: false,
  activeIntelChannel: (() => {
    try {
      const lens = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('lens') : null;
      const validLenses = new Set([
        'radar', 'roi', 'pivot', 'budgets', 'nexus', 'entities', 'forensics',
        'breakeven', 'compound', 'rule72', 'ltv', 'cac', 'npv', 'wacc', 'roas', 'caprate', 'ratios', 'ebitda',
        'd3-visualizer', 'project-matrix', 'telemetry', 'stress-test',
        'production-depreciation', 'depreciation-conventions', 'pricing-preview', 'allocation-preview',
        'standard-cost-variance', 'seasonal-budget', 'customer-cohorts',
        '1', '2', '3', 'forensics_1', 'forensics_2', 'recon_1', 'planning_2', 'ops_2', 'forensics_3',
        'ops_3', 'system_1', 'forensics_4', 'forensics_5', 'forensics_isolation_forest', 'forensics_6',
        'planning_3', 'planning_4', 'valuation_1', 'valuation_2', 'treasury_1', 'intelligence_4',
        'planning_5', 'valuation_3', 'ops_1', 'planning_6', 'intelligence_5', 'treasury_2',
        'intelligence_6', 'ops_6', 'ops_4', 'ops_5', 'intelligence_3',
        'ease_1', 'ease_2', 'ease_3', 'ease_4', 'ease_5',
        'moat_1', 'moat_2', 'moat_3',
        'niche_1', 'niche_2', 'niche_3', 'niche_4', 'niche_5', 'niche_6',
        'gl-detail', 'budget-vs-actual', '1099_totals', 'payroll-summary', 'sales-tax-liability',
      ]);
      return lens && validLenses.has(lens) ? lens : 'radar';
    } catch {
      return 'radar';
    }
  })(),
  // Stripe sends the person back to the page they left from (Settings → Get paid online).
  // A report/settings link with a subpage in the hash wins over that default.
  activeSettingsTab: initialHash.tab === 'settings' && initialHashSub ? initialHashSub
    : (typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('stripe') ? 'online-payments' : ''),
  activeReportTab: initialHash.tab === 'reports' && initialHashSub ? initialHashSub : 'pnl',
  groupSummaryRequest: null,
  reportPeriodRequest: null,
  helpFocus: null,
  floDraft: null,
  lexiconOverrides: (() => {
    try {
      const saved = typeof window !== 'undefined' ? localStorage.getItem('lf_lexicon_overrides') : null;
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  })(),
  hiddenTabs: storedHiddenTabs(typeof window !== 'undefined' ? localStorage.getItem('ledgerflow_current_workspace') : null),
  loadHiddenTabs: (workspaceId) => set({ hiddenTabs: storedHiddenTabs(workspaceId) }),
  pinnedPages: (() => {
    try { return parsePinned(typeof window !== 'undefined' ? localStorage.getItem('lf_pinned_pages') : null); } catch { return []; }
  })(),
  togglePinnedPage: (page) => set((state) => {
    const pinnedPages = togglePinned(state.pinnedPages, page);
    let reportPreferencesDeviceError = false;
    try { localStorage.setItem('lf_pinned_pages', JSON.stringify(pinnedPages)); } catch { reportPreferencesDeviceError = true; }
    return { pinnedPages, reportPreferencesDeviceError };
  }),
  recentReports: (() => {
    try { return parseRecentReports(typeof window !== 'undefined' ? localStorage.getItem(RECENT_REPORTS_KEY) : null); } catch { return []; }
  })(),
  recordRecentReport: (reportId) => set((state) => {
    if (normalizeRecentReports([reportId]).length === 0) return {};
    let stored: string[] = [];
    // Device-only mode keeps D-44's legacy initialization. Synced scopes are already hydrated and
    // must never resurrect another scope's legacy cache when their remote list is intentionally empty.
    if (state.reportPreferencesStatus === 'device' && state.recentReports.length === 0) {
      try { stored = parseRecentReports(localStorage.getItem(RECENT_REPORTS_KEY)); } catch { stored = []; }
    }
    const current = state.recentReports.length ? state.recentReports : stored;
    const recentReports = [reportId, ...current.filter(id => id !== reportId)].slice(0, MAX_RECENT_REPORTS);
    let reportPreferencesDeviceError = false;
    try { localStorage.setItem(RECENT_REPORTS_KEY, JSON.stringify(recentReports)); } catch { reportPreferencesDeviceError = true; }
    return { recentReports, reportPreferencesDeviceError };
  }),
  reportPreferencesStatus: 'device',
  reportPreferencesDeviceError: false,
  goToPage: (page, sort) => {
    // leaving a half-filled form asks first, as switching tabs does
    const hash = page.tab === 'settings'
      ? (page.sub ? `settings/${encodeURIComponent(page.sub)}` : 'settings')
      : page.tab;
    if (typeof window !== 'undefined' && window.location.hash !== `#${hash}`) window.location.hash = hash;
    const sortTab = page.tab === 'sales' || page.tab === 'purchases' ? page.tab : null;
    set({
      activeTab: page.tab as AppTab,
      focusRecord: null,
      newRecord: null,
      listSortRequest: sort && sortTab ? { tab: sortTab, columnId: sort.columnId, direction: sort.direction, ...(sort.lateOnly ? { lateOnly: true } : {}), at: Date.now() } : null,
      ...(page.tab === 'reports' && page.sub ? { activeReportTab: page.sub } : {}),
      ...(page.tab === 'settings' ? { activeSettingsTab: page.sub ?? '' } : {}),
    });
  },
  clearListSortRequest: () => set({ listSortRequest: null }),
  speedDials: (() => {
    try {
      const saved = typeof window !== 'undefined' ? localStorage.getItem('lf_speed_dials') : null;
      return saved ? JSON.parse(saved) : {};
    } catch {
      return {};
    }
  })(),

  // Preferences Defaults from LocalStorage
  fontSizeScale: (() => {
    try { return Number(localStorage.getItem('lf_font_size_scale')) || 100; } catch { return 100; }
  })(),
  fontSizePreset: (() => {
    return storedChoice('lf_font_size_preset', ['small', 'normal', 'medium', 'large', 'xlarge'] as const, 'normal');
  })(),
  fontFamily: (() => {
    return storedChoice('lf_font_family', ['system', 'inter', 'jakarta', 'serif', 'mono'] as const, 'system');
  })(),
  rowDensity: (() => {
    return storedChoice('lf_row_density', ['compact', 'normal', 'comfortable'] as const, 'normal');
  })(),
  accentColor: (() => {
    return storedChoice('lf_accent_color', ['emerald', 'indigo', 'amber', 'teal', 'violet', 'rose', 'slate'] as const, 'emerald');
  })(),
  highContrast: (() => {
    try { return localStorage.getItem('lf_high_contrast') === 'true'; } catch { return false; }
  })(),
  reduceMotion: (() => {
    try { return localStorage.getItem('lf_reduce_motion') === 'true'; } catch { return false; }
  })(),
  defaultLandingTab: (() => {
    try { return localStorage.getItem('lf_default_landing') || 'dashboard'; } catch { return 'dashboard'; }
  })(),
  dateFormatPref: (() => {
    // the same default as formatDate (src/lib/utils.ts)
    try { return localStorage.getItem('lf_date_format') || 'MMM DD, YYYY'; } catch { return 'MMM DD, YYYY'; }
  })(),
  numberDecimals: (() => {
    try {
      const val = localStorage.getItem('lf_number_decimals');
      return val !== null && val !== '' ? Number(val) : 2;
    } catch { return 2; }
  })(),

  // Preference Setters
  setFontSizeScale: (fontSizeScale) => {
    try { localStorage.setItem('lf_font_size_scale', String(fontSizeScale)); } catch { /* ignore storage error */ }
    set({ fontSizeScale });
  },
  setFontSizePreset: (fontSizePreset) => {
    try { localStorage.setItem('lf_font_size_preset', fontSizePreset); } catch { /* ignore storage error */ }
    let scale = 100;
    if (fontSizePreset === 'small') scale = 90;
    if (fontSizePreset === 'normal') scale = 100;
    if (fontSizePreset === 'medium') scale = 110;
    if (fontSizePreset === 'large') scale = 120;
    if (fontSizePreset === 'xlarge') scale = 130;
    try { localStorage.setItem('lf_font_size_scale', String(scale)); } catch { /* ignore storage error */ }
    set({ fontSizePreset, fontSizeScale: scale });
  },
  setFontFamily: (fontFamily) => {
    try { localStorage.setItem('lf_font_family', fontFamily); } catch { /* ignore storage error */ }
    set({ fontFamily });
  },
  setRowDensity: (rowDensity) => {
    try { localStorage.setItem('lf_row_density', rowDensity); } catch { /* ignore storage error */ }
    set({ rowDensity });
  },
  setAccentColor: (accentColor) => {
    try { localStorage.setItem('lf_accent_color', accentColor); } catch { /* ignore storage error */ }
    set({ accentColor });
  },
  setHighContrast: (highContrast) => {
    try { localStorage.setItem('lf_high_contrast', String(highContrast)); } catch { /* ignore storage error */ }
    set({ highContrast });
  },
  setReduceMotion: (reduceMotion) => {
    try { localStorage.setItem('lf_reduce_motion', String(reduceMotion)); } catch { /* ignore storage error */ }
    set({ reduceMotion });
  },
  setDefaultLandingTab: (defaultLandingTab) => {
    try { localStorage.setItem('lf_default_landing', defaultLandingTab); } catch { /* ignore storage error */ }
    set({ defaultLandingTab });
  },
  setDateFormatPref: (dateFormatPref) => {
    try { localStorage.setItem('lf_date_format', dateFormatPref); } catch { /* ignore storage error */ }
    setDateDisplayFormat(dateFormatPref);
    set({ dateFormatPref });
  },
  setNumberDecimals: (numberDecimals) => {
    try { localStorage.setItem('lf_number_decimals', String(numberDecimals)); } catch { /* ignore storage error */ }
    set({ numberDecimals });
  },

  setActiveIntelChannel: (activeIntelChannel) => set({ activeIntelChannel }),
  setActiveSettingsTab: (activeSettingsTab) => {
    // another settings page, or back to the list: an unsaved form asks first
    if (get().activeSettingsTab && activeSettingsTab !== get().activeSettingsTab && !confirmUnsavedLeave()) return;
    set({ activeSettingsTab });
    if (typeof window !== 'undefined' && get().activeTab === 'settings') {
      const next = activeSettingsTab ? `#settings/${encodeURIComponent(activeSettingsTab)}` : '#settings';
      // pushState keeps opening a setting same-document. In production WebKit, CSP upgrade-insecure-requests
      // upgrades a click-triggered location.hash assignment into a full HTTPS navigation, which reloads Settings.
      if (window.location.hash !== next) window.history.pushState(null, '', next);
    }
  },
  setActiveReportTab: (activeReportTab) => set({ activeReportTab }),
  openGroupSummary: (period) => set({ groupSummaryRequest: period, activeReportTab: 'group-summary', activeTab: 'reports' }),
  takeGroupSummaryRequest: () => { const request = get().groupSummaryRequest; if (request) set({ groupSummaryRequest: null }); return request; },
  openReportPeriod: (sub, startDate, endDate) => {
    if (typeof window !== 'undefined') {
      if (window.location.hash !== '#reports') window.location.hash = 'reports';
      // A search result opens its own report, never the older report named in a shared link's ?report=.
      const url = new URL(window.location.href);
      url.searchParams.set('report', sub);
      for (const key of ['y', 't', 'q', 'm', 'cmp', 'start', 'end', 'focus']) url.searchParams.delete(key);
      const next = `${url.pathname}?${url.searchParams.toString()}${url.hash}`;
      window.history.replaceState(window.history.state, '', next);
    }
    set({ reportPeriodRequest: { sub, startDate, endDate }, activeReportTab: sub, activeTab: 'reports', focusRecord: null });
  },
  clearReportPeriodRequest: () => set({ reportPeriodRequest: null }),
  openHelpFocus: (focus) => {
    if (typeof window !== 'undefined' && window.location.hash !== '#help') window.location.hash = 'help';
    set({ helpFocus: { ...focus, at: Date.now() }, activeTab: 'help', focusRecord: null });
  },
  clearHelpFocus: () => set({ helpFocus: null }),
  askFlo: (text) => set({ floDraft: { text, at: Date.now() } }),
  clearFloDraft: () => set({ floDraft: null }),
  navigateTool: (id: string) => set((state) => {
    // Basic heuristics:
    const s = { ...state, newRecord: null };
    
    // Check Intelligence & Lenses
    if (['radar', 'roi', 'signals', 'yield', 'burn', 'fx-exposure', 'growth-model', 'working-capital', 'pricing-optimizer', 'valuation'].includes(id)) {
      s.activeTab = 'intelligence' as AppTab;
      s.activeIntelChannel = id;
    }
    // Check Settings
    else if (['billing', 'rule', 'blueprint', 'developer', 'security', 'shortcuts'].includes(id)) {
      s.activeTab = 'settings' as AppTab;
      s.activeSettingsTab = id;
    }
    // Check Reports
    else if (['pnl', 'balance-sheet', 'cash-flow', 'trial-balance', 'general-ledger', 'tax', 'segment', 'compliance', 'financial-goals', 'ratios', 'profitability', 'forecast'].includes(id)) {
      s.activeTab = 'reports' as AppTab;
      s.activeReportTab = id;
    }
    // Default to main tab
    else {
      s.activeTab = id as AppTab;
    }
    
    if (typeof window !== 'undefined') {
      window.location.hash = s.activeTab === 'settings' && s.activeSettingsTab
        ? `settings/${encodeURIComponent(s.activeSettingsTab)}`
        : s.activeTab;
    }
    
    return s;
  }),
  setActiveTab: (activeTab) => {
    const closesSettingsPage = activeTab === 'settings' && get().activeTab === 'settings' && Boolean(get().activeSettingsTab);
    if ((activeTab !== get().activeTab || closesSettingsPage) && !confirmUnsavedLeave()) return;
    if (typeof window !== 'undefined' && window.location.hash !== `#${activeTab}`) {
      window.location.hash = activeTab;
    }
    set({
      activeTab, focusRecord: null, newRecord: null, listSortRequest: null,
      ...(activeTab === 'settings' ? { activeSettingsTab: '' } : {}),
    });
  },
  toggleSidebar: () => set((state) => ({ isSidebarOpen: !state.isSidebarOpen })),
  setSidebarOpen: (isSidebarOpen) => set({ isSidebarOpen }),
  setDesktopSidebarOpen: (isSidebarOpen) => {
    try { localStorage.setItem(SIDEBAR_OPEN_KEY, String(isSidebarOpen)); } catch { /* ignore storage error: keep the choice for this visit */ }
    set({ isSidebarOpen });
  },
  toggleQuietMode: () => set((state) => ({ isQuietMode: !state.isQuietMode })),
  toggleFocusMode: () => set((state) => ({ 
    isFocusMode: !state.isFocusMode,
    isSidebarOpen: state.isFocusMode // Open sidebar when leaving focus mode
  })),
  setCompactMode: (isCompactMode) => set({ isCompactMode }),
  setProMode: (isProMode) => set({ isProMode }),
  setDeveloperMode: (developerMode) => {
    try { localStorage.setItem('lf_developer_mode', developerMode ? 'true' : 'false'); } catch { /* private window: this session only */ }
    set({ developerMode });
  },
  setQuickEntryOpen: (isQuickEntryOpen) => set({ isQuickEntryOpen }),
  setHealthCheckOpen: (isHealthCheckOpen) => set({ isHealthCheckOpen }),
  setCommandPaletteOpen: (isCommandPaletteOpen) => set({ isCommandPaletteOpen }),
  setImporterOpen: (isImporterOpen) => set({ isImporterOpen }),
  setQBOMigrationOpen: (isQBOMigrationOpen: boolean) => set({ isQBOMigrationOpen }),
  setTemplateSelectorOpen: (isTemplateSelectorOpen) => set({ isTemplateSelectorOpen }),
  setAIBlueprintOpen: (isAIBlueprintOpen) => set({ isAIBlueprintOpen }),
  setCommandCenterOpen: (isCommandCenterOpen) => set({ isCommandCenterOpen }),
  setConverterOpen: (isConverterOpen) => set({ isConverterOpen }),
  setEntanglementOpen: (isEntanglementOpen) => set({ isEntanglementOpen }),
  setDiagnosticConsoleOpen: (isDiagnosticConsoleOpen) => set({ isDiagnosticConsoleOpen }),
  setGuideOpen: (isGuideOpen) => set({ isGuideOpen }),
  togglePrivacyMode: () => set((state) => ({ isPrivacyMode: !state.isPrivacyMode })),
  setShortcutOverlayOpen: (isShortcutOverlayOpen) => set({ isShortcutOverlayOpen }),
  setFilterCriteria: (filterCriteria) => set({ filterCriteria }),
  setIsOnline: (isOnline) => set({ isOnline }),
  setIsSyncing: (isSyncing) => set({ isSyncing }),
  setParsingQueue: (parsingQueue) => set({ parsingQueue }),
  setSplittingTxId: (splittingTxId) => set({ splittingTxId }),
  addParsingItem: (item) => set((state) => ({ parsingQueue: [...state.parsingQueue, item] })),
  updateParsingItem: (id, updates) => set((state) => ({ 
    parsingQueue: state.parsingQueue.map(i => i.id === id ? { ...i, ...updates } : i) 
  })),
  setDevMode: (val) => set({ isDevMode: val }),
  setTheme: (theme) => {
    try {
      localStorage.setItem('lf_theme', theme);
    } catch {
      // Ignore storage error
    }
    set({ theme });
  },
  setLanguage: (language) => {
    // the choice holds for this session; when the device refuses storage it is not kept, and the flag says so
    let reportPreferencesDeviceError = false;
    try { localStorage.setItem('lf_language', language); } catch { reportPreferencesDeviceError = true; }
    set({ language, reportPreferencesDeviceError });
  },
  setLexiconOverride: (key, lang, value) => set((state) => {
    const existing = state.lexiconOverrides[key] || {};
    const nextOverrides = {
      ...state.lexiconOverrides,
      [key]: {
        ...existing,
        [lang]: value
      }
    };
    try {
      localStorage.setItem('lf_lexicon_overrides', JSON.stringify(nextOverrides));
    } catch {
      // Ignore storage error
    }
    return { lexiconOverrides: nextOverrides };
  }),
  resetLexiconOverrides: () => set(() => {
    try {
      localStorage.removeItem('lf_lexicon_overrides');
    } catch {
      // Ignore storage error
    }
    return { lexiconOverrides: {} };
  }),
  toggleTabVisibility: (id) => set((state) => {
    const isHidden = state.hiddenTabs.includes(id);
    const nextHidden = isHidden
      ? state.hiddenTabs.filter(x => x !== id)
      : [...state.hiddenTabs, id];
    try {
      const wsId = typeof window !== 'undefined' ? localStorage.getItem('ledgerflow_current_workspace') : null;
      const key = wsId ? `lf_hidden_tabs_${wsId}` : 'lf_hidden_tabs';
      localStorage.setItem(key, JSON.stringify(nextHidden));
    } catch {
      // Ignore storage error
    }
    return { hiddenTabs: nextHidden };
  }),
  setSpeedDial: (key, tabId) => set((state) => {
    const nextSpeedDials = { ...state.speedDials, [key]: tabId };
    try {
      localStorage.setItem('lf_speed_dials', JSON.stringify(nextSpeedDials));
    } catch {
      // Ignore storage error
    }
    return { speedDials: nextSpeedDials };
  }),
  removeSpeedDial: (key) => set((state) => {
    const { [key]: _, ...nextSpeedDials } = state.speedDials;
    try {
      localStorage.setItem('lf_speed_dials', JSON.stringify(nextSpeedDials));
    } catch {
      // Ignore storage error
    }
    return { speedDials: nextSpeedDials };
  })
}));

/** A button that jumps to a settings page: an unsaved form asks first. (Search and links keep goToPage.) */
export function openSettingsPage(sub: string): void {
  const state = useUIStore.getState();
  if ((state.activeTab !== 'settings' || sub !== state.activeSettingsTab) && !confirmUnsavedLeave()) return;
  state.goToPage({ tab: 'settings', sub });
}

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    const hash = window.location.hash;
    const { tab, record, create } = parseRecordHash(hash);
    const state = useUIStore.getState();
    const parts = hash.replace(/^#/, '').split('/');
    const sub = (tab === 'reports' || tab === 'settings') && parts.length === 2 && parts[0] === tab && !parts[1].includes('=') ? (() => { try { return decodeURIComponent(parts[1]); } catch { return ''; } })() : '';
    const subState = tab === 'settings' ? { activeSettingsTab: sub } : (sub ? { activeReportTab: sub } : {});
    const settingsChanged = tab === 'settings' && state.activeSettingsTab !== sub;
    // Back and forward leave a settings page too: ask, and keep the page and its address on "no"
    if (state.activeTab === 'settings' && state.activeSettingsTab && (tab !== 'settings' || settingsChanged) && !confirmUnsavedLeave()) {
      window.history.pushState(null, '', `#settings/${encodeURIComponent(state.activeSettingsTab)}`);
      return;
    }
    if (tab && (state.activeTab !== tab || record || create || state.newRecord || state.focusRecord || sub)) {
      useUIStore.setState({ activeTab: tab as AppTab, focusRecord: record || null, newRecord: create || null, ...subState });
    } else if (settingsChanged) {
      useUIStore.setState({ activeSettingsTab: sub });
    }
  });

  window.addEventListener('online', () => {
    useUIStore.getState().setIsOnline(true);
  });
  window.addEventListener('offline', () => {
    useUIStore.getState().setIsOnline(false);
  });
}
