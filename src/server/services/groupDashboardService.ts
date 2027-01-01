/**
 * #1319: the 15-entity group dashboard.
 *
 * Read-only view over the existing group summary (`src/server/reports/groupReport.ts`, the same
 * access checks, translations and eliminations). It adds entity-profile identity (legal name, tax
 * ids, jurisdiction, parent workspace), an explicit 15-entity dashboard bound, intercompany
 * matched/unmatched counts and warnings, and nothing that posts or changes a book.
 */
import type { Firestore } from '../db/firestore';
import { canReadGroup, openable } from './workspaceGroupService';
import {
  GroupReportError,
  groupSummary,
  type GroupFigures,
  type GroupSummary,
  type TranslationRates,
} from '../reports/groupReport';
import type { EntityProfiles } from '../../lib/entityProfiles';
import { monthCloseState, type MonthCloseState, type PeriodLockSettings } from '../../lib/periodLock';

export const GROUP_DASHBOARD_MAX_ENTITIES = 50;
export const GROUP_DASHBOARD_LIMIT_MESSAGE = `This dashboard shows up to ${GROUP_DASHBOARD_MAX_ENTITIES} entities in one group. Remove members or use Group Summary for a larger group.`;

export interface GroupDashboardCloseStatus {
  month: string;
  /** `worlds-closed`: the workspace itself is open, but at least one Path B world value is closed for the month. */
  state: MonthCloseState | 'worlds-closed';
  closedThrough: string;
}

export interface GroupDashboardProfile {
  legalName?: string;
  taxIds?: Array<{ country: string; kind: string; value: string }>;
  jurisdiction?: string;
  parentCompanyWorkspaceId?: string;
  labelProfileCount?: number;
}

export interface GroupDashboardMember {
  workspaceId: string;
  name: string;
  currency: string;
  figures: GroupFigures;
  translated?: GroupFigures & { cta: number };
  isBalanced: boolean;
  share: number;
  associate?: boolean;
  profile: GroupDashboardProfile | null;
  closeStatus?: GroupDashboardCloseStatus;
}

export interface GroupDashboard {
  group: { id: string; name: string; entityCount: number; limit: number };
  startDate: string;
  endDate: string;
  reportingCurrency: string | null;
  parent: { workspaceId: string; name: string } | null;
  members: GroupDashboardMember[];
  total: (GroupFigures & {
    currency: string;
    cta: number;
    eliminated: NonNullable<GroupSummary['total']>['eliminated'];
  }) | null;
  intercompany: { matched: number; unmatchedCount: number };
  notIncluded: number;
  warnings: string[];
}

/** The dashboard supports up to 50 entities (covering 15+ groups); larger groups stay on Group Summary. */
export function groupDashboardProblem(entityCount: number): string | null {
  if (!Number.isInteger(entityCount) || entityCount < 1) return 'Choose a group with at least one entity';
  if (entityCount > GROUP_DASHBOARD_MAX_ENTITIES) return GROUP_DASHBOARD_LIMIT_MESSAGE;
  return null;
}

/** Map one workspace's stored entity profiles into the safe dashboard identity fields (no logos). */
export function dashboardProfileOf(profiles: EntityProfiles | undefined): GroupDashboardProfile | null {
  const books = profiles?.books;
  if (!books) return null;
  const firstCountry = books.address?.country || books.taxIds?.[0]?.country;
  const labelProfileCount = profiles?.labels ? Object.keys(profiles.labels).length : 0;
  return {
    ...(books.legalName ? { legalName: books.legalName } : {}),
    ...(books.taxIds?.length ? { taxIds: books.taxIds.map(t => ({ country: t.country, kind: t.kind, value: t.value })) } : {}),
    ...(firstCountry ? { jurisdiction: firstCountry } : {}),
    ...(books.parentCompanyWorkspaceId ? { parentCompanyWorkspaceId: books.parentCompanyWorkspaceId } : {}),
    ...(labelProfileCount ? { labelProfileCount } : {}),
  };
}

/** Pure mapping from the existing group summary and member profiles to the dashboard answer. */
function dashboardCloseState(month: string, locks: PeriodLockSettings): MonthCloseState | 'worlds-closed' {
  const base = monthCloseState(month, locks);
  if (base !== 'open') return base;
  const worldLocks = Object.values(locks.worldPeriodLocks || {});
  const anyWorldClosed = worldLocks.some(own => own && monthCloseState(month, {
    uid: locks.uid, roles: locks.roles, members: locks.members, admins: locks.admins,
    lockDate: own.lockDate ?? null, softLockDate: own.softLockDate ?? null, lockException: own.lockException ?? null,
  }) !== 'open');
  return anyWorldClosed ? 'worlds-closed' : base;
}

export function buildGroupDashboard(
  summary: GroupSummary,
  profiles: Readonly<Record<string, GroupDashboardProfile | null | undefined>> = {},
  reportingCurrency: string | null = null,
  workspaceLocks: Readonly<Record<string, PeriodLockSettings | undefined>> = {},
  closeMonth?: string,
): GroupDashboard {
  const month = closeMonth || summary.endDate.slice(0, 7);
  const members: GroupDashboardMember[] = summary.members.map(m => {
    const locks = workspaceLocks[m.workspaceId];
    const closedThrough = locks
      ? [locks.lockDate || '', locks.softLockDate || '', ...Object.values(locks.worldPeriodLocks || {}).flatMap(w => [w?.lockDate || '', w?.softLockDate || ''])].reduce((latest, value) => (value > latest ? value : latest), '')
      : '';
    return {
    workspaceId: m.workspaceId,
    name: m.name,
    currency: m.currency,
    figures: {
      income: m.income, cogs: m.cogs, grossProfit: m.grossProfit, expense: m.expense,
      netIncome: m.netIncome, totalAssets: m.totalAssets, totalLiabilities: m.totalLiabilities, totalEquity: m.totalEquity,
    },
    ...(m.translated ? {
      translated: {
        income: m.translated.income, cogs: m.translated.cogs, grossProfit: m.translated.grossProfit,
        expense: m.translated.expense, netIncome: m.translated.netIncome, totalAssets: m.translated.totalAssets,
        totalLiabilities: m.translated.totalLiabilities, totalEquity: m.translated.totalEquity, cta: m.translated.cta,
      },
    } : {}),
    isBalanced: m.isBalanced,
    share: m.share,
    ...(m.associate ? { associate: true } : {}),
    profile: profiles[m.workspaceId] ?? null,
    ...(locks ? { closeStatus: { month, state: dashboardCloseState(month, locks), closedThrough } } : {}),
    };
  });
  const warnings: string[] = [];
  if (summary.notIncluded > 0) {
    warnings.push(`${summary.notIncluded} group member(s) are not open to you and are left out of these figures.`);
  }
  if (!summary.total) {
    warnings.push('No single-currency total: choose a reporting currency and enter the translation rates for every other currency.');
  }
  if (summary.intercompany.unmatched.length > 0) {
    warnings.push(`${summary.intercompany.unmatched.length} intercompany entry(ies) have no matched counterparty; see Group Summary for the reasons.`);
  }
  if (members.some(m => !m.isBalanced)) warnings.push('One or more member books are not balanced for this period.');
  return {
    group: {
      id: summary.group.id,
      name: summary.group.name,
      entityCount: summary.members.length,
      limit: GROUP_DASHBOARD_MAX_ENTITIES,
    },
    startDate: summary.startDate,
    endDate: summary.endDate,
    reportingCurrency,
    parent: summary.parent,
    members,
    total: summary.total ? {
      income: summary.total.income, cogs: summary.total.cogs, grossProfit: summary.total.grossProfit,
      expense: summary.total.expense, netIncome: summary.total.netIncome, totalAssets: summary.total.totalAssets,
      totalLiabilities: summary.total.totalLiabilities, totalEquity: summary.total.totalEquity,
      currency: summary.total.currency, cta: summary.total.cta, eliminated: summary.total.eliminated,
    } : null,
    intercompany: { matched: summary.intercompany.matched, unmatchedCount: summary.intercompany.unmatched.length },
    notIncluded: summary.notIncluded,
    warnings,
  };
}

export interface GroupDashboardInput {
  uid: string;
  groupId: string;
  startDate: string;
  endDate: string;
  reportCurrency?: string;
  rates?: Record<string, TranslationRates>;
}

/**
 * Load the dashboard for a group the caller may read, under the caller's own access to each book.
 * Refuses groups over the dashboard bound (50 entities) before reading any member books.
 */
export async function loadGroupDashboard(db: Firestore, input: GroupDashboardInput): Promise<GroupDashboard> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(input.endDate)) {
    throw new GroupReportError(400, 'Choose the period (YYYY-MM-DD)');
  }
  if (input.startDate > input.endDate) throw new GroupReportError(400, 'The period starts after it ends');
  const groupData = (await db.collection('workspaceGroups').doc(input.groupId).get()).data();
  if (!groupData || !canReadGroup(groupData, input.uid)) throw new GroupReportError(404, 'Group not found');
  const ids = Array.isArray(groupData.workspaceIds) ? groupData.workspaceIds as string[] : [];
  const open = await openable(db, input.uid);
  const visibleCount = ids.filter(id => open.has(id)).length;
  // Count the stored members for the bound so a hidden member cannot silently bypass the limit,
  // while the group report itself still tells the caller how many visible members are left out.
  const problem = groupDashboardProblem(ids.length || visibleCount);
  if (problem) throw new GroupReportError(400, problem);
  const summary = await groupSummary(db, {
    uid: input.uid, groupId: input.groupId, startDate: input.startDate, endDate: input.endDate,
    ...(input.reportCurrency ? { reportCurrency: input.reportCurrency.toUpperCase() } : {}),
    ...(input.rates ? { rates: input.rates } : {}),
  });
  const memberIds = summary.members.map(m => m.workspaceId);
  const snapshots = memberIds.length ? await db.getAll(...memberIds.map(id => db.collection('workspaces').doc(id))) : [];
  const profiles: Record<string, GroupDashboardProfile | null> = {};
  const locks: Record<string, PeriodLockSettings> = {};
  snapshots.forEach((snap, i) => {
    if (!snap?.exists) return;
    const data = snap.data() as (PeriodLockSettings & { entityProfiles?: EntityProfiles }) | undefined;
    profiles[memberIds[i]] = dashboardProfileOf(data?.entityProfiles);
    if (data) locks[memberIds[i]] = data;
  });
  return buildGroupDashboard(summary, profiles, input.reportCurrency ? input.reportCurrency.toUpperCase() : null, locks, input.endDate.slice(0, 7));
}
