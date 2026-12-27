import { runCommand, commandErrorMessage } from '../../lib/runCommand';
import { commonWords } from '../../locales/areas/common';

import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { isEmailShape } from '../../lib/textShape';
import { dashboardWords } from '../../locales/areas/dashboard';
import { useArea } from '../../locales/useArea';

/**
 * EU-I1: "Invite my accountant" in one step — the owner types an address and the existing invite (Settings → Team)
 * is made with the Accountant role; the link to send is shown with Copy. Seats and billing are unchanged (a free
 * accountant seat is the owner's decision, not made here). Only the owner sees it, as only the owner may invite.
 */
export default function InviteAccountantCard() {
  const t = useArea(dashboardWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const isGuest = useAuthStore(s => s.isGuest);
  const role = useCurrentRole();
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const [link, setLink] = useState('');
  if (!workspaceId || isGuest || role !== 'owner') return null;

  const invite = async () => {
    const address = email.trim();
    if (!isEmailShape(address)) { toast.error(t('inviteAccountantCard.typeYourAccountantsEmailAddress')); return; }
    if (busy || pending.current) return;
    pending.current = true;
    setBusy(true);
    const asked = workspaceId;
    try {
      let body: { invite?: { token?: string }; message?: string };
      try {
        body = await runCommand({
          path: `/api/v1/workspaces/${encodeURIComponent(asked)}/invites`,
          method: 'POST',
          body: { email: address, role: 'accountant' },
        });
        if (useAuthStore.getState().currentWorkspaceId !== asked) return; // another set of books is open now
      } catch (err) {
        toast.error(commandErrorMessage(err, uiLanguageNow()));
        return;
      }
      const token = body.invite?.token;
      setLink(token ? `${window.location.origin}/invite/${token}` : '');
      setEmail('');
      toast.success(t('inviteAccountantCard.invitedAsYourAccountant', { address }));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('inviteAccountantCard.invitationWasNotMade'));
    } finally { pending.current = false; setBusy(false); }
  };

  return (
    <section aria-labelledby="invite-accountant-title" className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2">
      <h2 id="invite-accountant-title" className="font-bold text-[var(--text)]">{t('inviteAccountantCard.inviteMyAccountant')}</h2>
      <p className="text-xs text-[var(--muted)]">{t('inviteAccountantCard.theyGetTheirOwnSign')}</p>
      <div className="flex flex-wrap gap-2">
        <input type="email" aria-label={t('inviteAccountantCard.accountantsEmail')} value={email} onChange={e => setEmail(e.target.value)} placeholder={t('inviteAccountantCard.accountantExampleCom')}
          className="input-field min-h-11 flex-1 min-w-[12rem] px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] text-sm" />
        <button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => void invite()}
          className="btn-tonal min-h-11">{busy ? t('inviteAccountantCard.inviting') : t('inviteAccountantCard.invite')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
      </div>
      {link && (
        <p className="text-xs flex flex-wrap items-center gap-2" role="status">
          <span className="break-all">{t('inviteAccountantCard.sendThemLink', { link })}</span>
          <button type="button" className="btn-tonal min-h-11"
            onClick={() => { void navigator.clipboard?.writeText(link).then(() => toast.success(t('inviteAccountantCard.linkCopied')), () => toast.error(t('inviteAccountantCard.copyDidNotWorkSelect'))); }}>{t('inviteAccountantCard.copy')}</button>
        </p>
      )}
    </section>
  );
}
