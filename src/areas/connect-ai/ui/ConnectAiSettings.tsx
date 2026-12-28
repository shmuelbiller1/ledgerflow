/**
 * "Connect your AI": the plain-language page for letting an outside assistant read these books
 * and prepare work. It uses the same owner-only connection records as Settings → Developer, which
 * stays for developers, but this page avoids developer words. A person who may not connect an app
 * reads who can. The page also reports three anonymous funnel steps: seen, copied address (start)
 * and a completed connection (finish).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Link2, RefreshCw, Sparkles, Square } from 'lucide-react';
import { toast } from 'sonner';
import { runCommand } from '../../../lib/runCommand';
import { copyWithFeedback } from '../../../lib/clipboard';
import { screenLocale } from '../../../lib/monthTitle';
import { directionOf, useUiLanguage } from '../../../lib/i18n/useUiLanguage';
import { connectAppWords } from '../../../locales/areas/connect-app';
import { useArea } from '../../../locales/useArea';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useAuthStore } from '../../../stores/useAuthStore';
import type { PartnerGrantPublic } from '../../../lib/agentPartnerContract';
import { defaultAssistantAddress, recordConnectAiStage } from './connectAi';

interface ConnectedAppsBody {
  grants?: PartnerGrantPublic[];
  assistantAddress?: string;
}

export default function ConnectAiSettings() {
  const t = useArea(connectAppWords);
  const language = useUiLanguage();
  const role = useCurrentRole();
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const userId = useAuthStore(state => state.user?.uid ?? null);
  const [address, setAddress] = useState(defaultAssistantAddress);
  const [grants, setGrants] = useState<PartnerGrantPublic[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    if (role !== 'owner' || !workspaceId || !userId) {
      setGrants([]);
      setLoading(false);
      return;
    }
    const seq = ++requestSeq.current;
    setLoading(true);
    setError('');
    try {
      const body = await runCommand<ConnectedAppsBody>({ path: `/api/v1/workspaces/${workspaceId}/connected-apps` });
      if (requestSeq.current !== seq) return;
      const list = Array.isArray(body.grants) ? body.grants : [];
      setGrants(list);
      if (body.assistantAddress) setAddress(body.assistantAddress);
      if (list.some(grant => grant.status === 'active')) recordConnectAiStage(workspaceId, 'finished');
    } catch (err) {
      if (requestSeq.current !== seq) return;
      setError(err instanceof Error && err.message ? err.message : t('page.connected.failed'));
    } finally {
      if (requestSeq.current === seq) setLoading(false);
    }
  }, [role, workspaceId, userId, t]);

  useEffect(() => {
    if (!workspaceId || !userId) return;
    let live = true;
    recordConnectAiStage(workspaceId, 'seen');
    if (role === 'owner') void Promise.resolve().then(() => { if (live) void load(); });
    return () => { live = false; requestSeq.current += 1; };
  }, [role, workspaceId, userId, load]);

  const copyAddress = () => {
    void copyWithFeedback(address, t('address.copied'));
    recordConnectAiStage(workspaceId, 'started');
  };

  const stopAccess = async (grantId: string) => {
    if (!workspaceId || busyId) return;
    setBusyId(grantId);
    setError('');
    try {
      await runCommand({ path: `/api/v1/workspaces/${workspaceId}/connected-apps/${grantId}`, method: 'DELETE' });
      toast.success(t('page.connected.stopped'));
      await load();
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : t('page.connected.revokeFailed');
      setError(message);
      toast.error(message);
    } finally {
      setBusyId('');
    }
  };

  const activeGrants = grants.filter(grant => grant.status === 'active');
  const dateText = (iso: string) => new Date(iso).toLocaleDateString(screenLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
  const mayText = (grant: PartnerGrantPublic) => (grant.operations || []).map(op => t(`op.${op}` as Parameters<typeof t>[0])).join(' · ');
  const isOwner = role === 'owner';
  const card = 'min-w-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2';
  const sectionHeading = 'text-sm font-bold text-[var(--text)]';

  return (
    <main lang={language} dir={directionOf(language)} className="w-full max-w-4xl mx-auto space-y-5 p-4 md:p-6 text-[var(--text)]">
      <header className="space-y-2">
        <div className="flex items-center gap-3">
          <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--brass-line)] bg-[var(--brass-soft)] text-[var(--brass-text)]" aria-hidden="true">
            <Sparkles size={19} />
          </span>
          <h1 className="text-2xl font-bold text-[var(--text)]">{t('page.title')}</h1>
        </div>
        <p className="max-w-3xl text-sm text-[var(--muted)]">{t('page.intro')}</p>
      </header>

      {!isOwner && (
        <section role="note" className="rounded-xl border border-[var(--brass-line)] bg-[var(--brass-soft)] p-4 space-y-1">
          <p className="text-sm font-semibold text-[var(--text)]">{t('page.ownerOnly')}</p>
          <p className="text-sm text-[var(--muted)]">{t('page.ownerOnlyNote')}</p>
        </section>
      )}

      {isOwner && (
        <>
          <section className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-4" aria-labelledby="connect-ai-address-heading">
            <h2 id="connect-ai-address-heading" className="text-base font-bold text-[var(--text)] flex items-center gap-2">
              <Link2 size={18} aria-hidden="true" /> {t('page.address.title')}
            </h2>
            <ol className="list-decimal space-y-1 ps-5 text-sm text-[var(--text)]">
              <li>{t('page.address.step1')}</li>
              <li>{t('page.address.step2')}</li>
              <li>{t('page.address.step3')}</li>
            </ol>
            <div className="flex flex-wrap items-center gap-2">
              <code dir="ltr" className="min-w-0 flex-1 basis-64 break-all rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2.5 py-2 font-mono text-xs text-[var(--text)]">{address}</code>
              <button type="button" onClick={copyAddress} className="btn-primary min-h-11 px-3 text-sm flex items-center gap-2">
                <Copy size={15} aria-hidden="true" /> {t('address.copy')}
              </button>
            </div>
            <p className="text-xs text-[var(--muted)]">{t('page.address.later')}</p>
          </section>

          <section className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-labelledby="connect-ai-connected-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="connect-ai-connected-heading" className={sectionHeading}>{t('page.connected.title')}</h2>
              <button type="button" onClick={() => void load()} disabled={loading} aria-busy={loading || undefined}
                className="btn-quiet min-h-11 px-2 text-xs flex items-center gap-1.5 disabled:opacity-50">
                <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" /> {t('page.connected.reload')}
              </button>
            </div>
            {loading && activeGrants.length === 0 && <p role="status" className="text-sm text-[var(--muted)]">{t('page.connected.loading')}</p>}
            {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
            {!loading && !error && activeGrants.length === 0 && <p className="text-sm text-[var(--muted)]">{t('page.connected.none')}</p>}
            {activeGrants.map(grant => (
              <article key={grant.id} className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <h3 className="text-sm font-semibold text-[var(--text)] break-words">{grant.clientName}</h3>
                  {grant.purpose && <p className="text-xs text-[var(--muted)]">{grant.purpose}</p>}
                  <p className="text-xs text-[var(--muted)]">{t('page.connected.ends', { when: dateText(grant.expiresAt) })}</p>
                  <p className="text-xs text-[var(--muted)] break-words">{t('page.connected.may', { may: mayText(grant) })}</p>
                </div>
                <button type="button" onClick={() => void stopAccess(grant.id)} disabled={Boolean(busyId)}
                  aria-busy={busyId === grant.id || undefined}
                  className="btn-tonal min-h-11 px-3 text-xs text-[var(--neg)] flex items-center gap-1.5 disabled:opacity-50">
                  <Square size={13} aria-hidden="true" /> {busyId === grant.id ? t('page.connected.stopping') : t('page.connected.stop')}
                </button>
              </article>
            ))}
          </section>
        </>
      )}

      <section className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3" aria-labelledby="connect-ai-apps-heading">
        <h2 id="connect-ai-apps-heading" className={sectionHeading}>{t('page.apps.title')}</h2>
        <p className="text-xs text-[var(--muted)]">{t('page.apps.note')}</p>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <article className={card}>
            <h3 className="text-sm font-semibold text-[var(--text)]">{t('page.apps.claudeTitle')} <span className="ms-1 rounded-full border border-[var(--pos-line)] bg-[var(--pos-soft)] px-2 py-0.5 text-xs font-medium text-[var(--pos)]">{t('page.apps.claudeTested')}</span></h3>
            <p className="text-sm text-[var(--muted)]">{t('page.apps.claudeText')}</p>
          </article>
          <article className={card}>
            <h3 className="text-sm font-semibold text-[var(--text)]">{t('page.apps.otherTitle')}</h3>
            <p className="text-sm text-[var(--muted)]">{t('page.apps.otherText')}</p>
          </article>
        </div>
        <p className="text-xs text-[var(--muted)]">{t('page.apps.notTested')}</p>
      </section>

      <section className="space-y-3" aria-labelledby="connect-ai-truth-heading">
        <h2 id="connect-ai-truth-heading" className="text-base font-bold text-[var(--text)]">{t('page.truth.title')}</h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <article className={card}>
            <h3 className={sectionHeading}>{t('page.truth.seeTitle')}</h3>
            <ul className="list-disc space-y-1 ps-5 text-sm text-[var(--muted)]">
              <li>{t('page.truth.see1')}</li>
              <li>{t('page.truth.see2')}</li>
              <li>{t('page.truth.see3')}</li>
            </ul>
          </article>
          <article className={card}>
            <h3 className={sectionHeading}>{t('page.truth.doesTitle')}</h3>
            <ul className="list-disc space-y-1 ps-5 text-sm text-[var(--muted)]">
              <li>{t('page.truth.does1')}</li>
              <li>{t('page.truth.does2')}</li>
              <li>{t('page.truth.does3')}</li>
              <li>{t('page.truth.does4')}</li>
            </ul>
          </article>
          <article className={card}>
            <h3 className={sectionHeading}>{t('page.truth.stopTitle')}</h3>
            <p className="text-sm text-[var(--muted)]">{t('page.truth.stop1')}</p>
            <p className="text-sm text-[var(--muted)]">{t('page.truth.stop2')}</p>
          </article>
          <article className={card}>
            <h3 className={sectionHeading}>{t('page.truth.passwordTitle')}</h3>
            <p className="text-sm text-[var(--muted)]">{t('page.truth.password')}</p>
          </article>
        </div>
      </section>
    </main>
  );
}
