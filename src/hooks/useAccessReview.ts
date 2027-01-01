import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { useDataNeedsStore } from '../stores/useDataNeedsStore';
import { useLedgerStore } from '../stores/useLedgerStore';
import { useLedgerCollections } from './useLedgerCollections';
import { useTeamRequests } from './useTeamRequests';
import { multiFactor } from '../lib/db/auth';
import {
  accessReviewRows,
  TWO_STEP_CHANGED,
  type AccessReviewRow,
  type MemberSecurityOverride,
} from '../lib/accessReview';
import { actionsWords } from '../locales/areas/actions';
import { useArea } from '../locales/useArea';

/**
 * Everything the access review (C-35) and the audit evidence pack (C-36) read: the workspace's
 * people and roles from the existing server routes, the audit trail the screen can already see,
 * and the signed-in person's own two-step status. One place, so the screen and the pack can never
 * disagree about who is in the workspace. Read-only.
 */
export interface AccessReviewData {
  status: 'loading' | 'ready' | 'error';
  error: string;
  rows: AccessReviewRow[];
  requireTwoStep: boolean;
  /** the audit collection stopped at its cap: older entries are not loaded here */
  auditTruncated: boolean;
  reload: () => void;
}

interface TeamState {
  status: 'loading' | 'ready' | 'error';
  members: string[];
  /** False when the workspace predates the members array and roles are the legacy fallback. */
  membersPresent: boolean;
  ownerUid: string;
  roles: Record<string, string>;
  admins: Record<string, boolean>;
  memberSecurity?: Record<string, MemberSecurityOverride>;
  error: string;
}

export function useAccessReview(workspaceId: string): AccessReviewData {
  const t = useArea(actionsWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const user = useAuthStore(s => s.user);
  const { request } = useTeamRequests(workspaceId);
  const { loading: auditLoading } = useLedgerCollections('auditLogs');
  const auditFailed = useDataNeedsStore(s => s.failed.auditLogs);
  const auditLogs = useLedgerStore(s => s.auditLogs || []);
  const auditTruncated = useLedgerStore(s => Boolean(s.truncatedCollections?.auditLogs));
  const [team, setTeam] = useState<TeamState>({ status: 'loading', members: [], membersPresent: false, ownerUid: '', roles: {}, admins: {}, error: '' });
  const [selfTwoStep, setSelfTwoStep] = useState<boolean | null>(null);
  const teamGenRef = useRef(0);
  const selfGenRef = useRef(0);

  const loadTeam = useCallback(async () => {
    const gen = ++teamGenRef.current;
    setTeam(current => ({ ...current, status: 'loading', error: '' }));
    try {
      const encWs = encodeURIComponent(workspaceId);
      const [members, roles, security] = await Promise.all([
        request(`/api/v1/workspaces/${encWs}/members`),
        request(`/api/v1/workspaces/${encWs}/roles`),
        request(`/api/v1/auth/workspaces/${encWs}/member-security`).catch(() => null),
      ]);
      if (teamGenRef.current !== gen) return;
      const memberSecurity =
        security &&
        typeof security === 'object' &&
        security.members &&
        typeof security.members === 'object' &&
        !Array.isArray(security.members)
          ? (security.members as unknown as Record<string, MemberSecurityOverride>)
          : undefined;
      setTeam({
        status: 'ready',
        members: Array.isArray(members.members) ? members.members : [],
        membersPresent: members.membersPresent === true || (members.membersPresent === undefined && Array.isArray(members.members)),
        ownerUid: String(members.ownerUid || roles.ownerUid || workspace?.uid || ''),
        roles: { ...(roles.roles || {}), ...(members.roles || {}) },
        admins: members.admins && typeof members.admins === 'object' && !Array.isArray(members.admins)
          ? members.admins as Record<string, boolean>
          : {},
        memberSecurity,
        error: '',
      });
    } catch (err) {
      if (teamGenRef.current !== gen) return;
      setTeam(current => ({ ...current, status: 'error', error: err instanceof Error ? err.message : actionsWords.t('useAccessReview.workspaceMembersCouldNotBe') }));
    }
  }, [request, workspaceId, workspace?.uid]);

  useEffect(() => {
    void loadTeam();
    return () => { teamGenRef.current += 1; };
  }, [loadTeam]);

  // Another person's authenticator status belongs to their account: only the reader's own is readable.
  // Re-read on mount, when the authenticator panel reports a change, and on Refresh — an auditor must
  // never get yesterday's "on" after someone turned it off.
  const loadSelf = useCallback(async () => {
    const gen = ++selfGenRef.current;
    const account = useAuthStore.getState().user;
    if (!account || account.isAnonymous || useAuthStore.getState().isGuest) { setSelfTwoStep(null); return; }
    try {
      const factors = await multiFactor(account).getFactors();
      if (selfGenRef.current === gen && useAuthStore.getState().user?.uid === account.uid) {
        setSelfTwoStep(factors.some(factor => factor.status === 'verified'));
      }
    } catch {
      if (selfGenRef.current === gen) setSelfTwoStep(null);
    }
  }, []);

  useEffect(() => {
    let live = true;
    const read = () => { if (live) void loadSelf(); };
    read();
    window.addEventListener(TWO_STEP_CHANGED, read);
    return () => { live = false; window.removeEventListener(TWO_STEP_CHANGED, read); };
  }, [loadSelf]);

  const emails = useMemo(() => {
    const found: Record<string, string> = {};
    for (const log of auditLogs) {
      if (log.uid && log.userEmail && !found[log.uid]) found[log.uid] = log.userEmail;
    }
    return found;
  }, [auditLogs]);

  const rows = useMemo(() => accessReviewRows({
    ownerUid: team.ownerUid,
    members: team.membersPresent ? team.members : undefined,
    roles: team.roles,
    admins: team.admins,
    requireTwoStep: workspace?.requireTwoStep === true,
    auditLogs,
    selfUid: user?.uid,
    selfTwoStep,
    emails,
    memberSecurity: team.memberSecurity,
  }), [team, workspace?.requireTwoStep, auditLogs, user?.uid, selfTwoStep, emails]);

  const failure = team.status === 'error'
    ? team.error
    : auditFailed ? t('useAccessReview.auditTrailCouldNotBe', { auditFailed }) : '';
  const status: AccessReviewData['status'] = failure ? 'error' : team.status === 'loading' || (auditLoading && !auditFailed) ? 'loading' : 'ready';

  return {
    status,
    error: failure,
    rows,
    requireTwoStep: workspace?.requireTwoStep === true,
    auditTruncated,
    reload: () => { useDataNeedsStore.getState().retry('auditLogs'); void loadTeam(); void loadSelf(); },
  };
}
