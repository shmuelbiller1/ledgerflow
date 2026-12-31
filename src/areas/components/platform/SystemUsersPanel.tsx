
import { Users, Wrench } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { cn } from '../../lib/utils';

import { Labelled } from '../ui/Labelled';
import { TanStackDataGrid } from '../ui/TanStackDataGrid';
import { EmptyState } from '../ui/EmptyState';
import type { ColumnDef } from '@tanstack/react-table';

import type { SystemCommandCenterModel } from './SystemCommandCenter';
import { adminWords } from '../../locales/areas/admin';
import { useArea } from '../../locales/useArea';
import { screenLocale } from '../../lib/monthTitle';
export function SystemUsersPanel({ model }: { model: SystemCommandCenterModel }) {
 const t = useArea(adminWords);
 const { usersList, usersError, editingUser, setEditingUser, savingUser, userFormState, setUserFormState, startEditingUser, handleSaveUser, suspendingUid, handleSuspendUser, handleReactivateUser, usersQuery, setUsersFilter, usersNextStartAfter, usersCounts, loadMoreUsers, loadingUsers, userDetail, userDetailError, loadingUserDetail, openUserDetail, closeUserDetail } = model;

  /**
   * One row per platform user: who they are, their role, their directory state, and the explicit
   * operations — Modify (role), Suspend/Reactivate (#1335 E3/E5). The old "Custom Limit"/"Compute
   * Limit" columns and the "Unlimit (God Mode)"/"Restrict" presets are gone: the server never
   * enforced those per-user fields (E15 trace — no reader exists), so showing or editing them
   * implied limits that did nothing.
   *
   * B1: filters and search go to the directory server-side (the grid's search box is wired
   * through a debounce), "Load more" follows the keyset cursor, and the caption reports the
   * response's own counts instead of a hardcoded page-size caveat.
   */

  // Mirrors PLAN_IDS in adminDirectoryRoutes.ts (the server rejects anything else).
  const PLAN_FILTERS = ['free', 'growth', 'pro', 'enterprise'] as const;
  const [searchDraft, setSearchDraft] = useState(usersQuery.search);
  const lastPushedSearch = useRef(usersQuery.search);
  useEffect(() => {
    if (searchDraft === lastPushedSearch.current) return;
    const timer = setTimeout(() => {
      lastPushedSearch.current = searchDraft;
      setUsersFilter({ search: searchDraft });
    }, 300);
    return () => clearTimeout(timer);
  }, [searchDraft, setUsersFilter]);
  const columns: ColumnDef<(typeof usersList)[number], unknown>[] = [
    { id: 'user', accessorFn: row => `${row.email || t('systemUsersPanel.unknownEmail')} ${row.uid}`, header: t('systemUsersPanel.userDetails'), cell: info => {
      const row = info.row.original as (typeof usersList)[number];
      return (
        <span className="flex flex-col">
          <span className="text-xs font-bold break-all">{row.email || t('systemUsersPanel.unknownEmail')}</span>
          <span className="text-xs font-mono text-[var(--muted)] break-all">{row.uid}</span>
        </span>
      );
    } },
    { id: 'role', accessorFn: row => row.role || 'client', header: t('adminOperationsPanel.role'), cell: info => (
      <span className={cn(
        'text-xs font-black tracking-widest uppercase px-2 py-0.5 rounded-full border',
        info.getValue() === 'admin' ? 'bg-[var(--brass)]/10 text-[var(--brass-text)] border-[var(--brass)]/20' : 'bg-[var(--surface)] text-[var(--muted)] border-[var(--line)]',
      )}>{String(info.getValue())}</span>
    ) },
    { id: 'status', accessorFn: row => row.accountState || 'active', header: t('systemTelemetryPanel.status'), cell: info => {
      const state = String(info.getValue());
      const styles: Record<string, string> = {
        active: 'bg-[var(--pos)]/10 text-[var(--pos)] border-[var(--pos)]/30',
        suspended: 'bg-[var(--neg)]/10 text-[var(--neg)] border-[var(--neg)]/30',
        unprovisioned: 'bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn-line)]',
        deleted: 'bg-[var(--surface)] text-[var(--muted)] border-[var(--line)]',
      };
      return <span className={cn(
        'text-xs font-black tracking-widest uppercase px-2 py-0.5 rounded-full border',
        styles[state] || styles.deleted,
      )}>{state}</span>;
    } },
    { id: 'updatedAt', accessorFn: row => row.updatedAt || '', header: t('systemUsersPanel.lastUpdated'), cell: info => {
      // E2: distinguish "the directory does not know" from a real timestamp.
      const raw = String(info.getValue());
      if (!raw) return <span className="text-xs text-[var(--muted)]">{t('systemUsersPanel.unknown')}</span>;
      const when = new Date(raw);
      if (Number.isNaN(when.getTime())) return <span className="text-xs text-[var(--muted)]">{t('systemUsersPanel.unknown')}</span>;
      return <span className="text-xs font-mono text-[var(--muted)]">{when.toLocaleString(screenLocale())}</span>;
    } },
    { id: 'actions', header: t('systemUsersPanel.actions'), cell: info => {
      const row = info.row.original as (typeof usersList)[number];
      const busy = suspendingUid !== null;
      const state = row.accountState || 'active';
      return (
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void openUserDetail(row.uid)}
            className="px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider border border-[var(--brass)]/30 bg-[var(--brass)]/5 text-[var(--brass-text)] hover:bg-[var(--brass)]/10 transition-all"
          >
            {t('systemUsersPanel.details')}
          </button>
          <button
            type="button"
            onClick={() => startEditingUser(row)}
            className="px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:bg-[var(--ink)] transition-all"
          >
            {t('systemUsersPanel.modify')}
          </button>
          {state === 'suspended' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleReactivateUser(row)}
              className="px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider border border-[var(--pos)]/30 bg-[var(--pos)]/10 text-[var(--pos)] hover:bg-[var(--pos)]/10 transition-all disabled:opacity-50"
            >
              {busy ? t('systemUsersPanel.working') : t('systemUsersPanel.reactivate')}
            </button>
          ) : state === 'active' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSuspendUser(row)}
              className="px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider border border-[var(--neg)]/30 bg-[var(--neg)]/10 text-[var(--neg)] hover:bg-[var(--neg)]/10 transition-all disabled:opacity-50"
            >
              {busy ? t('systemUsersPanel.working') : t('systemUsersPanel.suspend')}
            </button>
          ) : null}
        </div>
      );
    } },
  ];
 return (<div className="grid grid-cols-1 xl:grid-cols-3 gap-8">
              <div className="xl:col-span-2 space-y-8">
                <div className="bg-[var(--surface)] border border-[var(--line)] rounded-xl shadow-3xs overflow-hidden">
                  <div className="p-4 md:p-6 border-b border-[var(--line)] flex items-center justify-between bg-[var(--ink)]">
                    <div className="flex items-center gap-3">
                      <Users aria-hidden="true" size={16} className="text-[var(--muted)]" />
                      <h2 className="text-xs font-black uppercase tracking-widest text-[var(--text)]">{t('systemUsersPanel.platformUserLedger')}</h2>
                    </div>
                  </div>
                  <div className="px-4 pt-4 flex flex-wrap items-end gap-3">
                    <label className="flex flex-col gap-1">
                      <span className="text-xs font-black uppercase tracking-widest text-[var(--muted)]">{t('adminOperationsPanel.role')}</span>
                      <select
                        value={usersQuery.role}
                        onChange={e => setUsersFilter({ role: e.target.value })}
                        className="input-field h-9 bg-[var(--ink)] border border-[var(--line)] rounded-lg px-2 text-xs font-bold text-[var(--text)]"
                      >
                        <option value="">{t('systemUsersPanel.anyRole')}</option>
                        <option value="client">{t('systemUsersPanel.client')}</option>
                        <option value="admin">{t('systemUsersPanel.admin')}</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-xs font-black uppercase tracking-widest text-[var(--muted)]">{t('systemTelemetryPanel.status')}</span>
                      <select
                        value={usersQuery.status}
                        onChange={e => setUsersFilter({ status: e.target.value })}
                        className="input-field h-9 bg-[var(--ink)] border border-[var(--line)] rounded-lg px-2 text-xs font-bold text-[var(--text)]"
                      >
                        <option value="">{t('systemUsersPanel.anyStatus')}</option>
                        <option value="active">{t('systemUsersPanel.active')}</option>
                        <option value="suspended">{t('systemUsersPanel.suspended')}</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-xs font-black uppercase tracking-widest text-[var(--muted)]">{t('systemUsersPanel.grant')}</span>
                      <select
                        value={usersQuery.grant}
                        onChange={e => setUsersFilter({ grant: e.target.value })}
                        className="input-field h-9 bg-[var(--ink)] border border-[var(--line)] rounded-lg px-2 text-xs font-bold text-[var(--text)]"
                      >
                        <option value="">{t('systemUsersPanel.anyGrant')}</option>
                        <option value="active">{t('systemUsersPanel.activeGrantAnyKind')}</option>
                        <option value="tester">{t('systemUsersPanel.testerGrant')}</option>
                        <option value="complimentary">{t('systemUsersPanel.complimentaryGrant')}</option>
                        <option value="none">{t('systemUsersPanel.noGrant')}</option>
                      </select>
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-xs font-black uppercase tracking-widest text-[var(--muted)]">{t('grantManagementPanel.plan')}</span>
                      <select
                        value={usersQuery.plan}
                        onChange={e => setUsersFilter({ plan: e.target.value })}
                        className="input-field h-9 bg-[var(--ink)] border border-[var(--line)] rounded-lg px-2 text-xs font-bold text-[var(--text)]"
                      >
                        <option value="">{t('systemUsersPanel.anyPlan')}</option>
                        {PLAN_FILTERS.map(id => <option key={id} value={id}>{id}</option>)}
                      </select>
                    </label>
                    {(usersQuery.role || usersQuery.status || usersQuery.grant || usersQuery.plan || usersQuery.search) ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSearchDraft('');
                          lastPushedSearch.current = '';
                          setUsersFilter({ role: '', status: '', grant: '', plan: '', search: '' });
                        }}
                        className="h-9 px-3 rounded-lg border border-[var(--line)] text-xs font-black uppercase tracking-widest text-[var(--muted)] hover:bg-[var(--ink)] transition-all"
                      >
                        {t('systemUsersPanel.resetFilters')}
                      </button>
                    ) : null}
                  </div>
                  <p className="px-4 pt-3 text-sm text-[var(--muted)]">
                    {usersCounts ? usersCounts.orphaned > 0 ? usersQuery.role || usersQuery.status || usersQuery.grant || usersQuery.plan || usersQuery.search ? t('systemUsersPanel.showingLoadedProfilesOrphanedIdentities', { count: usersList.length, profiles: usersCounts.profiles, orphaned: usersCounts.orphaned }) : t('systemUsersPanel.showingLoadedProfilesOrphanedIdentities2', { count: usersList.length, profiles: usersCounts.profiles, orphaned: usersCounts.orphaned }) : usersQuery.role || usersQuery.status || usersQuery.grant || usersQuery.plan || usersQuery.search ? t('systemUsersPanel.showingLoadedProfilesFilteredView', { count: usersList.length, profiles: usersCounts.profiles }) : t('systemUsersPanel.showingLoadedProfiles', { count: usersList.length, profiles: usersCounts.profiles }) : usersQuery.role || usersQuery.status || usersQuery.grant || usersQuery.plan || usersQuery.search ? t('systemUsersPanel.showingProfilesFilteredViewCounts', { count: usersList.length }) : t('systemUsersPanel.showingProfiles', { count: usersList.length })}{usersNextStartAfter ? ` ${t('systemUsersPanel.morePagesAvailableBelow')}` : ''}
                  </p>
                  {usersError && <p role="alert" className="p-4 text-sm text-[var(--neg)]">{usersError}</p>}
                  {!usersError && <TanStackDataGrid
                    caption={t('systemUsersPanel.platformUsers')}
                    data={usersList}
                    columns={columns}
                    rowHeaderColumn="user"
                    pageSize={25}
                    searchPlaceholder={t('systemUsersPanel.searchEmailIdServerSide')}
                    searchLabel={t('systemUsersPanel.searchPlatformUsers')}
                    searchValue={searchDraft}
                    onSearchChange={setSearchDraft}
                    columnScope="platform-users"
                    columnLabel={t('systemUsersPanel.platformUsersColumns')}
                    columnNames={[t('systemUsersPanel.userDetails'), t('adminOperationsPanel.role'), t('systemTelemetryPanel.status'), t('systemUsersPanel.lastUpdated'), t('systemUsersPanel.actions')]}
                    emptyState={<EmptyState title={t('systemUsersPanel.noUserRecordsYet')} description={t('systemUsersPanel.usersAppearHereWhenThey')} />}
                    filteredEmptyState={<EmptyState title={t('systemUsersPanel.noUserMatchesYourSearch')} description={t('systemUsersPanel.tryAnotherEmailRoleId')} />}
                  />}
                  {usersNextStartAfter ? (
                    <div className="p-4 border-t border-[var(--line)]">
                      <button
                        type="button"
                        onClick={() => loadMoreUsers()}
                        disabled={loadingUsers}
                        className="w-full py-2.5 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-xs font-black uppercase tracking-widest text-[var(--muted)] hover:bg-[var(--ink)] transition-all disabled:opacity-50"
                      >
                        {loadingUsers ? t('adminOperationsPanel.loading') : t('systemUsersPanel.loadMoreLoaded', { count: usersList.length })}
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>

              {/* B2: canonical per-person detail — identity, grants, workspaces, drift */}
              <div className="xl:col-span-1 space-y-6">
                {userDetail ? (
                  <div className="bg-[var(--surface)] border border-[var(--brass)] rounded-xl p-6 shadow-xl">
                    <div className="flex items-start justify-between gap-3 mb-4 pb-4 border-b border-[var(--line)]">
                      <div>
                        <h2 className="text-xs font-black uppercase tracking-widest text-[var(--brass-text)]">{t('systemUsersPanel.directoryDetail')}</h2>
                        <div className="flex flex-col mt-1">
                          <span className="text-xs font-bold text-[var(--text)]">{userDetail.user.email || t('systemUsersPanel.unknownEmail')}</span>
                          <span className="text-xs font-mono text-[var(--muted)] break-all">{userDetail.user.uid}</span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => closeUserDetail()}
                        className="px-3 py-1.5 rounded-lg text-xs font-black uppercase tracking-wider border border-[var(--line)] text-[var(--muted)] hover:bg-[var(--ink)] transition-all"
                      >
                        {t('systemArchitecture.close')}
                      </button>
                    </div>
                    {loadingUserDetail ? (
                      <p className="text-sm text-[var(--muted)]">{t('systemUsersPanel.loadingDirectoryDetail')}</p>
                    ) : userDetailError ? (
                      <p role="alert" className="text-sm text-[var(--neg)]">{userDetailError}</p>
                    ) : (
                      <div className="space-y-5 text-xs">
                        <section>
                          <h3 className="font-black uppercase tracking-widest text-[var(--muted)] mb-2">{t('systemUsersPanel.identityRole')}</h3>
                          <ul className="space-y-1 text-[var(--text)]">
                            <li>{userDetail.user.isAdmin ? t('systemUsersPanel.directoryStateRoleAdminIndex', { accountState: userDetail.user.accountState, role: userDetail.user.role }) : t('systemUsersPanel.directoryStateRole', { accountState: userDetail.user.accountState, role: userDetail.user.role })}</li>
                            <li>{t('systemUsersPanel.registeredLastUpdated', { createdAt: userDetail.user.createdAt || t('systemUsersPanel.unknown'), updatedAt: userDetail.user.updatedAt || t('systemUsersPanel.unknown') })}</li>
                            <li>{userDetail.user.auth.emailVerified === null ? t('systemUsersPanel.emailVerifiedUnavailable') : userDetail.user.auth.emailVerified ? t('systemUsersPanel.emailVerifiedYes') : t('systemUsersPanel.emailVerifiedNo')}{` ${t('systemUsersPanel.provider', { provider: userDetail.user.auth.provider || t('adminOperationsPanel.unavailable') })}`}{userDetail.user.auth.mfaEnrolled === null ? ` ${t('systemUsersPanel.mfaUnavailable')}` : userDetail.user.auth.mfaEnrolled ? ` ${t('systemUsersPanel.mfaEnrolled')}` : ` ${t('systemUsersPanel.mfaNotEnrolled')}`}</li>
                            <li>{t('systemUsersPanel.lastSign', { lastSignInAt: userDetail.user.auth.lastSignInAt || t('adminOperationsPanel.unavailable') })}</li>
                            <li>{userDetail.identity.claimAdmin === null ? userDetail.identity.directoryAdmin ? t('systemUsersPanel.claimsVsDirectoryNoClaim') : t('systemUsersPanel.claimsVsDirectoryNoClaim2') : userDetail.identity.claimAdmin ? userDetail.identity.directoryAdmin ? t('systemUsersPanel.claimsVsDirectoryAdminClaim') : t('systemUsersPanel.claimsVsDirectoryAdminClaim2') : userDetail.identity.directoryAdmin ? t('systemUsersPanel.claimsVsDirectoryNoAdmin') : t('systemUsersPanel.claimsVsDirectoryNoAdmin2')}{userDetail.identity.claimSyncNeeded && <> {t('systemUsersPanel.projectionNeedsRepair')}</>}{userDetail.identity.needsReview && <> {t('systemUsersPanel.needsReview')}</>}</li>
                            {userDetail.identity.notes.map(note => <li key={note} className="text-[var(--warn)]">{note}</li>)}
                          </ul>
                        </section>
                        <section>
                          <h3 className="font-black uppercase tracking-widest text-[var(--muted)] mb-2">{t('grantManagementPanel.accessGrants')}</h3>
                          {userDetail.activeGrants.length === 0 ? (
                            <p className="text-[var(--muted)]">{t('systemUsersPanel.noActiveGrant')}</p>
                          ) : (
                            <ul className="space-y-1 text-[var(--text)]">
                              {userDetail.activeGrants.map(g => (
                                <li key={g.id}>
                                  {`${g.kind}${g.level ? ` (${g.level})` : ''} — ${g.reason}${g.expiresAt ? ` · expires ${g.expiresAt}` : ' · no expiry'}`}
                                </li>
                              ))}
                            </ul>
                          )}
                          {userDetail.recentGrants.length > userDetail.activeGrants.length ? (
                            <p className="text-[var(--muted)] mt-1">{t('systemUsersPanel.grantsHistoryIncludingEnded', { count: userDetail.recentGrants.length })}</p>
                          ) : null}
                        </section>
                        <section>
                          <h3 className="font-black uppercase tracking-widest text-[var(--muted)] mb-2">{t('systemUsersPanel.workspacesEffectiveAccess')}</h3>
                          {userDetail.workspaces.length === 0 ? (
                            <p className="text-[var(--muted)]">{t('systemUsersPanel.noOwnedMemberWorkspaces')}</p>
                          ) : (
                            <ul className="space-y-2 text-[var(--text)]">
                              {userDetail.workspaces.map(w => (
                                <li key={w.id} className="border border-[var(--line)] rounded-lg p-2">
                                  <div className="font-bold">{`${w.name} (${w.relationship})`}</div>
                                  <div>
                                    {t('systemUsersPanel.planMeterFromSources', { effectivePlan: w.entitlement.effectivePlan, planSource: w.entitlement.planSource, sources: w.entitlement.sources.join(', ') || t('adminOperationsPanel.none') })}{w.entitlement.tester ? ` ${t('systemUsersPanel.tester')}` : ''}{w.entitlement.suspended ? ` ${t('systemUsersPanel.suspended2')}` : ''}{w.billingBypassed ? ` ${t('systemUsersPanel.billingBypassedGrant')}` : ''}
                                  </div>
                                  <div className="text-[var(--muted)]">
                                    {w.planBeforeGrant ? t('systemUsersPanel.subscriptionPlanBeforeGrant', { subscriptionStatus: w.subscription.subscriptionStatus || t('adminOperationsPanel.none'), value: w.subscription.paymentStatus ? ` / ${w.subscription.paymentStatus}` : '', planBeforeGrant: w.planBeforeGrant }) : t('systemUsersPanel.subscription', { subscriptionStatus: w.subscription.subscriptionStatus || t('adminOperationsPanel.none'), value: w.subscription.paymentStatus ? ` / ${w.subscription.paymentStatus}` : '' })}
                                  </div>
                                  <div className="text-[var(--muted)]">
                                    {t('systemUsersPanel.limitsComputeCreditsMonthApi', { computeCreditBalance: w.limits.computeCreditBalance ?? t('grantManagementPanel.unknown'), apiQuotaMonthlyLimit: w.limits.apiQuotaMonthlyLimitCents ?? t('grantManagementPanel.unknown'), maxSeats: w.limits.maxSeats ?? t('systemUsersPanel.planDefault') })}
                                  </div>
                                  {w.entitlement.discrepancies.length > 0 ? (
                                    <ul className="mt-1 text-[var(--warn)]">
                                      {w.entitlement.discrepancies.map(d => <li key={d}>{d}</li>)}
                                    </ul>
                                  ) : null}
                                </li>
                              ))}
                            </ul>
                          )}
                        </section>
                        <section>
                          <h3 className="font-black uppercase tracking-widest text-[var(--muted)] mb-2">{t('systemUsersPanel.sourceDisagreements')}</h3>
                          {userDetail.drift.length === 0 ? (
                            <p className="text-[var(--pos)]">{t('systemUsersPanel.allSourcesAgree')}</p>
                          ) : (
                            <ul className="space-y-1 text-[var(--warn)]">
                              {userDetail.drift.map(d => (
                                <li key={`${d.code}-${d.workspaceId || ''}`}>{`${d.message} (${d.code})`}</li>
                              ))}
                            </ul>
                          )}
                        </section>
                        <div className="flex gap-2 pt-2 border-t border-[var(--line)]">
                          <button
                            type="button"
                            onClick={() => startEditingUser({ uid: userDetail.user.uid, email: userDetail.user.email || '', role: userDetail.user.role })}
                            className="flex-1 px-3 py-2 rounded-lg text-xs font-black uppercase tracking-wider border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)] hover:bg-[var(--ink)] transition-all"
                          >
                            {t('systemUsersPanel.editRole')}
                          </button>
                          <button
                            type="button"
                            onClick={() => closeUserDetail()}
                            className="flex-1 px-3 py-2 rounded-lg text-xs font-black uppercase tracking-wider border border-[var(--line)] text-[var(--muted)] hover:bg-[var(--ink)] transition-all"
                          >
                            {t('systemArchitecture.close')}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ) : null}

                {/* Edit User Panel */}
                <div className={cn(
                  "bg-[var(--surface)] border rounded-xl p-6 transition-all duration-300 shadow-xl",
                  editingUser ? "border-[var(--brass)] ring-4 ring-[var(--brass)]/5" : "border-[var(--line)] opacity-50 pointer-events-none grayscale"
                )}>
                  <div className="flex items-center gap-3 mb-6 pb-4 border-b border-[var(--line)]">
                    <div className="w-8 h-8 rounded-lg bg-[var(--brass)]/10 flex items-center justify-center">
                      <Wrench aria-hidden="true" size={14} className="text-[var(--brass-text)]" />
                    </div>
                    <div>
                      <h2 className="text-xs font-black uppercase tracking-widest text-[var(--text)]">{t('systemUsersPanel.deepProfileTuning')}</h2>
                      {editingUser && (
                        <div className="flex flex-col mt-1">
                          <span className="text-xs font-bold text-[var(--text)]">{editingUser.email || t('systemUsersPanel.unknownEmail')}</span>
                          <span className="text-xs font-mono text-[var(--muted)]">{editingUser.uid}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {editingUser ? (
                    <form onSubmit={handleSaveUser} className="space-y-6">
                      <div className="space-y-4">
                        <div>
                          <Labelled labelClassName="block text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1.5 ml-0.5" label={t('systemUsersPanel.authorityRole')}>
                            <select
                              value={userFormState.role}
                              onChange={e => setUserFormState(prev => ({ ...prev, role: e.target.value }))}
                              className="input-field w-full h-11 bg-[var(--ink)] border border-[var(--line)] rounded-xl px-4 text-xs font-bold text-[var(--text)] focus:border-[var(--focus)] outline-none transition-all"
                            >
                              <option value="client">{t('systemUsersPanel.clientStandardAccess')}</option>
                              <option value="admin">{t('systemUsersPanel.adminSystemAccess')}</option>
                            </select>
                          </Labelled>
                        </div>
                        {/* #1335 E15: the legacy per-user limit inputs and the "Unlimit (God
                            Mode)"/"Restrict" presets were removed — nothing on the server ever
                            enforced those fields, so the controls implied limits that did nothing
                            (and the presets silently wrote 1e9 or 1). Quota changes are explicit
                            platform grants; account containment is Suspend/Reactivate below. */}
                      </div>

                      <div className="pt-4 border-t border-[var(--line)] flex gap-3">
                        <button
                          type="button"
                          onClick={() => setEditingUser(null)}
                          className="flex-1 px-4 py-3 border border-[var(--line)] rounded-xl text-xs font-black uppercase tracking-widest text-[var(--muted)] hover:bg-[var(--ink)] transition-all"
                        >
                          {t('grantManagementPanel.cancel')}
                        </button>
                        <button
                          type="submit"
                          disabled={savingUser}
                          className="flex-[2] px-4 py-3 bg-[var(--brass)] text-[var(--on-brass)] rounded-xl text-xs font-black uppercase tracking-widest hover:bg-[var(--tech-blue)] transition-all disabled:opacity-50"
                         aria-label={savingUser ? t('systemUsersPanel.syncingUserDirectives') : t('systemUsersPanel.deployDirectives')}>
                          {savingUser ? t('systemUsersPanel.syncing') : t('systemUsersPanel.deployDirectives')}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="text-center py-8">
                      <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted)]">{t('systemUsersPanel.selectUserProfileOverrideLimits')}</p>
                    </div>
                  )}
                </div>
              </div>
            </div>);
}
