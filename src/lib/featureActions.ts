import { useUIStore } from '../stores/useUIStore';
import { canRoleEdit } from './pageAccess';
import type { FeatureActionId, FeatureEntry } from './featureSearch';
import type { NewRecordType } from './recordLinks';
import type { PinnedPage } from './pinnedPages';

/** Whether the person's role may change records. Viewers can open pages and search, not create. */
export const featureRoleCanEdit = canRoleEdit;

const RECORD_ACTIONS: Partial<Record<FeatureActionId, NewRecordType>> = {
  newInvoice: 'invoice', newBill: 'bill', newBills: 'bills', newCustomer: 'customer', newVendor: 'vendor', journalEntry: 'journalEntry',
};

export function actionDestinationTab(actionId: FeatureActionId): string {
  const record = RECORD_ACTIONS[actionId];
  if (record) return record === 'invoice' || record === 'customer' ? 'sales' : record === 'bill' || record === 'bills' || record === 'vendor' ? 'purchases' : 'ledger';
  if (actionId === 'recordExpense') return 'transactions';
  if (actionId === 'importBank') return 'banking';
  if (actionId === 'bringBooks') return 'settings';
  return PAGE_ACTIONS[actionId]?.tab || 'dashboard';
}

const PAGE_ACTIONS: Partial<Record<FeatureActionId, PinnedPage>> = {
  reconcile: { tab: 'reconciliation' },
  estimateToInvoice: { tab: 'estimates' },
  severalCompanies: { tab: 'settings', sub: 'groups' },
  whoOwesMe: { tab: 'reports', sub: 'ar-aging' },
  whoDoIOwe: { tab: 'reports', sub: 'ap-aging' },
};

/** Which permissions an action needs. */
export function actionNeedsEdit(actionId: FeatureActionId): boolean {
  return Boolean(RECORD_ACTIONS[actionId]) || actionId === 'recordExpense' || actionId === 'importBank' || actionId === 'bringBooks';
}

/** Open exactly the screen or action behind a catalog entry. Never saves or posts by itself. */
export function runFeatureAction(actionId: FeatureActionId): boolean {
  const ui = useUIStore.getState();
  const record = RECORD_ACTIONS[actionId];
  if (record) return ui.openNewRecord(record);
  if (actionId === 'recordExpense') { if (!ui.guardEditAccess({ tab: 'transactions' })) return false; ui.setQuickEntryOpen(true); return true; }
  if (actionId === 'importBank') { if (!ui.guardEditAccess({ tab: 'banking' })) return false; ui.setImporterOpen(true); return true; }
  if (actionId === 'bringBooks') { if (!ui.guardEditAccess({ tab: 'settings' })) return false; (ui as typeof ui & { setQBOMigrationOpen: (value: boolean) => void }).setQBOMigrationOpen(true); return true; }
  const page = PAGE_ACTIONS[actionId];
  if (page) return ui.goToPage(page);
  return false;
}

/** What to do when a catalog entry is not available here: the page that explains how to get it. */
export function guidanceFor(entry: FeatureEntry): PinnedPage | null {
  if (entry.guidancePage) return entry.guidancePage;
  if (entry.availability === 'module-off') return { tab: 'settings', sub: 'modules' };
  if (entry.availability === 'developer-only') return { tab: 'settings', sub: 'developer' };
  return null;
}

/** Check permission, module and role again when the person clicks, not only when the list was built. */
export function canUseFeature(
  entry: FeatureEntry,
  context: { modules?: Record<string, boolean>; isOwner?: boolean; developerMode?: boolean; role?: string | null },
  moduleOf: (tab: string) => string | undefined,
  isModuleOn: (modules: Record<string, boolean> | undefined, id: string) => boolean,
): boolean {
  if (entry.availability === 'permission-limited' || entry.availability === 'developer-only') return false;
  if (entry.actionId && actionNeedsEdit(entry.actionId) && !featureRoleCanEdit(context.role)) return false;
  if (entry.availability === 'module-off') return false;
  const tab = entry.page?.tab || entry.guidancePage?.tab;
  if (tab) {
    const moduleId = moduleOf(tab);
    if (moduleId && !isModuleOn(context.modules, moduleId)) return false;
  }
  if (entry.actionId === 'estimateToInvoice') {
    return isModuleOn(context.modules, 'estimates');
  }
  // Owner-only and developer-only screens are already marked unavailable in the catalog when they do not apply.
  if (context.isOwner === false && entry.id === 'page:system-command-center') return false;
  return Boolean(entry.page || entry.actionId);
}

/** Bookmarkable actions from the catalog: validated before a bookmark is saved or opened. */
export const FEATURE_ACTION_IDS: readonly FeatureActionId[] = [
  'newInvoice', 'newBill', 'newBills', 'newCustomer', 'newVendor', 'journalEntry', 'recordExpense',
  'importBank', 'reconcile', 'estimateToInvoice', 'bringBooks', 'severalCompanies', 'whoOwesMe', 'whoDoIOwe',
];

/** A bookmark may also point at a page or a vetted action; never at an arbitrary URL. */
export interface BookmarkTarget { page?: PinnedPage; actionId?: FeatureActionId }

export function resolveBookmarkTarget(target: BookmarkTarget): boolean {
  if (target.actionId) return FEATURE_ACTION_IDS.includes(target.actionId) && runFeatureAction(target.actionId);
  if (target.page) return useUIStore.getState().goToPage(target.page);
  return false;
}
