import { runCommand, commandErrorMessage } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import React, { useState, useEffect } from 'react';
import { ArrowRight, UserCheck, AlertTriangle, RefreshCw, CheckCircle2, Lock, Building2 } from 'lucide-react';
import { toast } from 'sonner';
import { auth } from '../../firebase';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useTimeout } from '../../hooks/useTimeout';

import { BRAND_NAME } from '../../config/brand';
import { signInWords } from '../../locales/areas/sign-in';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { serverAnswer } from '../../locales/serverAnswer';
import { stateWord } from '../../lib/stateWord';
interface AcceptInviteViewProps {
  token?: string;
  onSuccess?: () => void;
}

export const AcceptInviteView: React.FC<AcceptInviteViewProps> = ({ token: initialToken, onSuccess }) => {
  const t = useArea(signInWords);
  const [token] = useState<string>(() => {
    if (initialToken) return initialToken;
    if (typeof window === 'undefined') return '';
    return window.location.pathname.match(/\/invite\/([a-zA-Z0-9_-]+)/)?.[1] || '';
  });
  const [inviteDetails, setInviteDetails] = useState<{ email: string; workspaceName: string; role: string } | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(token));
  const [error, setError] = useState<string | null>(token ? null : t('acceptInviteView.noInviteTokenProvided'));
  const [accepting, setAccepting] = useState<boolean>(false);
  const [accepted, setAccepted] = useState<boolean>(false);
  const { setSafeTimeout } = useTimeout();

  const user = useAuthStore(s => s.user);
  const setCurrentWorkspaceId = useAuthStore(s => s.setCurrentWorkspaceId);
  const setActiveTab = useUIStore(s => s.setActiveTab);

  useEffect(() => {
    if (!token) return;

    const loadInvite = async () => {
      setLoading(true);
      setError(null);
      try {
        const data = await runCommand<{ status?: string; invite?: { email: string; workspaceName: string; role: string }; message?: string }>({
          path: `/api/v1/invites/${encodeURIComponent(token)}`,
          // a public endpoint: a stale session must not stop a visitor opening their invitation
          token: null,
        });

        if (data.status === 'success' && data.invite) {
          setInviteDetails(data.invite);
        } else {
          setError(serverAnswer(data.message) || signInWords.t('acceptInviteView.invalidExpiredInviteToken'));
        }
      } catch (err) {
        // the refusal is the invite being expired or already used; show what the server said
        setError(commandErrorMessage(err, uiLanguageNow()));
      } finally {
        setLoading(false);
      }
    };

    void loadInvite();
  }, [token]);

  const handleAcceptInvite = async () => {
    if (!token || accepting) return;

    try {
      setAccepting(true);
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        toast.error(t('acceptInviteView.authenticationRequired'), { description: t('acceptInviteView.pleaseSignAcceptWorkspaceInvite') });
        return;
      }

      const data = await runCommand<{ status?: string; role?: string; workspaceId?: string; message?: string }>({
        path: `/api/v1/invites/${encodeURIComponent(token)}/accept`,
        method: 'POST',
        token: idToken,
      });

      if (data.status === 'success') {
        setAccepted(true);
        toast.success(t('acceptInviteView.successfullyJoinedWorkspaceAs', { role: (data.role || 'member').toUpperCase() }));
        
        // Set workspace and navigate
        if (data.workspaceId && setCurrentWorkspaceId) {
          setCurrentWorkspaceId(data.workspaceId);
        }

        setSafeTimeout(() => {
          if (onSuccess) onSuccess();
          else if (setActiveTab) setActiveTab('executive-overview' as unknown as string);
        }, 1200);
      } else {
        toast.error(t('acceptInviteView.failedAcceptInvite'), { description: serverAnswer(data.message) || t('acceptInviteView.errorOccurred') });
      }
    } catch (err) {
      toast.error(t('acceptInviteView.acceptanceError'), { description: (err as Error).message });
    } finally {
      setAccepting(false);
    }
  };

  const userEmail = (user?.email || '').toLowerCase().trim();
  const inviteEmail = (inviteDetails?.email || '').toLowerCase().trim();
  const emailMismatch = user && inviteEmail && userEmail !== inviteEmail;

  return (
    <div className="min-h-[80vh] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[var(--surface)] border border-[var(--line)] rounded-[28px] p-8 shadow-2xl space-y-6">
        {/* Header Branding */}
        <div className="text-center space-y-2">
          <div className="w-12 h-12 rounded-2xl bg-[var(--brass)]/10 border border-[var(--brass)]/20 text-[var(--brass-text)] flex items-center justify-center mx-auto">
            <Building2 size={24} />
          </div>
          <h1 className="text-xl font-black text-[var(--text)] tracking-tight">
            {t('acceptInviteView.workspaceInvitation')}
          </h1>
          <p className="text-xs text-[var(--muted)]">
            {t('acceptInviteView.enterprisePermissionedMultiUserInvite', { product: BRAND_NAME })}
          </p>
        </div>

        {loading ? (
          <div className="py-12 text-center space-y-3">
            <RefreshCw size={24} className="animate-spin text-[var(--brass-text)] mx-auto" />
            <p className="text-xs font-mono text-[var(--muted)]">{t('acceptInviteView.verifyingCryptographicallySignedInviteToken')}</p>
          </div>
        ) : error ? (
          <div className="p-5 bg-[var(--neg)]/10 border border-[var(--neg)]/30/20 rounded-2xl space-y-3 text-center">
            <AlertTriangle size={28} className="text-[var(--neg)] mx-auto" />
            <h2 className="text-sm font-bold text-[var(--neg)]">{t('acceptInviteView.invitationInvalidExpired')}</h2>
            <p className="text-xs text-[var(--faint)]">{error}</p>
          </div>
        ) : accepted ? (
          <div className="p-6 bg-[var(--pos)]/10 border border-[var(--pos)]/30/20 rounded-2xl space-y-3 text-center">
            <CheckCircle2 size={32} className="text-[var(--pos)] mx-auto animate-bounce" />
            <h2 className="text-base font-bold text-[var(--pos)]">{t('acceptInviteView.welcome', { workspaceName: inviteDetails?.workspaceName ?? '' })}</h2>
            <p className="text-xs text-[var(--faint)]">{t('acceptInviteView.yourRoleActiveRedirectingWorkspace', { role: inviteDetails?.role?.toUpperCase() ?? '' })}</p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Invite Details Card */}
            <div className="p-4 bg-[var(--ink)]/40 border border-[var(--line)] rounded-2xl space-y-3 text-xs">
              <div className="flex justify-between items-center border-b border-[var(--line)] pb-2">
                <span className="text-[var(--muted)] font-medium">{t('acceptInviteView.workspace')}</span>
                <span className="font-bold text-[var(--text)]">{inviteDetails?.workspaceName}</span>
              </div>
              <div className="flex justify-between items-center border-b border-[var(--line)] pb-2">
                <span className="text-[var(--muted)] font-medium">{t('acceptInviteView.invitedEmail')}</span>
                <span className="font-mono font-bold text-[var(--brass-text)]">{inviteDetails?.email}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-[var(--muted)] font-medium">{t('acceptInviteView.assignedRole')}</span>
                <span className="px-2 py-0.5 rounded text-xs font-black uppercase tracking-wider bg-[var(--brass)]/10 text-[var(--brass-text)] border border-[var(--brass)]/20">
                  {stateWord(inviteDetails?.role)}
                </span>
              </div>
            </div>

            {/* Auth State Handling */}
            {!user ? (
              <div className="p-4 bg-[var(--warn)]/10 border border-[var(--warn-line)]/20 rounded-2xl space-y-3 text-center text-xs">
                <Lock size={20} className="text-[var(--warn)] mx-auto" />
                <p className="text-[var(--warn)] font-semibold">
                  {fillNodes(t('acceptInviteView.youMustBeSignedAs'), { email: <span className="underline font-bold">{inviteDetails?.email}</span> })}
                </p>
                <button
                  onClick={() => {
                    if (setActiveTab) setActiveTab('auth' as unknown as string);
                  }}
                  className="w-full py-2.5 bg-[var(--warn)] hover:bg-[var(--warn)] text-[var(--on-warn)] font-bold text-xs rounded-xl transition-all"
                >
                  {t('acceptInviteView.signCreateAccount')}
                </button>
              </div>
            ) : emailMismatch ? (
              <div className="p-4 bg-[var(--neg)]/10 border border-[var(--neg)]/30/20 rounded-2xl space-y-3 text-center text-xs">
                <AlertTriangle size={20} className="text-[var(--neg)] mx-auto" />
                <p className="text-[var(--neg)] font-semibold">
                  {fillNodes(t('acceptInviteView.signedAsInvitationWasSent'), { email: <span className="font-bold">{user.email}</span>, email2: <span className="font-bold">{inviteDetails?.email}</span> })}
                </p>
                <p className="text-[var(--muted)] text-xs">
                  {fillNodes(t('acceptInviteView.pleaseSignOutSignAccept'), { email: <span className="font-bold text-[var(--faint)]">{inviteDetails?.email}</span> })}
                </p>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void handleAcceptInvite()}
                disabled={accepting}
                aria-busy={accepting || undefined}
                className="w-full py-3 btn-tonal font-bold text-xs rounded-xl transition-all flex items-center justify-center gap-2 shadow-lg disabled:opacity-50 cursor-pointer"
              >
                {accepting ? (
                  <><RefreshCw size={16} className="animate-spin" aria-hidden="true" /> <span>{t('acceptInviteView.joiningWorkspace')}</span></>
                ) : (
                  <>
                    <UserCheck size={16} />
                    <span>{t('acceptInviteView.acceptJoin', { workspaceName: inviteDetails?.workspaceName ?? '' })}</span>
                    <ArrowRight size={14} />
                  </>
                )}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
export default AcceptInviteView;
