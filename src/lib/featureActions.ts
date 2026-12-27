import { useUIStore } from '../stores/useUIStore';
import { FEATURE_ROLES, type FeatureActionId, type FeatureAreaId, type FeatureEntry, type FeaturePermission, type FeatureRole } from './featureSearch';
import { NEW_RECORD_TABS, type NewRecordType } from './recordLinks';
import type { PinnedPage } from './pinnedPages';

/** Whether the person's role may change records. Viewers can open pages and search, not create. */
export function featureRoleCanEdit(role: string | null | undefined): boolean {
  return role !== 'viewer';
}

/** One place that defines every catalog action: its business area, destination and permission needs. */
export interface FeatureActionSpec {
  id: FeatureActionId;
  kind: 'action' | 'page';
  area: FeatureAreaId;
  record?: NewRecordType;
  page?: PinnedPage;
  needsEdit?: boolean;
  needsOwner?: boolean;
  moduleId?: string;
}

/**
 * Existing screen actions exposed by search, quick links and bookmarks. The catalog, the click
 * handler, bookmarks and the permission metadata all read this list, never a second copy.
 */
export const FEATURE_ACTION_SPECS: readonly FeatureActionSpec[] = [
  { id: 'newInvoice', kind: 'action', area: 'sales', record: 'invoice', needsEdit: true },
  { id: 'newEstimate', kind: 'action', area: 'sales', record: 'estimate', needsEdit: true },
  { id: 'newBill', kind: 'action', area: 'purchases', record: 'bill', needsEdit: true },
  { id: 'newBills', kind: 'action', area: 'purchases', record: 'bills', needsEdit: true },
  { id: 'newPurchaseOrder', kind: 'action', area: 'purchases', record: 'purchaseOrder', needsEdit: true },
  { id: 'newExpenseClaim', kind: 'action', area: 'purchases', record: 'expenseClaim', needsEdit: true },
  { id: 'newCustomer', kind: 'action', area: 'sales', record: 'customer', needsEdit: true },
  { id: 'newVendor', kind: 'action', area: 'purchases', record: 'vendor', needsEdit: true },
  { id: 'journalEntry', kind: 'action', area: 'accounting', record: 'journalEntry', needsEdit: true },
  { id: 'recordExpense', kind: 'action', area: 'accounting', needsEdit: true },
  { id: 'importBank', kind: 'action', area: 'banking', needsEdit: true },
  { id: 'reconcile', kind: 'page', area: 'banking', page: { tab: 'reconciliation' } },
  { id: 'estimateToInvoice', kind: 'page', area: 'sales', page: { tab: 'estimates' }, moduleId: 'estimates' },
  { id: 'bringBooks', kind: 'action', area: 'accounting', needsEdit: true },
  { id: 'severalCompanies', kind: 'page', area: 'settings', page: { tab: 'settings', sub: 'groups' } },
  { id: 'whoOwesMe', kind: 'page', area: 'sales', page: { tab: 'reports', sub: 'ar-aging' } },
  { id: 'whoDoIOwe', kind: 'page', area: 'purchases', page: { tab: 'reports', sub: 'ap-aging' } },
];

export const FEATURE_ACTION_IDS: readonly FeatureActionId[] = FEATURE_ACTION_SPECS.map(spec => spec.id);

const FEATURE_ACTION_SPEC_BY_ID = new Map<FeatureActionId, FeatureActionSpec>(FEATURE_ACTION_SPECS.map(spec => [spec.id, spec]));

export function actionSpec(actionId: FeatureActionId): FeatureActionSpec | undefined {
  return FEATURE_ACTION_SPEC_BY_ID.get(actionId);
}

export function actionDestinationTab(actionId: FeatureActionId): string {
  const spec = FEATURE_ACTION_SPEC_BY_ID.get(actionId);
  if (spec?.record) return NEW_RECORD_TABS[spec.record];
  if (actionId === 'recordExpense') return 'transactions';
  if (actionId === 'importBank') return 'banking';
  if (actionId === 'bringBooks') return 'settings';
  return spec?.page?.tab || 'dashboard';
}

/** Which permissions an action needs. */
export function actionNeedsEdit(actionId: FeatureActionId): boolean {
  const spec = FEATURE_ACTION_SPEC_BY_ID.get(actionId);
  return Boolean(spec?.needsEdit || spec?.record);
}

/** The role, owner and edit requirements an action entry carries into the inventory. */
export function featurePermissionForAction(spec: FeatureActionSpec): FeaturePermission {
  const ownerOnly = Boolean(spec.needsOwner);
  const editRequired = Boolean(spec.needsEdit || spec.record);
  const roles: FeatureRole[] = ownerOnly ? ['owner'] : editRequired ? ['owner', 'accountant', 'bookkeeper'] : [...FEATURE_ROLES];
  return { roles, ownerOnly, developerOnly: false, editRequired };
}

/** Open exactly the screen or action behind a catalog entry. Never saves or posts by itself. */
export function runFeatureAction(actionId: FeatureActionId): boolean {
  const ui = useUIStore.getState();
  const spec = FEATURE_ACTION_SPEC_BY_ID.get(actionId);
  if (!spec) return false;
  if (spec.record) {
    ui.openNewRecord(spec.record);
    return true;
  }
  if (actionId === 'recordExpense') { ui.setQuickEntryOpen(true); return true; }
  if (actionId === 'importBank') { ui.setImporterOpen(true); return true; }
  if (actionId === 'bringBooks') { (ui as typeof ui & { setQBOMigrationOpen: (value: boolean) => void }).setQBOMigrationOpen(true); return true; }
  if (spec.page) { ui.goToPage(spec.page); return true; }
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

/** A bookmark may also point at a page or a vetted action; never at an arbitrary URL. */
export interface BookmarkTarget { page?: PinnedPage; actionId?: FeatureActionId }

export function resolveBookmarkTarget(target: BookmarkTarget): boolean {
  if (target.actionId) return FEATURE_ACTION_IDS.includes(target.actionId) && runFeatureAction(target.actionId);
  if (target.page) { useUIStore.getState().goToPage(target.page); return true; }
  return false;
}
