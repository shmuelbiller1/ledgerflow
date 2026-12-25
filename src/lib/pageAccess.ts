import { SCREEN_ACCESS_IDS, OWNER_ONLY_SCREEN_IDS, DEVELOPER_ONLY_SCREEN_IDS, SCREEN_MODULE_TABS } from '../config/screenAccess';
import { workspaceActor } from './guestActor';
import { RECORD_TABS, NEW_RECORD_TABS, type NewRecordType, type RecordRef } from './recordLinks';
import type { Modules } from './modules';
import type { PinnedPage } from './pinnedPages';
import type { WorkspaceRole } from '../hooks/useCurrentRole';
import { useAuthStore } from '../stores/useAuthStore';
import { pageAccessWords } from '../locales/areas/page-access';
import type { Language } from '../locales/config';

/**
 * The one page-access rule: a page opens only when its tab is registered and the current role is
 * allowed to see it. Owner-only, developer-only and switched-off module pages stay closed, whatever
 * entry point asked for them (pin, Alt+number, bookmark, typed hash/URL, palette).
 */
export type PageAccessReason = 'unknown-page' | 'owner-only' | 'developer-only' | 'module-off' | 'role-cannot-edit';

export interface PageAccessContext {
  role: string | null | undefined;
  isAdmin: boolean;
  developerMode: boolean;
  modules?: Modules;
}

export interface PageAccessResult {
  allowed: boolean;
  reason?: PageAccessReason;
  /** The page the person asked for, or the page that holds the denied record/action. */
  page: PinnedPage;
}

type RegisteredTab = {
  id: string;
  requiresOwner?: boolean;
  developerOnly?: boolean;
};

/** Whether the person's role may change records. Viewers can open pages and search, not create. */
export function canRoleEdit(role: string | null | undefined): boolean {
  return role !== 'viewer';
}

const ROLES = new Set<WorkspaceRole>(['owner', 'accountant', 'bookkeeper', 'viewer']);

/** The selected workspace's role for the current actor, read directly for navigation actions. */
export function currentPageAccessContext(developerMode: boolean): PageAccessContext {
  const auth = useAuthStore.getState();
  const workspace = auth.getCurrentWorkspace();
  const actor = workspaceActor(auth);
  let role: WorkspaceRole = 'viewer';
  if (workspace && actor) {
    if (workspace.uid === actor.uid) role = 'owner';
    else {
      const saved = workspace.roles?.[actor.uid];
      role = saved && ROLES.has(saved as WorkspaceRole) ? (saved as WorkspaceRole) : 'viewer';
    }
  }
  return { role, isAdmin: auth.isAdmin, developerMode, modules: workspace?.modules };
}

function registeredTab(tabId: string): RegisteredTab | undefined {
  if (!SCREEN_ACCESS_IDS.includes(tabId)) return undefined;
  return { id: tabId, requiresOwner: OWNER_ONLY_SCREEN_IDS.has(tabId), developerOnly: DEVELOPER_ONLY_SCREEN_IDS.has(tabId) };
}

/** Check a page request against the shared rule. Unknown tabs never open. */
export function checkPageAccess(page: PinnedPage, context: PageAccessContext): PageAccessResult {
  const tab = registeredTab(page.tab);
  if (!tab) return { allowed: false, reason: 'unknown-page', page };

  const moduleId = SCREEN_MODULE_TABS[page.tab];
  const visible = (!tab.requiresOwner || context.isAdmin)
    && (!tab.developerOnly || context.developerMode)
    && (!moduleId || context.modules?.[moduleId] !== false);
  if (visible) return { allowed: true, page };

  const reason: PageAccessReason =
    tab.requiresOwner && !context.isAdmin ? 'owner-only'
      : tab.developerOnly && !context.developerMode ? 'developer-only'
        : 'module-off';
  return { allowed: false, reason, page };
}

/** A creation link/action needs a visible destination page and a role that may edit. */
export function checkNewRecordAccess(type: NewRecordType, context: PageAccessContext): PageAccessResult {
  const page: PinnedPage = { tab: NEW_RECORD_TABS[type] };
  const pageAccess = checkPageAccess(page, context);
  if (!pageAccess.allowed) return pageAccess;
  if (!canRoleEdit(context.role)) return { allowed: false, reason: 'role-cannot-edit', page };
  return { allowed: true, page };
}

/** A record link/action opens only when the record's own screen is visible to this role. */
export function checkRecordAccess(record: RecordRef, context: PageAccessContext): PageAccessResult {
  const tab = RECORD_TABS[record.type];
  if (!tab) return { allowed: false, reason: 'unknown-page', page: { tab: record.type } };
  return checkPageAccess({ tab }, context);
}

/** Typed hash/URL targets include the base screen, its record and its "new" creation form. */
export function checkHashAccess(
  tab: string,
  record: RecordRef | undefined,
  create: NewRecordType | undefined,
  context: PageAccessContext,
): PageAccessResult {
  const pageAccess = checkPageAccess({ tab }, context);
  if (!pageAccess.allowed) return pageAccess;
  if (create) {
    const createAccess = checkNewRecordAccess(create, context);
    if (!createAccess.allowed) return createAccess;
  }
  if (record) {
    const recordAccess = checkRecordAccess(record, context);
    if (!recordAccess.allowed) return recordAccess;
  }
  return { allowed: true, page: { tab } };
}

const PAGE_LABEL_SUFFIXES: Readonly<Record<string, string>> = {
  'system-command-center': 'systemCommandCenter', 'purchase-orders': 'purchaseOrders', 'petty-cash': 'pettyCash',
  'query-builder': 'queryBuilder', estimates: 'estimates', payroll: 'payroll', assets: 'assets', loans: 'loans',
  intercompany: 'intercompany', forecaster: 'forecaster', inventory: 'inventory', projects: 'projects', budgets: 'budgets',
};

/** The clear refusal message shown for a blocked request, in the current language. */
export function pageAccessMessage(result: PageAccessResult, language: Language): string {
  if (result.reason === 'role-cannot-edit') return pageAccessWords.t('pageAccess.editRefused', undefined, language);
  if (result.reason === 'unknown-page') return pageAccessWords.t('pageAccess.notAvailable', undefined, language);
  const suffix = PAGE_LABEL_SUFFIXES[result.page.tab];
  const key = suffix ? `pageAccess.page.${suffix}` as Parameters<typeof pageAccessWords.t>[0] : null;
  const label = key ? pageAccessWords.t(key, undefined, language) : result.page.tab;
  return pageAccessWords.t('pageAccess.refused', { page: label }, language);
}
