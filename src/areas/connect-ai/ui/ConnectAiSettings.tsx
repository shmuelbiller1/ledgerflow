/**
 * "Connect your AI": the plain-language page for letting an outside assistant read these books
 * and prepare work. It uses the same owner-only connection records as Settings → Developer, which
 * stays for developers, but this page avoids developer words. A person who may not connect an app
 * reads who can. The page also reports two funnel steps it can see: seen and copied address
 * (start). The server writes finish only when a connection is really made.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Link2, RefreshCw, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { runCommand } from '../../../lib/runCommand';
import { copyWithFeedback } from '../../../lib/clipboard';
import { screenLocale } from '../../../lib/monthTitle';
import { formatCurrency } from '../../../lib/moneyFormat';
import { bookCurrencyFrom } from '../../../lib/bookCurrency';
import { directionOf, useUiLanguage } from '../../../lib/i18n/useUiLanguage';
import { connectAppWords } from '../../../locales/areas/connect-app';
import { useArea } from '../../../locales/useArea';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useAuthStore } from '../../../stores/useAuthStore';
import { PARTNER_OPERATION_NAMES, type PartnerGrantPublic } from '../../../lib/agentPartnerContract';
import { defaultAssistantAddress, recordConnectAiSeen, recordConnectAiStage } from './connectAi';
import ConnectedAppManage from './ConnectedAppManage';

interface ConnectedAppsBody {
  grants?: PartnerGrantPublic[];
  assistantAddress?: string;
}

const READ_ONLY_OPERATIONS = new Set(['capabilities.read', 'reports.read', 'books.read', 'status.read']);

export default function ConnectAiSettings() {
  const t = useArea(connectAppWords);
  const language = useUiLanguage();
  const role = useCurrentRole();
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const userId = useAuthStore(state => state.user?.uid ?? null);
  const home = useAuthStore(state => bookCurrencyFrom(state.getCurrentWorkspace() as never) ?? '');
  const [address, setAddress] = useState(defaultAssistantAddress);
  const [grants, setGrants] = useState<PartnerGrantPublic[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [selectedId, setSelectedId] = useState('');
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
      setSelectedId(current => list.some(grant => grant.id === current) ? current : '');
      if (body.assistantAddress) setAddress(body.assistantAddress);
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
    void recordConnectAiSeen(workspaceId, userId);
    if (role === 'owner') void Promise.resolve().then(() => { if (live) void load(); });
    return () => { live = false; requestSeq.current += 1; };
  }, [role, workspaceId, userId, load]);

  const copyAddress = () => {
    void copyWithFeedback(address, t('address.copied'));
    recordConnectAiStage(workspaceId, 'started');
  };

  const activeGrants = grants.filter(grant => grant.status === 'active');
  const dateText = (iso: string) => new Date(iso).toLocaleDateString(screenLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
  const summaryOf = (grant: PartnerGrantPublic) => {
    const alone = grant.recording?.recordAlone;
    const currency = alone?.currency || home;
    if (alone?.enabled === true && alone.askAboveCents && currency
      && grant.operations.includes('drafts.prepare') && grant.operations.includes('drafts.record')) {
      return t('page.connected.recordsAlone', { amount: formatCurrency(alone.askAboveCents, currency) });
    }
    const prepares = grant.operations.some(operation => !READ_ONLY_OPERATIONS.has(operation));
    return prepares ? t('page.connected.prepares') : t('page.connected.readOnly');
  };
  const freshOperations = PARTNER_OPERATION_NAMES.filter(operation =>
    activeGrants.some(grant => (grant.newOperations ?? []).includes(operation)));
  const isOwner = role === 'owner';
  const card = 'min-w-0 rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2';
  const sectionHeading = 'text-sm font-bold text-[var(--text)]';

  const allowAllFresh = async () => {
    if (!workspaceId || busyId) return;
    const targets = activeGrants.filter(grant => (grant.newOperations?.length ?? 0) > 0);
    if (!targets.length) return;
    setBusyId('all');
    setError('');
    const results = await Promise.allSettled(targets.map(grant => runCommand<{ grant: PartnerGrantPublic }>({
      path: `/api/v1/workspaces/${workspaceId}/connected-apps`, method: 'POST',
      body: { permissions: { grantId: grant.id, seen: grant.newOperations, add: grant.newOperations } },
    })));
    await load();
    const failed = results.find(result => result.status === 'rejected') as PromiseRejectedResult | undefined;
    if (failed) {
      const message = failed.reason instanceof Error && failed.reason.message ? failed.reason.message : t('page.connected.allowAllFailed');
      setError(message);
      toast.error(message);
    } else {
      toast.success(t('page.connected.allowAllDone'));
    }
    setBusyId('');
  };

  const onSaved = async (updated?: PartnerGrantPublic) => {
    if (updated) setGrants(current => current.map(grant => grant.id === updated.id ? updated : grant));
    // A save response can be older than a concurrent schedule change from another tab or device; show the stored grant.
    await load();
  };

  const onRevoked = async (grantId: string) => {
    setGrants(current => current.filter(grant => grant.id !== grantId));
    setSelectedId(current => current === grantId ? '' : current);
  };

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
                <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" /> {loading ? t('page.connected.refreshing') : t('page.connected.reload')}
              </button>
            </div>

            {freshOperations.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--brass-line)] bg-[var(--brass-soft)] p-4">
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-bold text-[var(--text)]">{t('page.connected.newAbilities', { count: freshOperations.length })}</p>
                  <p className="text-xs text-[var(--muted)]">{freshOperations.map(operation => t(`op.${operation}`)).join(' · ')}</p>
                  <p className="text-xs text-[var(--muted)]">{t('page.connected.allowAllNote')}</p>
                </div>
                <button type="button" disabled={Boolean(busyId)} aria-busy={busyId === 'all' || undefined}
                  onClick={() => void allowAllFresh()}
                  className="btn-tonal min-h-11 px-4 text-sm font-bold disabled:opacity-50">
                  {busyId === 'all' ? t('page.connected.allowingAll') : t('page.connected.allowAll')}
                </button>
              </div>
            )}

            {loading && activeGrants.length === 0 && <p role="status" className="text-sm text-[var(--muted)]">{t('page.connected.loading')}</p>}
            {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
            {!loading && !error && activeGrants.length === 0 && <p className="text-sm text-[var(--muted)]">{t('page.connected.none')}</p>}

            {activeGrants.map(grant => {
              const expanded = selectedId === grant.id;
              const initial = (grant.clientName.trim().charAt(0) || '?').toUpperCase();
              return (
                <article key={grant.id} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 md:p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <span aria-hidden="true" className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--brass-line)] bg-[var(--brass-soft)] text-sm font-black text-[var(--brass-text)]">
                        {initial}
                      </span>
                      <div className="min-w-0 space-y-0.5">
                        <h3 className="truncate text-sm font-bold text-[var(--text)]">{grant.clientName}</h3>
                        <p className="text-xs text-[var(--muted)]">
                          {summaryOf(grant)} · {grant.lastAccessAt
                            ? t('page.connected.lastUsed', { when: dateText(grant.lastAccessAt) })
                            : t('page.connected.neverUsed')}
                        </p>
                      </div>
                    </div>
                    <button type="button" aria-expanded={expanded} aria-controls={`manage-${grant.id}`}
                      onClick={() => setSelectedId(current => current === grant.id ? '' : grant.id)}
                      className="btn-tonal min-h-11 px-4 text-sm font-semibold">
                      {expanded ? t('page.connected.closeManage') : t('page.connected.manage')}
                    </button>
                  </div>
                  {expanded && (
                    <div id={`manage-${grant.id}`} className="mt-3">
                      <ConnectedAppManage grant={grant} workspaceId={workspaceId ?? ''} home={home} busy={Boolean(busyId)}
                        onSaved={onSaved} onRevoked={onRevoked} />
                    </div>
                  )}
                </article>
              );
            })}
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
