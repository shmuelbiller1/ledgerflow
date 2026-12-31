import { reportShared } from '../locales/areas/report-shared';
/**
 * Groups of books (DA-01): a person's own grouping of the workspaces they can open, e.g. a holding
 * and its companies, or an accountant's clients by kind. A group has a stable id, a name and its
 * members; belonging to one changes nothing in a workspace. The server keeps them
 * (src/server/services/workspaceGroupService.ts) and only ever shows members the person can open.
 * Later, reports across a group (Z-16) read each member under the person's own access.
 */
export interface WorkspaceGroup {
  id: string;
  name: string;
  /** the member workspaces, in the order chosen */
  workspaceIds: string[];
  /** Z-16: the company that owns the others, when the group is a holding structure */
  parentId?: string;
  /** Z-16: the parent's share of each other member, in percent (a member not listed: 100) */
  ownership?: Record<string, number>;
  /** Z-16: for each other member, the parent's account holding its investment in it (taken out of the total) */
  investments?: Record<string, string>;
  /** Z-16: the day the parent bought each company (YYYY-MM-DD), for goodwill: what it paid above its share of the book value then */
  acquired?: Record<string, string>;
  /** DA-01: false for a group someone else shared with you (you read it; only its owner changes it) */
  mine?: boolean;
  /** who the owner shared it with (shown to the owner only) */
  sharedWith?: Array<{ uid: string; email: string }>;
  /** who shared it (shown to the people it is shared with) */
  sharedBy?: string;
  /** Z-17: the translation rates used, by `ratesKey` (reporting currency and period), then member currency */
  rates?: Record<string, Record<string, { closing: number; average: number; historical: number }>>;
  createdAt?: string;
  updatedAt?: string;
}

export const MAX_GROUPS = 100;
export const MAX_GROUP_MEMBERS = 500;
/** DA-01: people a group can be shared with */
export const MAX_GROUP_SHARES = 50;
export const GROUP_ID = /^grp_[a-z0-9]{8,40}$/;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Why this group can't be saved, or null. */
export function groupProblem(input: { name?: unknown; workspaceIds?: unknown }): string | null {
  if (input.name !== undefined) {
    if (typeof input.name !== 'string' || !input.name.trim()) return reportShared.t('workspaceGroups.giveGroupName');
    if (input.name.trim().length > 80) return reportShared.t('workspaceGroups.groupName80CharactersMost');
  }
  if (input.workspaceIds !== undefined) {
    if (!Array.isArray(input.workspaceIds) || input.workspaceIds.some(id => typeof id !== 'string' || !id)) return reportShared.t('workspaceGroups.chooseWorkspacesGroup');
    if (new Set(input.workspaceIds).size !== input.workspaceIds.length) return reportShared.t('workspaceGroups.workspaceGroupTwice');
    if (input.workspaceIds.length > MAX_GROUP_MEMBERS) return reportShared.t('workspaceGroups.groupHoldsWorkspacesMost', { maxGroupMembers: MAX_GROUP_MEMBERS });
  }
  return null;
}

/**
 * Why the group's structure (Z-16) can't be saved, or null. The parent is one of the members; each
 * other member's share is at most 100%, with two decimals at most. Above 50% the parent controls the
 * company, so its books are added in full and the rest belongs to other owners. From 20% to 50% it is
 * an associate, on the equity method: its books are not added, the parent's investment in it grows by
 * its share of the company's equity since the day bought, and its share of the profit is added; so an
 * associate needs the parent's investment account (holding only it) and the day bought. Below 20% it is
 * an ordinary investment, left out of the group.
 */
export function structureProblem(input: { workspaceIds: string[]; parentId?: unknown; ownership?: unknown; investments?: unknown; acquired?: unknown }): string | null {
  if (input.parentId !== undefined && input.parentId !== null) {
    if (typeof input.parentId !== 'string' || !input.workspaceIds.includes(input.parentId)) return reportShared.t('workspaceGroups.parentCompanyMustBeOne');
  }
  if (input.investments !== undefined && input.investments !== null) {
    if (typeof input.investments !== 'object' || Array.isArray(input.investments)) return reportShared.t('workspaceGroups.chooseParentsInvestmentAccountEach');
    const entries = Object.entries(input.investments as Record<string, unknown>);
    if (entries.length > 0 && !input.parentId) return reportShared.t('workspaceGroups.chooseParentCompanyBeforeIts');
    for (const [id, accountId] of entries) {
      if (!input.workspaceIds.includes(id) || id === input.parentId) return reportShared.t('workspaceGroups.investmentGivenCompanyNotOne');
      if (typeof accountId !== 'string' || !accountId || accountId.length > 200) return reportShared.t('workspaceGroups.chooseParentsInvestmentAccountEach');
    }
  }
  if (input.acquired !== undefined && input.acquired !== null) {
    if (typeof input.acquired !== 'object' || Array.isArray(input.acquired)) return reportShared.t('workspaceGroups.enterDayParentBoughtEach');
    const entries = Object.entries(input.acquired as Record<string, unknown>);
    if (entries.length > 0 && !input.parentId) return reportShared.t('workspaceGroups.chooseParentCompanyBeforeDays');
    for (const [id, day] of entries) {
      if (!input.workspaceIds.includes(id) || id === input.parentId) return reportShared.t('workspaceGroups.dayBoughtGivenCompanyNot');
      if (typeof day !== 'string' || !DAY.test(day) || Number.isNaN(Date.parse(day))) return reportShared.t('workspaceGroups.dayCompanyWasBoughtDate');
    }
  }
  if (input.ownership === undefined || input.ownership === null) return null;
  if (typeof input.ownership !== 'object' || Array.isArray(input.ownership)) return reportShared.t('workspaceGroups.enterShareOwnedEachCompany');
  const entries = Object.entries(input.ownership as Record<string, unknown>);
  if (entries.length > 0 && !input.parentId) return reportShared.t('workspaceGroups.chooseParentCompanyBeforeShares');
  for (const [id, share] of entries) {
    if (!input.workspaceIds.includes(id)) return reportShared.t('workspaceGroups.shareGivenWorkspaceOutsideGroup');
    if (id === input.parentId) return reportShared.t('workspaceGroups.parentCompanyHasNoShare');
    if (typeof share !== 'number' || !Number.isFinite(share) || share > 100) return reportShared.t('workspaceGroups.sharePercentageUp100');
    if (Math.round(share * 100) / 100 !== share) return reportShared.t('workspaceGroups.shareHasTwoDecimalsMost');
    if (share < 20) return reportShared.t('workspaceGroups.companyOwnedBelow20Ordinary');
    if (share <= 50) {
      const investments = (input.investments || {}) as Record<string, string>;
      if (!investments[id] || !((input.acquired || {}) as Record<string, string>)[id]) return reportShared.t('workspaceGroups.companyOwned50LessEquity');
      if (Object.entries(investments).some(([other, acc]) => other !== id && acc === investments[id])) return reportShared.t('workspaceGroups.companyOwned50LessNeeds');
    }
  }
  return null;
}

/** Z-16: a company owned 50% or less by the group's parent (an associate, on the equity method). */
export const isAssociate = (group: Pick<WorkspaceGroup, 'parentId' | 'ownership'>, workspaceId: string) => shareOf(group, workspaceId) <= 50;

/** The parent's share of a member, in percent: 100 without a parent, for the parent, or when none is given. */
export const shareOf = (group: Pick<WorkspaceGroup, 'parentId' | 'ownership'>, workspaceId: string) =>
  group.parentId && workspaceId !== group.parentId ? group.ownership?.[workspaceId] ?? 100 : 100;

/** Z-17: rates are kept per reporting currency and period (the average depends on where it starts). */
export const ratesKey = (reportCurrency: string, startDate: string, endDate: string) => `${reportCurrency}:${startDate}:${endDate}`;
export const MAX_KEPT_RATES = 120;
const CURRENCY = /^[A-Z]{3}$/;

/** Why these rates can't be kept, or null. */
export function keptRatesProblem(input: { reportCurrency?: unknown; startDate?: unknown; endDate?: unknown; rates?: unknown }): string | null {
  if (typeof input.reportCurrency !== 'string' || !CURRENCY.test(input.reportCurrency)) return reportShared.t('workspaceGroups.sayReportingCurrencyThreeLetters');
  if (typeof input.startDate !== 'string' || !DAY.test(input.startDate) || typeof input.endDate !== 'string' || !DAY.test(input.endDate) || input.startDate > input.endDate) return reportShared.t('workspaceGroups.sayPeriodYyyyMmDd');
  if (!input.rates || typeof input.rates !== 'object' || Array.isArray(input.rates)) return reportShared.t('workspaceGroups.sendRatesCurrency');
  const entries = Object.entries(input.rates as Record<string, unknown>);
  if (entries.length === 0 || entries.length > 50) return reportShared.t('workspaceGroups.sendRatesCurrency');
  for (const [currency, r] of entries) {
    if (!CURRENCY.test(currency) || currency === input.reportCurrency) return reportShared.t('workspaceGroups.thereNoRatesKeep', { currency });
    const x = (r || {}) as Record<string, unknown>;
    if (!['closing', 'average', 'historical'].every(k => typeof x[k] === 'number' && Number.isFinite(x[k]) && (x[k] as number) > 0) || Object.keys(x).length !== 3) {
      return reportShared.t('workspaceGroups.closingAverageHistoricalRatesNumbers', { currency });
    }
  }
  return null;
}

/** The groups a workspace is in (for showing it next to the workspace's name). */
export const groupsOf = (groups: WorkspaceGroup[], workspaceId: string) => groups.filter(g => g.workspaceIds.includes(workspaceId));
