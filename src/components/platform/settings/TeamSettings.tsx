import { planSourceText } from '../../../lib/planSourceText';
import { useDialog, useUnsavedChangesGuard } from '../../../hooks/useDialog';
import React, { useState, useEffect, useCallback } from 'react';
import { Users, UserPlus, Trash2, ShieldCheck, Check, RefreshCw, Copy, Shield, Activity, Clock, X } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { WorkspaceRole, useCurrentRole } from '../../../hooks/useCurrentRole';
import { ROLE_DESCRIPTIONS } from './roleDescriptions';
import { WorkspaceInvite, AuditLog } from '../../../types';
import { RequireRole } from '../../ui/RequireRole';
import InlineEdit from '../../ui/InlineEdit';
import { EmptyState } from '../../ui/EmptyState';
import { useTeamRequests } from '../../../hooks/useTeamRequests';
import { runCommand } from '../../../lib/runCommand';
import { copyWithFeedback } from '../../../lib/clipboard';
import { planFor } from '../../../lib/plans';
import { isEmailShape } from '../../../lib/textShape';
import { percentWidthStyle } from '../../../lib/percentBar';

export default function TeamSettings() {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const uid = useAuthStore(s => s.user?.uid);
  return <ScopedTeamSettings key={`${workspaceId}:${uid}`} />;
}

function ScopedTeamSettings() {
  const currentWorkspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaceId = currentWorkspace?.id || 'default_workspace';
  // same seat rule as the server (ACC-1, CR5): the plan's seats (Free 1); free access given by LedgerFlow has no cap
  const maxSeats = currentWorkspace?.maxSeats || planFor(currentWorkspace?.plan).limits.seats;
  const unlimitedSeats = (currentWorkspace as { bypassBilling?: boolean } | undefined)?.bypassBilling === true;

  const [members, setMembers] = useState<string[]>([]);
  const [roles, setRoles] = useState<Record<string, WorkspaceRole>>({});
  const [invites, setInvites] = useState<WorkspaceInvite[]>([]);
  const [ownerUid, setOwnerUid] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  // #1335 B7: the seat policy the screen reports is the EFFECTIVE one enforcement applies
  // (platform grants and the preserved legacy bypass decide it), not only the raw stored fields.
  // Absent while loading or when the server does not report it: fall back to the raw values.
  const [effectivePolicy, setEffectivePolicy] = useState<{ seatLimit?: number; bypassed?: boolean; plan?: string; planSource?: string; tester?: boolean; grantExpiresAt?: string | null; hasSubscription?: boolean } | null>(null);
  
  const [selectedRole, setSelectedRole] = useState<WorkspaceRole>('viewer');
  const [inviteEmail, setInviteEmail] = useState('');
  useUnsavedChangesGuard(inviteEmail.trim() !== '');
  const [inviteError, setInviteError] = useState('');
  const [inviting, setInviting] = useState(false);
  const role = useCurrentRole();
  const canManage = role === 'owner';
  const { request, saving, isCurrent } = useTeamRequests(workspaceId);
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [removeError, setRemoveError] = useState('');
  const { dialogProps: removeDialogProps, titleId: removeTitleId } = useDialog(() => { if (!saving) setRemoveTarget(null); }, !!removeTarget);

  // Member activity drawer state
  const [selectedMemberForLogs, setSelectedMemberForLogs] = useState<{ uid: string; email?: string } | null>(null);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(() => setSelectedMemberForLogs(null), !!selectedMemberForLogs);
  const [memberLogs, setMemberLogs] = useState<AuditLog[]>([]);
  const [logsLoading, setLogsLoading] = useState<boolean>(false);

  const fetchTeamData = useCallback(async () => {
    try {
      setLoading(true);
      const [membersData, rolesData, invitesData, billingResult] = await Promise.all([
        request(`/api/v1/workspaces/${workspaceId}/members`),
        request(`/api/v1/workspaces/${workspaceId}/roles`),
        canManage || role === 'accountant' ? request(`/api/v1/workspaces/${workspaceId}/invites`) : Promise.resolve({ invites: [] }),
        // #1335 B7: the billing endpoint reports the effective policy (grants, bypass, plan) the
        // same way enforcement resolves it; it answers a flat object, so it goes through runCommand.
        // A failure here must not take the team data down: the effective policy falls back to null.
        runCommand<Record<string, unknown>>({ path: `/api/v1/billing/status?workspaceId=${encodeURIComponent(workspaceId)}` })
          .catch(() => null),
      ]);
      if (membersData.status === 'success') {
        setMembers(membersData.members || []);
        if (membersData.ownerUid) setOwnerUid(membersData.ownerUid);
      }

      if (rolesData.roles) {
        setRoles(rolesData.roles);
      }

      if (billingResult && typeof billingResult.effectiveSeatLimit === 'number') {
        setEffectivePolicy({
          seatLimit: billingResult.effectiveSeatLimit,
          bypassed: billingResult.effectiveBillingBypassed === true,
          plan: typeof billingResult.effectivePlan === 'string' ? billingResult.effectivePlan : undefined,
          planSource: typeof billingResult.planSource === 'string' ? billingResult.planSource : undefined,
          tester: billingResult.effectiveTester === true,
          grantExpiresAt: typeof billingResult.effectiveGrantExpiresAt === 'string' ? billingResult.effectiveGrantExpiresAt : null,
          hasSubscription: billingResult.hasSubscription === true,
        });
      } else {
        setEffectivePolicy(null);
      }

      if (Array.isArray(invitesData.invites)) {
        setInvites(invitesData.invites.filter((i: WorkspaceInvite) => i.status === 'pending'));
      }
    } catch (err) {
      if (isCurrent()) toast.error('Failed to load team settings', { description: (err as Error).message });
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [request, workspaceId, canManage, role, isCurrent]);

  useEffect(() => {
    const scheduled = setTimeout(() => { void fetchTeamData(); }, 0);
    return () => clearTimeout(scheduled);
  }, [fetchTeamData]);

  const activeSeatCount = new Set([...members, ownerUid || currentWorkspace?.uid || 'owner']).size; // unique people, owner counted once (ACC-1b)
  // #1335 B7: the effective policy decides the seat cap and the bypass the same way enforcement does
  const effectiveSeatLimit = effectivePolicy?.seatLimit ?? maxSeats;
  const effectiveUnlimited = effectivePolicy?.bypassed ?? unlimitedSeats;
  const seatsRemaining = Math.max(0, effectiveSeatLimit - activeSeatCount);
  const isSeatLimitReached = !effectiveUnlimited && activeSeatCount >= effectiveSeatLimit;

  const handleSendInvite = async (next: string | number) => {
    const email = String(next).trim();
    if (isSeatLimitReached) throw new Error(`Workspace seat limit reached (${effectiveSeatLimit} seats).`);
    await request(`/api/v1/workspaces/${workspaceId}/invites`, {
      method: 'POST', body: JSON.stringify({ email, role: selectedRole }),
    }, true);
    toast.success(`Invitation created for ${email}`);
    void fetchTeamData();
  };

  const handleRoleChange = async (targetUid: string, next: string | number) => {
    const newRole = String(next) as WorkspaceRole;
    await request(`/api/v1/workspaces/${workspaceId}/roles/${encodeURIComponent(targetUid)}`, {
      method: 'PATCH', body: JSON.stringify({ role: newRole }),
    }, true);
    setRoles(prev => ({ ...prev, [targetUid]: newRole }));
    useAuthStore.setState(state => ({ workspaces: state.workspaces.map(workspace => workspace.id === workspaceId
      ? { ...workspace, roles: { ...workspace.roles, [targetUid]: newRole } } : workspace) }));
    toast.success(`Role updated to ${newRole.toUpperCase()}`);
  };

  const handleRemoveMember = async () => {
    if (!removeTarget) return;
    try {
      await request(`/api/v1/workspaces/${workspaceId}/members/${encodeURIComponent(removeTarget)}`, { method: 'DELETE' }, true);
      setMembers(prev => prev.filter(uid => uid !== removeTarget));
      setRemoveTarget(null);
      toast.success('Member removed from workspace.');
    } catch (error) {
      if (isCurrent()) setRemoveError((error as Error).message);
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    try {
      await request(`/api/v1/workspaces/${workspaceId}/invites/${encodeURIComponent(inviteId)}`, { method: 'DELETE' }, true);
      setInvites(prev => prev.filter(i => (i.id || i.inviteId) !== inviteId));
      toast.success('Invite revoked successfully.');
    } catch (err) {
      if (isCurrent()) toast.error('Error revoking invite', { description: (err as Error).message });
    }
  };

  const handleCopyInviteLink = (inviteToken: string) => {
    const link = `${window.location.origin}/invite/${inviteToken}`;
    void copyWithFeedback(link, 'Invite link copied to clipboard!');
  };

  const handleOpenMemberActivity = async (uid: string, email?: string) => {
    setSelectedMemberForLogs({ uid, email });
    setLogsLoading(true);
    try {
      const data = await request(`/api/v1/reports/audit-logs?workspaceId=${encodeURIComponent(workspaceId)}&uid=${encodeURIComponent(uid)}`);
      if (data.status === 'success' || Array.isArray(data.logs)) {
        setMemberLogs(data.logs || data.auditLogs || []);
      }
    } catch {
      if (isCurrent()) toast.error('Failed to load member activity history');
    } finally {
      if (isCurrent()) setLogsLoading(false);
    }
  };

  return (
    <div className="space-y-8 max-w-5xl">
      {removeTarget && <div {...removeDialogProps} className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
        <div className="w-full max-w-md rounded-xl bg-[var(--surface)] p-6 space-y-4">
          <h2 id={removeTitleId} className="[unicode-bidi:plaintext]">{`Remove ${removeTarget}?`}</h2>
          <p>This person will lose access to this workspace. Their recorded work remains.</p>
          {removeError && <p role="alert">{removeError}</p>}
          <button type="button" disabled={saving} onClick={() => setRemoveTarget(null)}>Cancel</button>
          <button type="button" disabled={saving} onClick={() => void handleRemoveMember()}>Remove member</button>
        </div>
      </div>}
      {/* Header & Seat Gauge */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-6 bg-[var(--surface)] border border-[var(--line)] rounded-[24px]">
        <div className="space-y-1">
          <h2 className="text-xl font-black text-[var(--text)] tracking-tight flex items-center gap-2">
            <Users aria-hidden="true" size={22} className="text-[var(--brass-text)]" />
            Workspace Team & Role Management
          </h2>
          <p className="text-xs text-[var(--muted)] max-w-xl">
            Control member roles and permissions for <span className="font-bold text-[var(--text)]">{currentWorkspace?.name || 'this workspace'}</span>. Role gates enforce access across reports, transactions, period locks, and administration.
          </p>
        </div>

        {/* Seat Limit Badge */}
        <div className="p-4 bg-[var(--ink)]/50 border border-[var(--line)] rounded-2xl shrink-0 space-y-2 min-w-[200px]">
          <div className="flex items-center justify-between text-xs font-bold">
            <span className="text-[var(--muted)] uppercase tracking-wider text-xs">Seat Capacity</span>
            <span className={isSeatLimitReached ? "text-[var(--warn)] dark:text-[var(--warn)] font-mono" : "text-[var(--pos)] dark:text-[var(--pos)] font-mono"}>
              {activeSeatCount} / {effectiveUnlimited ? 'Unlimited' : effectiveSeatLimit} Used
            </span>
          </div>
          <div className="w-full h-2 bg-[var(--surface)] rounded-full overflow-hidden border border-[var(--line)]">
            <div
              className={`h-full transition-all ${isSeatLimitReached ? "bg-[var(--warn)]" : "bg-[var(--brass)]"}`}
              style={percentWidthStyle(effectiveUnlimited ? 100 : effectiveSeatLimit > 0 ? (activeSeatCount / effectiveSeatLimit) * 100 : 0)}
            />
          </div>
          <div className="text-xs text-[var(--muted)] font-medium text-right">
            {effectiveUnlimited ? "Unlimited seats" : isSeatLimitReached ? "Limit reached · Upgrade required" : `${seatsRemaining} available seats`}
          </div>
          {effectivePolicy && <div className="space-y-1 border-t border-[var(--line)] pt-2 text-xs text-[var(--muted)]">
            <p>
              Effective {planFor(effectivePolicy.plan || currentWorkspace?.plan).name} access
              {effectivePolicy.planSource ? ` · ${planSourceText(effectivePolicy.planSource)}` : ''}{effectivePolicy.tester ? ' (tester access)' : ''}
              {effectivePolicy.grantExpiresAt ? ` · through ${effectivePolicy.grantExpiresAt.slice(0, 10)}` : ''}
            </p>
            <p role="note">
              {effectivePolicy.hasSubscription
                ? 'A Stripe subscription is recorded. Access grants do not cancel it or stop its charges; review Settings → Billing & Plan.'
                : 'No Stripe subscription is recorded for this workspace.'}
            </p>
          </div>}
        </div>
      </div>

      {/* Invite Form */}
      <RequireRole requiredRole="owner" disableOnly tooltip="Only the workspace owner can invite new members">
        <div className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-[24px] space-y-5">
          <div className="text-xs font-black uppercase tracking-wider text-[var(--muted)] flex items-center gap-1.5">
            <UserPlus aria-hidden="true" size={15} className="text-[var(--brass-text)]" /> Invite Team Member or Accountant
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            {canManage ? <form className="relative sm:col-span-6 flex gap-2" onSubmit={async event => {
              event.preventDefault();
              const email = inviteEmail.trim();
              if (!isEmailShape(email)) { setInviteError('Enter a valid email address.'); return; }
              setInviting(true); setInviteError('');
              try { await handleSendInvite(email); setInviteEmail(''); }
              catch (failure) { setInviteError(failure instanceof Error ? failure.message : 'The invitation was not created.'); }
              finally { setInviting(false); }
            }}>
              <input type="email" aria-label="Invite team member email" value={inviteEmail} placeholder="name@example.com"
                disabled={!canManage || saving || inviting || isSeatLimitReached} onChange={event => { setInviteEmail(event.target.value); setInviteError(''); }}
                className="input-field min-h-11 flex-1 min-w-0 px-3 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-sm text-[var(--text)]" />
              <button type="submit" disabled={!canManage || saving || inviting || isSeatLimitReached || !inviteEmail.trim()}
                className="min-h-11 px-4 rounded-xl btn-tonal text-xs font-bold disabled:opacity-50">{inviting ? 'Sending…' : 'Send invite'}</button>
              {inviteError && <p role="alert" className="absolute -bottom-6 left-0 text-xs text-[var(--neg)]">{inviteError}</p>}
            </form> : <p className="sm:col-span-6 text-sm text-[var(--muted)]">Only the workspace owner can invite people.</p>}

            <div className="sm:col-span-4">
              <select disabled={!canManage || saving} aria-label="Role for invited team member"
                value={selectedRole}
                onChange={(e) => setSelectedRole(e.target.value as WorkspaceRole)}
                className="input-field w-full px-3 py-2.5 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs font-bold text-[var(--text)] focus:outline-none focus:ring-2 focus:ring-[var(--focus)] capitalize"
              >
                <option value="viewer">Viewer (Read-Only)</option>
                <option value="bookkeeper">Bookkeeper (Transactions/Invoices)</option>
                <option value="accountant">Accountant (Close Periods/Chart of Accounts)</option>
                <option value="owner">Owner (Full Admin)</option>
              </select>
            </div>


          </div>

          {/* Selected Role Powers Explainer */}
          <div className="p-4 bg-[var(--ink)]/40 border border-[var(--line)] rounded-2xl space-y-2">
            <div className="flex items-center justify-between text-xs font-black text-[var(--brass-text)] dark:text-[var(--brass-text)] uppercase tracking-wider">
              <span>Role Powers: {ROLE_DESCRIPTIONS[selectedRole].title}</span>
              <Shield aria-hidden="true" size={14} />
            </div>
            <p className="text-xs text-[var(--text)]">
              {ROLE_DESCRIPTIONS[selectedRole].summary}
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              {ROLE_DESCRIPTIONS[selectedRole].permissions.map((perm) => (
                <span key={perm} className="px-2 py-0.5 bg-[var(--brass)]/10 border border-[var(--brass)]/20 text-[var(--brass-text)] dark:text-[var(--brass-text)] text-xs font-semibold rounded-md flex items-center gap-1">
                  <Check aria-hidden="true" size={10} className="text-[var(--brass-text)] dark:text-[var(--brass-text)]" /> {perm}
                </span>
              ))}
            </div>
          </div>
        </div>
      </RequireRole>

      {/* Pending Invites Section */}
      {invites.length > 0 && (
        <div className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-[24px] space-y-4">
          <div className="text-xs font-black uppercase tracking-wider text-[var(--warn)] flex items-center gap-2">
            <Clock aria-hidden="true" size={16} /> Pending Invitations ({invites.length})
          </div>

          <div className="space-y-2">
            {invites.map((inv) => (
              <div key={inv.id || inv.inviteId} className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 rounded-xl bg-[var(--ink)]/30 border border-[var(--line)] gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold font-mono text-[var(--text)]">{inv.email}</span>
                    <span className="px-2 py-0.5 rounded text-xs font-black uppercase tracking-wider bg-[var(--warn)]/10 text-[var(--warn)] border border-[var(--warn-line)]/20">
                      {inv.role}
                    </span>
                  </div>
                  <div className="text-xs text-[var(--muted)] flex items-center gap-2">
                    <span>Expires: {new Date(inv.expiresAt).toLocaleDateString()}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => handleCopyInviteLink(inv.token)}
                    className="px-2.5 py-1.5 bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--brass)] text-[var(--text)] rounded-lg text-xs font-semibold flex items-center gap-1 transition-all"
                    title="Copy invite acceptance link"
                  >
                    <Copy aria-hidden="true" size={12} />
                    <span>Copy Link</span>
                  </button>
                  <RequireRole requiredRole="owner" disableOnly tooltip="Only the workspace owner can revoke invites">
                    <button
                      disabled={saving} onClick={() => handleRevokeInvite(inv.id || inv.inviteId || '')}
                      className="p-1.5 text-[var(--neg)] hover:bg-[var(--neg)]/10 rounded-lg transition-colors text-xs font-bold flex items-center gap-1"
                      title="Revoke invitation"
                    >
                      <Trash2 aria-hidden="true" size={14} />
                      <span className="text-xs uppercase">Revoke</span>
                    </button>
                  </RequireRole>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Active Workspace Members List */}
      <div className="p-6 bg-[var(--surface)] border border-[var(--line)] rounded-[24px] space-y-4">
        <div className="flex items-center justify-between border-b border-[var(--line)] pb-3">
          <div className="text-xs font-black uppercase tracking-wider text-[var(--muted)] flex items-center gap-2">
            <Users aria-hidden="true" size={16} className="text-[var(--brass-text)]" />
            Authorized Active Workspace Members ({activeSeatCount})
          </div>
          <button
            onClick={fetchTeamData}
            className="text-xs font-bold text-[var(--muted)] hover:text-[var(--faint)] flex items-center gap-1"
          >
            <RefreshCw aria-hidden="true" size={12} className={loading ? 'animate-spin' : ''} /> Refresh
          </button>
        </div>

        {loading ? (
          <div className="py-8 text-center text-xs text-[var(--muted)] font-mono">Loading team members and roles...</div>
        ) : (
          <div className="space-y-2">
            {/* Owner Row */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 rounded-xl bg-[var(--ink)]/40 border border-[var(--line)] gap-3">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-full bg-[var(--brass)]/10 border border-[var(--brass)]/30 text-[var(--brass-text)] dark:text-[var(--brass-text)] font-black flex items-center justify-center text-xs">
                  OW
                </div>
                <div>
                  <div className="text-xs font-bold text-[var(--text)] font-mono flex items-center gap-2">
                    {ownerUid || currentWorkspace?.uid || 'Primary Owner'}
                    <span className="px-1.5 py-0.5 rounded text-xs font-black uppercase tracking-widest bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)] border border-[var(--brass)]/20">
                      Primary
                    </span>
                  </div>
                  <div className="text-xs text-[var(--muted)] flex items-center gap-1">
                    <ShieldCheck aria-hidden="true" size={10} className="text-[var(--brass-text)]" /> Workspace Creator & Owner
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => handleOpenMemberActivity(ownerUid || currentWorkspace?.uid || '')}
                  className="px-2.5 py-1 bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--brass)] text-[var(--text)] rounded-lg text-xs font-bold uppercase tracking-wider flex items-center gap-1 transition-all"
                >
                  <Activity aria-hidden="true" size={12} /> Activity Log
                </button>
                <span className="text-xs font-black uppercase tracking-widest px-3 py-1 rounded-lg bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)] border border-[var(--brass)]/20">
                  Owner
                </span>
              </div>
            </div>

            {/* Invited Members Rows */}
            {[...new Set(members)].filter(mUid => mUid !== (ownerUid || currentWorkspace?.uid)).map((mUid) => { /* owner shown once, in its own row (ACC-1b) */
              const currentRole = roles[mUid] || (mUid === ownerUid ? 'owner' : 'viewer');
              const isOwner = mUid === ownerUid;

              return (
                <div key={mUid} className="flex flex-col sm:flex-row sm:items-center justify-between p-3.5 rounded-xl bg-[var(--ink)]/20 border border-[var(--line)] gap-3">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-full bg-[var(--pos)]/10 border border-[var(--pos)]/30/30 text-[var(--pos)] dark:text-[var(--pos)] font-bold flex items-center justify-center text-xs font-mono">
                      {currentRole.substring(0, 2).toUpperCase()}
                    </div>
                    <div>
                      <div className="text-xs font-bold text-[var(--text)] font-mono">{mUid}</div>
                      <div className="text-xs text-[var(--muted)] flex items-center gap-1">
                        <Check aria-hidden="true" size={10} className="text-[var(--pos)]" /> Active Member
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => handleOpenMemberActivity(mUid)}
                      className="px-2.5 py-1 bg-[var(--surface)] border border-[var(--line)] hover:border-[var(--brass)] text-[var(--text)] rounded-lg text-xs font-bold uppercase tracking-wider flex items-center gap-1 transition-all"
                    >
                      <Activity aria-hidden="true" size={12} /> Activity
                    </button>

                    <InlineEdit value={currentRole} kind="select" label={`Role of ${mUid}`}
                      canEdit={canManage && !isOwner && !saving}
                      options={Object.entries(ROLE_DESCRIPTIONS).map(([value, info]) => ({ value, label: info.title }))}
                      display={ROLE_DESCRIPTIONS[currentRole]?.title || 'Viewer'}
                      onSave={next => handleRoleChange(mUid, next)} />

                    {!isOwner && (
                      <RequireRole requiredRole="owner" disableOnly tooltip="Only the workspace owner can remove members">
                        <button
                          disabled={saving} onClick={() => { setRemoveError(''); setRemoveTarget(mUid); }}
                          className="p-1.5 text-[var(--neg)] hover:bg-[var(--neg)]/10 rounded-lg transition-colors text-xs font-bold flex items-center gap-1"
                          title="Revoke workspace access"
                        >
                          <Trash2 aria-hidden="true" size={14} />
                          <span className="text-xs uppercase">Revoke</span>
                        </button>
                      </RequireRole>
                    )}
                  </div>
                </div>
              );
            })}

            {members.length === 0 && (
              <EmptyState
                title="No team members yet"
                description="Bookkeepers and accountants you invite show here with their role and activity. Send an invitation above to collaborate."
              />
            )}
          </div>
        )}
      </div>

      {/* Member Activity Modal */}
      {selectedMemberForLogs && (
        <div {...overlayDialogProps} className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[var(--surface)] border border-[var(--line)] rounded-2xl w-full max-w-2xl overflow-hidden shadow-2xl flex flex-col max-h-[85vh]">
            <div className="p-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--ink)]/40">
              <div className="flex items-center gap-2">
                <Activity aria-hidden="true" size={18} className="text-[var(--brass-text)]" />
                <h3 id={overlayTitleId} className="text-sm font-bold text-[var(--text)] uppercase tracking-wider">
                  Member Activity History — {selectedMemberForLogs.email || selectedMemberForLogs.uid}
                </h3>
              </div>
              <button aria-label="Close member activity"
                onClick={() => setSelectedMemberForLogs(null)}
                className="p-1 text-[var(--muted)] hover:text-[var(--faint)] rounded-lg"
              >
                <X aria-hidden="true" size={18} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto flex-1 space-y-3">
              {logsLoading ? (
                <div className="py-8 text-center text-xs text-[var(--muted)] font-mono">Loading activity history...</div>
              ) : memberLogs.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--muted)] italic">
                  No activity logs recorded for this member.
                </div>
              ) : (
                memberLogs.map((log) => (
                  <div key={log.id} className="p-3 bg-[var(--ink)]/30 border border-[var(--line)] rounded-xl flex items-center justify-between text-xs">
                    <div>
                      <div className="font-bold text-[var(--text)] uppercase tracking-tight flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded text-xs bg-[var(--brass)]/10 text-[var(--brass-text)] dark:text-[var(--brass-text)] font-black">
                          {log.action}
                        </span>
                        <span>{log.entityType}</span>
                      </div>
                      <p className="text-[var(--muted)] text-xs mt-1 font-mono">
                        {log.details?.description || log.entityId}
                      </p>
                    </div>
                    <div className="text-xs text-[var(--muted)] font-mono">
                      {new Date(log.timestamp).toLocaleString()}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
