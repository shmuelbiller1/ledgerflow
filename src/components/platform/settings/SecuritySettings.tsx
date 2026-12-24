import { readUnsavedCodesFlag, writeUnsavedCodesFlag } from '../../../lib/recoveryCodesReminder';
import { runCommand, ServerCommandError } from '../../../lib/runCommand';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { screenLazy as lazy } from '../../../lib/screenLazy';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { Lock, ShieldCheck, AlertCircle, RefreshCw } from 'lucide-react';
import { cn, safeConfirm } from '../../../lib/utils';
import { describeError } from '../../../lib/errorRemedies';
import { uiLanguageNow } from '../../../lib/i18n/uiLanguageNow';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useTransactionActions } from '../../../hooks/useTransactionActions';
import { multiFactor, TotpMultiFactorGenerator, type TotpSecret } from '../../../lib/db/auth';
import { totpDigits } from '../../../lib/totpCode';
import { auth } from '../../../firebase';
import { toast } from 'sonner';
import { RequireRole } from '../../ui/RequireRole';
import { useUIStore } from '../../../stores/useUIStore';
import RetentionSettingsPanel from './RetentionSettingsPanel';
import { retentionFor } from '../../../lib/retentionPolicy';
import AsyncButton from '../../ui/AsyncButton';
import RecoveryCodesPanel, { RecoveryCodesList } from './RecoveryCodesPanel';
import { recoveryCodesCall } from './recoveryCodesApi';
import PasskeySettings from './PasskeySettings';
import RequireTwoStepPanel from './RequireTwoStepPanel';
import TwoPersonRulePanel from './TwoPersonRulePanel';
import AccessReviewPanel from './AccessReviewPanel';
import { TWO_STEP_CHANGED } from '../../../lib/accessReview';
import AuditEvidencePackPanel from './AuditEvidencePackPanel';
import { inBackground } from '../../../lib/inBackground';
import CrashReportPreference from '../../legal/CrashReportPreference';

import { BRAND_NAME, BRAND } from '../../../config/brand';
import { settingsAccessWords } from '../../../locales/areas/settings-access';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { screenLocale } from '../../../lib/monthTitle';
import { stateWord } from '../../../lib/stateWord';
type AuthenticatorFactor = Awaited<ReturnType<ReturnType<typeof multiFactor>['getFactors']>>[number];

const ActiveSessionsSection = lazy(() => import('./ActiveSessionsSection'));

interface LoginAuditEntry {
  id: string;
  event?: string;
  provider?: string;
  ip?: string;
  timestamp?: string;
}

export function RecentSignInsSection() {
  const t = useArea(settingsAccessWords);
  const uid = useAuthStore(s => s.user?.uid);
  const available = useAuthStore(s => Boolean(s.user && !s.user.isAnonymous && !s.isGuest));
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([uid, available, attempt]);
  const [result, setResult] = useState<{ key: string; audits?: LoginAuditEntry[]; error?: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!uid || !available) return;
    void (async () => {
      try {
        const body = await runCommand<{ loginAudits?: unknown; data?: { audits?: unknown } }>({ path: '/api/v1/auth/login-audits' });
        const list = body?.loginAudits || body?.data?.audits;
        if (!Array.isArray(list) || list.some(entry => !entry || typeof entry.id !== 'string')) throw new Error(settingsAccessWords.t('securitySettings.serverReturnedInvalidActivityList'));
        if (!cancelled) setResult({ key, audits: list });
      } catch (err) {
        if (!cancelled) setResult({ key, error: err instanceof Error ? err.message : settingsAccessWords.t('securitySettings.activityCouldNotBeLoaded') });
      }
    })();
    return () => { cancelled = true; };
  }, [uid, available, key]);
  const current = result?.key === key ? result : null;
  const audits = current?.audits;
  const eventLabel = (event?: string) => event === 'login' ? t('securitySettings.signed') : event === 'logout' ? t('securitySettings.signedOut') : event === 'token_refresh' ? t('securitySettings.sessionRefreshed') : event === 'login_failed' || event === 'failed_login' ? t('securitySettings.failedSign') : t('securitySettings.authenticationEvent');

  return (
    <div className="p-6 bg-[var(--ink)]/50 border border-[var(--line)] rounded-xl space-y-3">
      <div className="space-y-1">
        <h3 className="text-base font-black text-[var(--text)] uppercase tracking-tight">{t('securitySettings.recentSignActivity')}</h3>
        <p className="text-xs font-medium text-[var(--muted)] leading-relaxed">
          {t('securitySettings.upEightRecentServerRecorded')}
        </p>
      </div>
      {!available ? <p className="text-xs text-[var(--muted)]">{t('securitySettings.signViewAccountActivity')}</p> : current?.error ? (
        <p role="alert" className="text-xs text-[var(--neg)]">{fillNodes(t('securitySettings.couldNotLoadSignActivity'), { error: current.error, link: <button type="button" className="min-h-11 underline" onClick={() => setAttempt(a => a + 1)}>{t('securitySettings.retryLoadingActivity')}</button> })}</p>
      ) : !audits ? <p role="status" className="text-xs text-[var(--muted)]">{t('securitySettings.loadingAccountActivity')}</p> : audits.length > 0 ? (
        <ul className="divide-y divide-[var(--line)] text-xs">
          {audits.slice(0, 8).map(entry => (
            <li key={entry.id} className="py-2 flex items-center justify-between gap-4">
              <span className="font-semibold text-[var(--text)]">{eventLabel(entry.event)}{entry.provider ? ` (${entry.provider})` : ''}</span>
              <span className="text-[var(--muted)] tabular-nums">{entry.ip ? `${entry.ip} · ` : ''}{entry.timestamp ? new Date(entry.timestamp).toLocaleString(screenLocale()) : ''}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-[var(--muted)]">{t('securitySettings.noRecentAuthenticationEventsReturned')}</p>
      )}
    </div>
  );
}

/** Personal account settings: independent of the user's workspace role. */
export function TwoStepLoginSettings({ onRecoveryCodesPending }: { onRecoveryCodesPending?: (pending: boolean) => void } = {}) {
  const uid = useAuthStore(s => s.user?.uid);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const available = useAuthStore(s => Boolean(s.user && !s.user.isAnonymous && !s.isGuest));
  return <TwoStepLoginPanel key={JSON.stringify([uid, workspaceId, available])} onRecoveryCodesPending={onRecoveryCodesPending} />;
}

function TwoStepLoginPanel({ onRecoveryCodesPending }: { onRecoveryCodesPending?: (pending: boolean) => void }) {
  const t = useArea(settingsAccessWords);
  const [user] = useState(() => useAuthStore.getState().user);
  const [workspaceId] = useState(() => useAuthStore.getState().currentWorkspaceId);
  const [available] = useState(() => Boolean(user && !user.isAnonymous && !useAuthStore.getState().isGuest));
  const [factors, setFactors] = useState<AuthenticatorFactor[] | null>(null);
  const [secret, setSecret] = useState<TotpSecret | null>(null);
  const [removing, setRemoving] = useState<AuthenticatorFactor | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // Recovery codes made right after an authenticator is verified: setup is not finished until they are saved.
  const [freshCodes, setFreshCodes] = useState<string[] | null>(null);
  const [codesPending, setCodesPending] = useState(false);
  // 'checking' / 'making' while a request runs (one at a time: two POSTs would end each other's codes);
  // 'unknown' when the status could not be read (never treated as "no codes", which would replace saved ones).
  const [codesStep, setCodesStep] = useState<'idle' | 'checking' | 'making' | 'unknown'>('idle');
  const codesInFlight = useRef(false);
  // A creation request that failed may still have stored codes the person never saw; the next try replaces them.
  const unseenBatch = useRef(false);
  const generation = useRef(0);
  // Survives a reload or closed tab between "codes shown" and "Done" (a flag only, never the codes).
  const markUnsaved = (on: boolean) => writeUnsavedCodesFlag(user?.uid, on);
  const running = useRef(false);
  const codeRef = useRef<HTMLInputElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const id = useId();
  const current = useCallback((version: number) => generation.current === version && useAuthStore.getState().user?.uid === user?.uid && useAuthStore.getState().currentWorkspaceId === workspaceId && !useAuthStore.getState().isGuest, [user?.uid, workspaceId]);

  useEffect(() => {
    const version = ++generation.current;
    if (available && user) {
      void multiFactor(user).getFactors().then(list => {
        if (!current(version)) return;
        setFactors(list);
        let unsaved = readUnsavedCodesFlag(user.uid);
        // Codes only exist alongside a verified authenticator; with none (e.g. a recovery code removed it) the
        // flag is stale and must not block adding a new one.
        if (unsaved && !list.some(f => f.status === 'verified')) { writeUnsavedCodesFlag(user.uid, false); unsaved = false; }
        if (unsaved) {
          unseenBatch.current = true; setCodesPending(true);
          setError(settingsAccessWords.t('securitySettings.yourLastRecoveryCodesWere'));
        }
      }).catch(e => { if (current(version)) setError(e instanceof Error ? e.message : settingsAccessWords.t('securitySettings.couldNotLoadAuthenticators')); });
    }
    return () => { generation.current = version + 1; };
  }, [user, available, current]);

  useEffect(() => { if (secret || removing) codeRef.current?.focus(); }, [secret, removing]);

  /**
   * After an authenticator is verified: keep codes the person already saved (adding a backup app), else
   * make the first ones. One request at a time, and an unreadable status is never read as "none".
   */
  const startCodesStep = async () => {
    if (codesInFlight.current) return;
    codesInFlight.current = true;
    // Same account and page as when it started: never send or show anything for a different signed-in account.
    const version = generation.current;
    // Hold the setup gate from the start: Continue must not be possible while the status is still being read.
    setError(''); setCodesStep('checking'); setCodesPending(true); onRecoveryCodesPending?.(true);
    try {
      let left: number;
      try {
        left = (await recoveryCodesCall('GET')).left ?? 0;
        if (!current(version)) return;
      } catch (e) {
        if (!current(version)) return;
        setCodesPending(true); onRecoveryCodesPending?.(true); setCodesStep('unknown');
        setError(e instanceof Error ? t('securitySettings.couldNotCheckYourRecovery', { reason: e.message }) : t('securitySettings.couldNotCheckYourRecovery2'));
        return;
      }
      if (left > 0 && !unseenBatch.current) {
        setCodesPending(false); onRecoveryCodesPending?.(false); setCodesStep('idle');
        setNotice(t('securitySettings.authenticatorAddedYourSavedRecovery'));
        return;
      }
      setCodesPending(true); onRecoveryCodesPending?.(true); setCodesStep('making');
      setNotice(t('securitySettings.authenticatorAddedTwoStepLogin'));
      unseenBatch.current = true; markUnsaved(true);
      try {
        const made = await recoveryCodesCall('POST');
        if (!current(version)) return;
        if (!made.codes?.length) throw new Error(t('securitySettings.noRecoveryCodesCameBack'));
        unseenBatch.current = false;
        setFreshCodes(made.codes); setCodesStep('idle');
      } catch (e) {
        if (!current(version)) return;
        setCodesStep('idle');
        setError(e instanceof Error ? t('securitySettings.recoveryCodesCouldNotBe', { reason: e.message }) : t('securitySettings.recoveryCodesCouldNotBe2'));
      }
    } finally {
      codesInFlight.current = false;
    }
  };
  const finishCodes = () => {
    unseenBatch.current = false; markUnsaved(false);
    setFreshCodes(null); setCodesPending(false); setNotice(t('securitySettings.twoStepLoginYourRecovery'));
    onRecoveryCodesPending?.(false);
    statusRef.current?.focus();
  };

  const run = async (action: 'reload' | 'add' | 'verify' | 'remove' | 'cancel', factor?: AuthenticatorFactor) => {
    if (!available || !user || running.current) return;
    const version = generation.current;
    running.current = true; setBusy(true); setError(''); setNotice('');
    try {
      const mfa = multiFactor(user);
      if (action === 'add') {
        // An abandoned setup (page closed mid-way) stays in the account; clear it first so they never pile up
        // to Supabase's factor limit or block a new setup.
        for (const stale of (await mfa.getFactors()).filter(f => f.status === 'unverified')) {
          await mfa.cancelEnrollment(stale.id).catch((err) => { console.warn('[SecuritySettings] Unfinished setup cleanup failed:', err); });
        }
        const next = await TotpMultiFactorGenerator.generateSecret(await mfa.getSession());
        if (current(version)) { setSecret(next); setCode(''); }
        else { await mfa.cancelEnrollment(next.factorId).catch((err) => { console.warn('[SecuritySettings] Stale MFA enrollment cleanup failed:', err); }); }
      } else if (action === 'verify' && secret) {
        await mfa.enroll(TotpMultiFactorGenerator.assertionForEnrollment(secret, code));
        if (!current(version)) return;
        setSecret(null); setCode('');
        void startCodesStep();
        // window.Event, not the bare global: a test document rejects an Event from another realm.
        window.dispatchEvent(new window.Event(TWO_STEP_CHANGED));
      } else if (action === 'remove' && removing) {
        await mfa.remove(removing.id, code);
        if (!current(version)) return;
        setRemoving(null); setCode(''); setNotice(t('securitySettings.authenticatorRemoved'));
        window.dispatchEvent(new window.Event(TWO_STEP_CHANGED));
      } else if (action === 'cancel') {
        const factorId = secret?.factorId || factor?.id;
        if (!factorId) return;
        await mfa.cancelEnrollment(factorId);
        if (!current(version)) return;
        setSecret(null); setCode(''); setNotice(t('securitySettings.unfinishedSetupCanceled'));
      }
      if (action !== 'add' && current(version)) {
        setFactors(null);
        const list = await mfa.getFactors();
        if (current(version)) { setFactors(list); statusRef.current?.focus(); }
      }
    } catch (e) {
      if (current(version)) { setError(e instanceof Error ? e.message : t('securitySettings.authenticatorActionFailedPleaseRetry')); codeRef.current?.focus(); }
    } finally {
      if (current(version)) { running.current = false; setBusy(false); }
    }
  };

  const verified = factors?.filter(f => f.status === 'verified') || [];
  const setup = Boolean(secret || removing);
  const buttonClass = 'min-h-11 max-w-full';
  return (
    <section aria-labelledby={`${id}-title`} className="p-6 bg-[var(--ink)] border border-[var(--line)] rounded-xl space-y-4 min-w-0">
      <h3 id={`${id}-title`} className="text-base font-black text-[var(--text)] uppercase tracking-tight">{t('accessReviewPanel.twoStepLogin')}</h3>
      <p className="text-xs text-[var(--muted)]">{t('securitySettings.useAuthenticatorAppYourAccount')}</p>
      <p ref={statusRef} tabIndex={-1} role="status" className="text-sm text-[var(--text)]">{!available ? t('securitySettings.signManageYourAuthenticators') : factors === null ? t('securitySettings.authenticatorStatusUnavailableUntilLoads') : verified.length ? verified.length === 1 ? t('securitySettings.twoStepLogin1Authenticator') : t('securitySettings.twoStepLoginAuthenticators', { count: verified.length }) : t('securitySettings.twoStepLoginOff')}</p>
      {error && <p role="alert" className="text-sm text-[var(--neg)] break-words">{error}</p>}
      {notice && <p role="status" className="text-sm text-[var(--pos)]">{notice}</p>}
      {codesPending && <div className="space-y-3 border-t border-[var(--line)] pt-4" role="group" aria-label={t('securitySettings.saveYourRecoveryCodes')}>
        <h4 className="text-sm font-bold text-[var(--text)]">{t('securitySettings.saveYourRecoveryCodes')}</h4>
        <p className="text-xs text-[var(--muted)]">{t('securitySettings.ifYouLoseDeviceYour')}</p>
        {freshCodes
          ? <RecoveryCodesList codes={freshCodes} onDone={finishCodes} requireConfirm />
          : <AsyncButton type="button" variant="primary" className={buttonClass} disabled={codesStep === 'checking' || codesStep === 'making'} onClick={startCodesStep}>
            {codesStep === 'checking' ? t('securitySettings.checking') : codesStep === 'making' ? t('securitySettings.makingCodes') : codesStep === 'unknown' ? t('securitySettings.checkRecoveryCodesAgain') : t('recoveryCodesPanel.makeRecoveryCodes')}
          </AsyncButton>}
      </div>}
      {available && !setup && !codesPending && <>
        <ul className="space-y-3">{factors?.map(factor => <li key={factor.id} className="flex flex-wrap items-center justify-between gap-3">
          <span className="min-w-0 break-words text-sm">{t(factor.status === 'verified' ? 'securitySettings.verified' : 'securitySettings.unfinishedSetup', { friendlyname: factor.friendly_name || t('securitySettings.authenticator') })}</span>
          {factor.status === 'verified' ? <button type="button" disabled={busy} className={`${buttonClass} px-4 border border-[var(--line)] rounded-xl`} onClick={() => { setRemoving(factor); setCode(''); setError(''); setNotice(''); }}>{t('securitySettings.remove', { friendlyname: factor.friendly_name || t('securitySettings.authenticator2') })}</button> : <AsyncButton type="button" disabled={busy} variant="secondary" className={buttonClass} onClick={() => run('cancel', factor)}>{t('securitySettings.cancelUnfinishedSetup')}</AsyncButton>}
        </li>)}</ul>
        <div className="flex flex-wrap gap-3">
          <button type="button" disabled={busy || factors === null} className={`${buttonClass} px-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl`} onClick={() => run('add')}>{busy ? t('recoveryCodesPanel.working') : t('securitySettings.addAuthenticator')}</button>
          <AsyncButton type="button" disabled={busy} variant="secondary" className={buttonClass} onClick={() => run('reload')}>{t('securitySettings.reloadStatus')}</AsyncButton>
        </div>
        {verified.length > 0 && <RecoveryCodesPanel />}
      </>}
      {setup && <div className="space-y-3">
        {secret ? <>
          <p className="text-sm">{t('securitySettings.scanQrCodeEnterSetup')}</p>
          {secret.qrCodeSvg && <img src={secret.qrCodeSvg} alt={t('securitySettings.qrCodeAddYourAuthenticator', { product: BRAND_NAME })} className="w-40 h-40 bg-[var(--panel)] p-2 rounded" />}
          <code className="block break-all text-sm text-[var(--text)]">{secret.secretKey}</code>
        </> : <p className="text-sm">{verified.length === 1 ? t('securitySettings.removeEnterCurrentCodeFrom', { friendlyname: removing?.friendly_name || t('securitySettings.authenticator3') }) : `${t('securitySettings.removeEnterCurrentCodeFrom2', { friendlyname: removing?.friendly_name || t('securitySettings.authenticator3') })} `}</p>}
        <label htmlFor={`${id}-code`} className="block text-sm">{t('securitySettings.current6DigitAuthenticatorCode')}</label>
        <input ref={codeRef} id={`${id}-code`} type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={9} value={code} readOnly={busy} onChange={e => setCode(totpDigits(e.target.value))} className="input-field min-h-11 w-full max-w-48 px-3 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-[var(--text)]" />
        <div className="flex flex-wrap gap-3">
          <AsyncButton type="button" disabled={busy || !/^\d{6}$/.test(code)} className={buttonClass} variant={secret ? 'primary' : 'danger'} onClick={() => run(secret ? 'verify' : 'remove')}>{secret ? t('securitySettings.verifyAdd') : t('securitySettings.verifyRemove')}</AsyncButton>
          {secret ? <AsyncButton type="button" variant="secondary" className={buttonClass} disabled={busy} onClick={() => run('cancel')}>{t('securitySettings.cancelSetup')}</AsyncButton> : <button type="button" className={`${buttonClass} px-4 border border-[var(--line)] rounded-xl`} disabled={busy} onClick={() => { setRemoving(null); setCode(''); setError(''); statusRef.current?.focus(); }}>{t('securitySettings.cancelRemoval')}</button>}
        </div>
      </div>}
    </section>
  );
}

/** Workspace security, period locking, two-step authentication, retention, and deletion settings. */
export default function SecuritySettings() {
  const t = useArea(settingsAccessWords);
  const lockDate = useLedgerStore(s => s.lockDate);
  const [isResetting, setIsResetting] = useState(false);
  const currentWorkspaceId = useAuthStore(state => state.currentWorkspaceId);
  const sessionBoundaryKey = useAuthStore(state =>
    JSON.stringify([
      state.user?.uid ?? null,
      state.currentWorkspaceId ?? null,
      Boolean(state.user && !state.user.isAnonymous && !state.isGuest),
    ]),
  );
  const txActions = useTransactionActions();

  const handleLockDateChange = async (dateStr: string | null) => {
    if (dateStr) {
      await txActions.handleCloseMonth(dateStr);
    } else {
      // If we want to allow clearing, we'd need a route for that, 
      // but for now we follow the audit which emphasizes close-month.
      // Reopening needs a reason and the right role: it is done in Month-End Close.
      toast.info(t('securitySettings.reopenClosedPeriodUseMonth'));
      useUIStore.getState().setActiveTab('month-end-close');
    }
  };

  const handleSystemPurge = async () => {
    if (!currentWorkspaceId) return;

    setIsResetting(true);
    try {
        await txActions.handleResetWorkspace();
    } catch (err) {
        const described = describeError(err, 'delete', uiLanguageNow());
        toast.error(described.title, { description: described.remedy });
    } finally {
        setIsResetting(false);
    }
  };

  return (
    <div className="space-y-10">
      <CrashReportPreference />
      <RequireTwoStepPanel />
      <TwoPersonRulePanel />
      <AccessReviewPanel />
      <AuditEvidencePackPanel />
      {/* Fiscal Period Locking */}
      <div className="ledger-card p-8 md:p-10 bg-[var(--surface)] border border-[var(--line)] shadow-sm rounded-2xl">
        <div className="flex items-center gap-5 mb-8">
          <div className="w-12 h-12 bg-[var(--brass)] text-[var(--ink)] rounded-xl flex items-center justify-center shadow-md">
            <Lock aria-hidden="true" size={24} />
          </div>
          <div>
            <h2 className="text-2xl font-black text-[var(--text)] uppercase tracking-wider">{t('securitySettings.fiscalPeriodLocking')}</h2>
            <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mt-1">{t('securitySettings.closedDatesChangedOnlyOverride')}</p>
          </div>
        </div>

        <div className="flex flex-col md:flex-row items-stretch md:items-center gap-6 p-6 bg-[var(--ink)]/50 rounded-xl border border-[var(--line)]">
          <div className="flex-1 space-y-1">
            <p className="text-sm font-bold text-[var(--text)] uppercase tracking-tight">{t('securitySettings.closedPeriodLockDate')}</p>
            <p className="text-xs text-[var(--muted)] leading-relaxed font-bold uppercase tracking-widest">
              {t('securitySettings.transactionsBeforeDateCannotBe')}
            </p>
          </div>
          <input aria-label={t('securitySettings.closedPeriodLockDate')}
            type="date" 
            value={lockDate || ''}
            onChange={(e) => handleLockDateChange(e.target.value || null)}
            className="input-field bg-[var(--surface)] border border-[var(--line)] px-4 py-2.5 rounded-xl font-bold text-[var(--text)] outline-none focus:border-[var(--focus)] shadow-sm"
          />
        </div>
      </div>

      <div className="ledger-card p-8 md:p-10 bg-[var(--surface)] border border-[var(--line)] shadow-sm rounded-2xl">
        <div className="flex items-center gap-5 mb-8">
          <div className="w-12 h-12 bg-[var(--ink)] border border-[var(--line)] rounded-xl flex items-center justify-center shadow-sm">
            <ShieldCheck aria-hidden="true" size={24} className="text-[var(--pos)]" />
          </div>
          <div>
            <h2 className="text-2xl font-black text-[var(--text)] uppercase tracking-wider">{t('securitySettings.highIntegrityFirewall')}</h2>
            <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest mt-1">{t('securitySettings.zeroTrustModalConfiguration')}</p>
          </div>
        </div>

        <div className="flex flex-col gap-4">
          {[
            { label: t('securitySettings.ruleEncryption'), status: 'AES-256 GCM', desc: t('securitySettings.symmetricEncryptionAllStoredRule'), active: true },
            { label: t('securitySettings.institutionalSync'), status: t('securitySettings.realTime'), desc: t('securitySettings.secureProfileSynchronizationFirestoreEnterprise'), active: true },
            { label: t('securitySettings.deterministicFallback'), status: t('securitySettings.enabled'), desc: t('securitySettings.automaticallySwitchAlgorithmicLogicIf'), active: true },
            { label: t('securitySettings.blockchainHashing'), status: t('securitySettings.queued'), desc: t('securitySettings.optionalCommitLedgerHashesImmutable'), active: false }
          ].map((item) => (
            <div key={item.label} className="flex items-start gap-6 p-5 bg-[var(--ink)]/40 border border-[var(--line)] rounded-xl hover:border-[var(--brass-line)] transition-all group">
              <div className="flex-1">
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs font-bold text-[var(--brass-text)] uppercase tracking-widest">{item.label}</p>
                  <span className={cn(
                    "px-2.5 py-0.5 rounded-md text-xs font-bold uppercase tracking-wider border",
                    item.active ? "bg-[var(--pos)]/10 text-[var(--pos)] border-[var(--pos)]/20" : "bg-[var(--surface)] text-[var(--muted)] border-[var(--line)]"
                  )}>
                    {stateWord(item.status)}
                  </span>
                </div>
                <p className="text-xs font-semibold text-[var(--text)] leading-relaxed">{item.desc}</p>
              </div>
            </div>
          ))}

          <div className="pt-6 mt-4 border-t border-[var(--line)] space-y-6">
            <TwoStepLoginSettings />
            <PasskeySettings />

            <React.Suspense fallback={<div className="p-6 bg-[var(--ink)] border border-[var(--line)] rounded-xl text-xs text-[var(--muted)]">{t('activeSessionsSection.loadingActiveSessions')}</div>}>
              <ActiveSessionsSection key={sessionBoundaryKey} />
            </React.Suspense>

            <RecentSignInsSection key={sessionBoundaryKey} />

            <div className="p-6 bg-[var(--ink)]/50 border border-[var(--line)] rounded-xl flex flex-col md:flex-row items-center justify-between gap-6">
                <div className="space-y-1">
                  <h3 className="text-base font-black text-[var(--text)] uppercase tracking-tight">{t('securitySettings.downloadMyData')}</h3>
                  <p className="text-xs font-medium text-[var(--muted)] leading-relaxed max-w-md">
                    {t('securitySettings.yourProfileWorkspacesYouBelong')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      // read the body exactly once: calling res.json() twice left this saving "{}"
                      const mine = await runCommand({ path: '/api/v1/account/my-data' });
                      const blob = new Blob([JSON.stringify(mine, null, 2)], { type: 'application/json' });
                      const link = document.createElement('a');
                      link.href = URL.createObjectURL(blob);
                      link.download = `${BRAND.fileSlug}-my-data.json`;
                      link.click();
                      URL.revokeObjectURL(link.href);
                    } catch (err) {
                      const described = describeError(err, 'get', uiLanguageNow());
                      toast.error(described.title, { description: described.remedy });
                    }
                  }}
                  className="px-6 py-3 bg-[var(--surface)] border border-[var(--line)] text-[var(--text)] rounded-xl text-xs font-bold uppercase tracking-wider transition-all flex items-center gap-2 shrink-0"
                >
                  {t('securitySettings.downloadMyData')}
                </button>
            </div>

            <div className="p-6 bg-[var(--neg)]/5 border border-[var(--neg)]/30/20 rounded-xl flex flex-col md:flex-row items-center justify-between gap-6">
                <div className="space-y-1">
                  <h3 className="text-base font-black text-[var(--neg)] uppercase tracking-tight">{t('securitySettings.deleteUserAccount')}</h3>
                  <p className="text-xs font-medium text-[var(--muted)] leading-relaxed max-w-md">
                    {t('securitySettings.deletesYourSignPersonalData')}
                  </p>
                </div>
                <button 
                  onClick={async () => {
                    if (safeConfirm(t('securitySettings.deleteYourAccountYourSign'))) {
                      try {
                        try {
                          await runCommand({ path: '/api/v1/auth/delete-account', method: 'DELETE' });
                        } catch (err) {
                          // 409 means someone else still owns a workspace you are in; that is a
                          // refusal to explain, not a failure to report as "that did not work"
                          if (err instanceof ServerCommandError && err.status === 409) {
                            toast.error(t('securitySettings.yourAccountWasNotDeleted'), { description: err.message });
                            return;
                          }
                          throw err;
                        }
                        toast.success(t('securitySettings.yourAccountWasDeleted'));
                        inBackground(auth.signOut(), 'Your account was deleted, but signing out failed. Sign out again, or close this tab.');
                      } catch (err) {
                        const described = describeError(err, 'delete', uiLanguageNow());
                        toast.error(described.title, { description: described.remedy });
                      }
                    }
                  }}
                  className="px-6 py-3 bg-[var(--neg)] text-[var(--on-neg)] rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-[var(--neg)] transition-all shadow-md flex items-center gap-2 cursor-pointer shrink-0"
                >
                  <AlertCircle aria-hidden="true" size={14} />
                  {t('securitySettings.deleteAccount')}
                </button>
            </div>

            <RetentionSettingsPanel />

            <div className="p-6 bg-[var(--neg)]/5 border border-[var(--neg)]/30/20 rounded-xl flex flex-col md:flex-row items-center justify-between gap-6">
                <div className="space-y-1">
                  <h3 className="text-base font-black text-[var(--neg)] uppercase tracking-tight">{t('securitySettings.deleteWorkspace')}</h3>
                  <p className="text-xs font-medium text-[var(--muted)] leading-relaxed max-w-md">
                    {t('securitySettings.everythingWorkspaceDeletedAfterDays', { deletionGraceDays: retentionFor(useAuthStore.getState().getCurrentWorkspace()).deletionGraceDays })}</p>
                </div>
                <RequireRole requiredRole="owner" disableOnly tooltip={t('securitySettings.onlyOwnerCanDeleteWorkspace')}>
                  <button 
                    onClick={handleSystemPurge}
                    disabled={isResetting}
                    className="px-6 py-3 bg-[var(--neg)] text-[var(--on-neg)] rounded-xl text-xs font-bold uppercase tracking-wider hover:bg-[var(--neg)] transition-all shadow-md flex items-center gap-2 disabled:opacity-50 cursor-pointer shrink-0"
                  >
                    {isResetting ? <RefreshCw aria-hidden="true" size={14} className="animate-spin" /> : <AlertCircle aria-hidden="true" size={14} />}
                    {isResetting ? t('securitySettings.deleting') : t('securitySettings.deleteWorkspace2')}
                  </button>
                </RequireRole>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
