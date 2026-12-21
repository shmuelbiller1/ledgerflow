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
interface AcceptInviteViewProps {
  token?: string;
  onSuccess?: () => void;
}

export const AcceptInviteView: React.FC<AcceptInviteViewProps> = ({ token: initialToken, onSuccess }) => {
  const [token] = useState<string>(() => {
    if (initialToken) return initialToken;
    if (typeof window === 'undefined') return '';
    return window.location.pathname.match(/\/invite\/([a-zA-Z0-9_-]+)/)?.[1] || '';
  });
  const [inviteDetails, setInviteDetails] = useState<{ email: string; workspaceName: string; role: string } | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(token));
  const [error, setError] = useState<string | null>(token ? null : 'No invite token provided');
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
          setError(data.message || 'Invalid or expired invite token');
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
    if (!token) return;

    try {
      setAccepting(true);
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        toast.error('Authentication required', { description: 'Please sign in to accept this workspace invite.' });
        return;
      }

      const data = await runCommand<{ status?: string; role?: string; workspaceId?: string; message?: string }>({
        path: `/api/v1/invites/${encodeURIComponent(token)}/accept`,
        method: 'POST',
        token: idToken,
      });

      if (data.status === 'success') {
        setAccepted(true);
        toast.success(`Successfully joined workspace as ${(data.role || 'member').toUpperCase()}!`);
        
        // Set workspace and navigate
        if (data.workspaceId && setCurrentWorkspaceId) {
          setCurrentWorkspaceId(data.workspaceId);
        }

        setSafeTimeout(() => {
          if (onSuccess) onSuccess();
          else if (setActiveTab) setActiveTab('executive-overview' as unknown as string);
        }, 1200);
      } else {
        toast.error('Failed to accept invite', { description: data.message || 'An error occurred' });
      }
    } catch (err) {
      toast.error('Acceptance error', { description: (err as Error).message });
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
            Workspace Invitation
          </h1>
          <p className="text-xs text-[var(--muted)]">
            {BRAND_NAME} Enterprise Permissioned Multi-User Invite
          </p>
        </div>

        {loading ? (
          <div className="py-12 text-center space-y-3">
            <RefreshCw size={24} className="animate-spin text-[var(--brass-text)] mx-auto" />
            <p className="text-xs font-mono text-[var(--muted)]">Verifying cryptographically signed invite token...</p>
          </div>
        ) : error ? (
          <div className="p-5 bg-[var(--neg)]/10 border border-[var(--neg)]/30/20 rounded-2xl space-y-3 text-center">
            <AlertTriangle size={28} className="text-[var(--neg)] mx-auto" />
            <h2 className="text-sm font-bold text-[var(--neg)]">Invitation Invalid or Expired</h2>
            <p className="text-xs text-[var(--faint)]">{error}</p>
          </div>
        ) : accepted ? (
          <div className="p-6 bg-[var(--pos)]/10 border border-[var(--pos)]/30/20 rounded-2xl space-y-3 text-center">
            <CheckCircle2 size={32} className="text-[var(--pos)] mx-auto animate-bounce" />
            <h2 className="text-base font-bold text-[var(--pos)]">Welcome to {inviteDetails?.workspaceName}!</h2>
            <p className="text-xs text-[var(--faint)]">Your role ({inviteDetails?.role?.toUpperCase()}) is active. Redirecting to workspace dashboard...</p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Invite Details Card */}
            <div className="p-4 bg-[var(--ink)]/40 border border-[var(--line)] rounded-2xl space-y-3 text-xs">
              <div className="flex justify-between items-center border-b border-[var(--line)] pb-2">
                <span className="text-[var(--muted)] font-medium">Workspace:</span>
                <span className="font-bold text-[var(--text)]">{inviteDetails?.workspaceName}</span>
              </div>
              <div className="flex justify-between items-center border-b border-[var(--line)] pb-2">
                <span className="text-[var(--muted)] font-medium">Invited Email:</span>
                <span className="font-mono font-bold text-[var(--brass-text)]">{inviteDetails?.email}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-[var(--muted)] font-medium">Assigned Role:</span>
                <span className="px-2 py-0.5 rounded text-xs font-black uppercase tracking-wider bg-[var(--brass)]/10 text-[var(--brass-text)] border border-[var(--brass)]/20">
                  {inviteDetails?.role}
                </span>
              </div>
            </div>

            {/* Auth State Handling */}
            {!user ? (
              <div className="p-4 bg-[var(--warn)]/10 border border-[var(--warn-line)]/20 rounded-2xl space-y-3 text-center text-xs">
                <Lock size={20} className="text-[var(--warn)] mx-auto" />
                <p className="text-[var(--warn)] font-semibold">
                  You must be signed in as <span className="underline font-bold">{inviteDetails?.email}</span> to accept this invitation.
                </p>
                <button
                  onClick={() => {
                    if (setActiveTab) setActiveTab('auth' as unknown as string);
                  }}
                  className="w-full py-2.5 bg-[var(--warn)] hover:bg-[var(--warn)] text-[var(--on-warn)] font-bold text-xs rounded-xl transition-all"
                >
                  Sign In / Create Account
                </button>
              </div>
            ) : emailMismatch ? (
              <div className="p-4 bg-[var(--neg)]/10 border border-[var(--neg)]/30/20 rounded-2xl space-y-3 text-center text-xs">
                <AlertTriangle size={20} className="text-[var(--neg)] mx-auto" />
                <p className="text-[var(--neg)] font-semibold">
                  Signed in as <span className="font-bold">{user.email}</span>. This invitation was sent to <span className="font-bold">{inviteDetails?.email}</span>.
                </p>
                <p className="text-[var(--muted)] text-xs">
                  Please sign out and sign in with <span className="font-bold text-[var(--faint)]">{inviteDetails?.email}</span> to accept.
                </p>
              </div>
            ) : (
              <button
                onClick={handleAcceptInvite}
                disabled={accepting}
                className="w-full py-3 btn-tonal font-bold text-xs rounded-xl transition-all flex items-center justify-center gap-2 shadow-lg disabled:opacity-50 cursor-pointer"
              >
                {accepting ? (
                  <RefreshCw size={16} className="animate-spin" />
                ) : (
                  <>
                    <UserCheck size={16} />
                    <span>Accept & Join {inviteDetails?.workspaceName}</span>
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
