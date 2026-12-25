import type { AppTab } from '../types';
import { create } from 'zustand';
import { useUIStore } from './useUIStore';

export interface SavedViewFilter {
  searchTerm?: string;
  startDate?: string;
  endDate?: string;
  minAmountCents?: number;
  maxAmountCents?: number;
  accountIds?: string[];
  accountTypes?: string[];
  /** Entries that touch the books' bank and cash accounts; the view's total is then what is in those accounts. */
  cashOnly?: boolean;
  status?: string;
  type?: string;
  projectId?: string;
  customerId?: string;
  vendorId?: string;
  tags?: string[];
  payee?: string;
  isTaxDeductibleOnly?: boolean;
  hasAttachmentOnly?: boolean;
  /** #1319 LAB-4: the labels an entry must carry, in the reports' text form with value ids (`property=H1*;tenant=SM`) */
  labels?: string;
}

export interface SavedView {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  color?: string;
  isDefault?: boolean; // Multiple default views ARE explicitly supported!
  isPinned?: boolean;
  targetTab?: 'transactions' | 'ledger' | 'sales' | 'purchases' | 'reports' | 'all';
  filter: SavedViewFilter;
  createdAt: string;
  updatedAt: string;
}

const DEFAULT_PRESET_VIEWS: SavedView[] = [
  {
    id: 'view-liquid-cash',
    name: 'Liquid Cash & Bank Funds',
    description: 'Real-time liquidity across cash and liquid bank asset accounts',
    icon: 'Wallet',
    color: '#10b981',
    isDefault: true,
    isPinned: true,
    targetTab: 'transactions',
    filter: {
      cashOnly: true,
      status: 'all'
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  },
  {
    id: 'view-high-revenue',
    name: 'High-Value Revenue',
    description: 'Major sales, customer receipts, and high-value income streams',
    icon: 'TrendingUp',
    color: '#3b82f6',
    isDefault: true,
    isPinned: true,
    targetTab: 'sales',
    filter: {
      minAmountCents: 100000,
      type: 'income'
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  },
  {
    id: 'view-major-expenses',
    name: 'Major Outflows & Vendor Expenses',
    description: 'Substantial company expenses and recurring operational costs',
    icon: 'TrendingDown',
    color: '#ef4444',
    isDefault: true,
    isPinned: true,
    targetTab: 'purchases',
    filter: {
      minAmountCents: 50000,
      type: 'expense'
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  },
  {
    id: 'view-tax-deductible',
    name: 'Tax Deductible Expenses',
    description: 'Schedule C / Business tax deductible purchases for audit prep',
    icon: 'Tag',
    color: '#8b5cf6',
    isDefault: true,
    isPinned: true,
    targetTab: 'transactions',
    filter: {
      isTaxDeductibleOnly: true,
      type: 'expense'
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  },
  {
    id: 'view-pending-audit',
    name: 'Pending & Uncleared Items',
    description: 'Unreconciled, pending, or review-required transactions',
    icon: 'Clock',
    color: '#f59e0b',
    isDefault: false,
    isPinned: true,
    targetTab: 'ledger',
    filter: {
      status: 'pending'
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  },
  {
    id: 'view-large-outflows',
    name: 'Critical Outflows',
    description: 'High capital commitments requiring executive review',
    icon: 'ShieldAlert',
    color: '#dc2626',
    isDefault: false,
    isPinned: false,
    targetTab: 'transactions',
    filter: {
      minAmountCents: 500000,
      type: 'expense'
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }
];

const getSavedViewsStorageKey = (workspaceId?: string | null): string => {
  const wsId = workspaceId || (typeof localStorage !== 'undefined' ? localStorage.getItem('ledgerflow_current_workspace') : null);
  return wsId ? `lf_saved_views_v2_${wsId}` : 'lf_saved_views_v2';
};

/** The ready-made cash view looked for its five account words as one phrase, so it always showed zero. */
const OLD_CASH_SEARCH = 'cash bank checking operating savings';
/** Two ready-made views used to carry a dollar amount in their name, in books of every currency. */
const OLD_PRESET_NAMES: Readonly<Record<string, string>> = {
  'High-Value Revenue (> $1,000)': 'High-Value Revenue',
  'Critical Outflows (> $5,000)': 'Critical Outflows',
};
const currentPreset = (stored: SavedView): SavedView => {
  const view = stored && Object.hasOwn(OLD_PRESET_NAMES, stored.name) ? { ...stored, name: OLD_PRESET_NAMES[stored.name] } : stored;
  if (view?.id !== 'view-liquid-cash' || view.filter?.searchTerm !== OLD_CASH_SEARCH) return view;
  const { accountTypes: _types, searchTerm: _search, ...rest } = view.filter;
  return { ...view, filter: { ...rest, cashOnly: true } };
};

const loadViewsFromStorage = (workspaceId?: string | null): SavedView[] => {
  try {
    if (typeof window === 'undefined') return DEFAULT_PRESET_VIEWS;
    const key = getSavedViewsStorageKey(workspaceId);
    let stored = localStorage.getItem(key);
    // Fallback to legacy global key if workspace-specific key not populated yet
    if (!stored && key !== 'lf_saved_views_v2') {
      stored = localStorage.getItem('lf_saved_views_v2');
    }
    if (stored) {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed.map(currentPreset);
    }
  } catch (e) {
    console.error('Error loading saved views:', e);
  }
  return DEFAULT_PRESET_VIEWS;
};

interface SavedViewsState {
  views: SavedView[];
  activeViewId: string | null;
  
  addSavedView: (view: Omit<SavedView, 'id' | 'createdAt' | 'updatedAt'>) => SavedView;
  updateSavedView: (id: string, updates: Partial<SavedView>) => void;
  deleteSavedView: (id: string) => void;
  toggleDefaultView: (id: string) => void;
  togglePinView: (id: string) => void;
  setActiveView: (id: string | null) => void;
  resetToDefaultViews: () => void;
  applySavedView: (view: SavedView) => void;
  loadViewsForWorkspace: (workspaceId?: string | null) => void;
}

export const useSavedViewsStore = create<SavedViewsState>((set, get) => ({
  views: loadViewsFromStorage(),
  
  // the full list until the person picks a view: a preset used to be switched on at every start,
  // so the Transactions list opened showing only some entries (the rest looked missing)
  activeViewId: null,

  loadViewsForWorkspace: (workspaceId?: string | null) => {
    const views = loadViewsFromStorage(workspaceId);
    set({ views, activeViewId: null });
  },

  addSavedView: (newViewData) => {
    const id = `view-custom-${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    const newView: SavedView = {
      ...newViewData,
      id,
      createdAt: now,
      updatedAt: now,
    };

    set((state) => {
      const nextViews = [newView, ...state.views];
      try {
        localStorage.setItem(getSavedViewsStorageKey(), JSON.stringify(nextViews));
      } catch (e) {
        console.warn("Failed to persist saved view to localStorage", e);
      }
      return { views: nextViews, activeViewId: id };
    });

    get().applySavedView(newView);
    return newView;
  },

  updateSavedView: (id, updates) => {
    set((state) => {
      const nextViews = state.views.map((v) =>
        v.id === id
          ? {
              ...v,
              ...updates,
              updatedAt: new Date().toISOString(),
            }
          : v
      );
      try {
        localStorage.setItem(getSavedViewsStorageKey(), JSON.stringify(nextViews));
      } catch (e) {
        console.warn("Failed to update saved view in localStorage", e);
      }
      return { views: nextViews };
    });
  },

  deleteSavedView: (id) => {
    set((state) => {
      const nextViews = state.views.filter((v) => v.id !== id);
      try {
        localStorage.setItem(getSavedViewsStorageKey(), JSON.stringify(nextViews));
      } catch (e) {
        console.warn("Failed to delete saved view from localStorage", e);
      }
      const nextActive = state.activeViewId === id ? null : state.activeViewId;
      return { views: nextViews, activeViewId: nextActive };
    });
  },

  toggleDefaultView: (id) => {
    set((state) => {
      // Multiple default views are explicitly supported!
      const nextViews = state.views.map((v) => (v.id === id ? { ...v, isDefault: !v.isDefault } : v));
      try {
        localStorage.setItem(getSavedViewsStorageKey(), JSON.stringify(nextViews));
      } catch (e) {
        console.warn("Failed to persist default view in localStorage", e);
      }
      return { views: nextViews };
    });
  },

  togglePinView: (id) => {
    set((state) => {
      const nextViews = state.views.map((v) => (v.id === id ? { ...v, isPinned: !v.isPinned } : v));
      try {
        localStorage.setItem(getSavedViewsStorageKey(), JSON.stringify(nextViews));
      } catch (e) {
        console.warn("Failed to persist pinned view in localStorage", e);
      }
      return { views: nextViews };
    });
  },

  setActiveView: (id) => {
    set({ activeViewId: id });
    if (id) {
      const view = get().views.find((v) => v.id === id);
      if (view) {
        get().applySavedView(view);
      }
    }
  },

  resetToDefaultViews: () => {
    try {
      localStorage.removeItem(getSavedViewsStorageKey());
      localStorage.removeItem('lf_saved_views_v2');
    } catch (e) {
      console.warn("Failed to reset saved views in localStorage", e);
    }
    set({ views: DEFAULT_PRESET_VIEWS, activeViewId: null });
  },

  applySavedView: (view) => {
    // The view's own conditions are applied by the transaction query (activeView); only its date
    // range goes into the filters (before, fields the filter doesn't know showed up as chips and
    // did nothing)
    const { startDate, endDate } = view.filter;
    useUIStore.getState().setFilterCriteria(startDate || endDate ? { startDate, endDate } : null);

    if (view.targetTab && view.targetTab !== 'all') {
      useUIStore.getState().setActiveTab(view.targetTab as AppTab);
    }
  },
}));
