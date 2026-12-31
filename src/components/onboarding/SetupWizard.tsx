import { runCommand } from '../../lib/runCommand';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, Copy } from 'lucide-react';
import { copyWithFeedback } from '../../lib/clipboard';
import { connectAppWords } from '../../locales/areas/connect-app';
import { recordingAloneWords } from '../../locales/areas/recording-alone';
import { useArea } from '../../locales/useArea';
import FloRecordingSetting from '../platform/settings/FloRecordingSetting';
import { defaultAssistantAddress, recordConnectAiSeen, recordConnectAiStage } from '../../areas/connect-ai/ui/connectAi';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { saveWorkspaceSettings, saveWorkspaceAxes } from '../../lib/workspaceSettingsSave';
import { deriveDimensionAxisId, registerDimensionNodeInline } from '../../lib/dimensionNodeActions';
import { describeError } from '../../lib/errorRemedies';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import { modulesForBusiness } from '../../lib/modules';
import { monthNames, businessPresetName, setupText, setupTextWith } from '../../lib/i18n/setupTranslations';
import { directionOf, useUiLanguage } from '../../lib/i18n/useUiLanguage';
import { LABEL_CHOICES, addMissingLabels, presetForBusiness, suggestedLabels } from '../../lib/businessPresets';
import { businessKinds } from '../../lib/businessKinds';
import { proposeBusinessKinds } from '../../areas/setup/domain/businessKindProposal';
import { withLabelRole } from '../../lib/labelRoles';
import type { DimensionDefinition } from '../../types';
import type { PartnerGrantPublic } from '../../lib/agentPartnerContract';
import { BusinessKindsField, ChartTemplatesField, LabelChoicesField } from './SetupChoices';
import SetupWithFlo from './SetupWithFlo';
import { labelChoices, namesFromNodes, namesOf, type ChosenLabel } from './setupLabels';
import { WORLD_CURRENCIES, openBooksCurrency } from '../../lib/currencyMinorUnits';

/**
 * The kinds of business (as many as fit) suggest starter accounts and labels; the person ticks what they want, and any
 * label goes with any business. Opening figures live on Overview.
 */
const STEP_KEYS = ['setup.step.business', 'setup.step.chart', 'setup.step.connectAi', 'setup.step.done'] as const;

function supportedTimeZones(): string[] {
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') || [];
  } catch {
    return [];
  }
}

function timeZones(current: string): string[] {
  return [...new Set([current, 'UTC', ...supportedTimeZones()])];
}

/** The labels a person sees and picks: the account category is the system's own. */
const ownDimensions = (dimensions: DimensionDefinition[] | undefined) => (dimensions || []).filter(d => d.id !== 'category');

interface Props {
  /** The wizard started writing: keep it on screen until it is finished. */
  onStarted: () => void;
  /** Finished or skipped. */
  onDone: () => void;
  /** Opened from a `?setupReview=` link on books that already exist: show only the waiting plan. */
  reviewOnly?: boolean;
  /** The link names books this person does not have: say so instead of an empty review screen. */
  reviewUnavailable?: boolean;
}

export default function SetupWizard({ onStarted, onDone, reviewOnly = false, reviewUnavailable = false }: Props) {
  // AI12-N10-01 (#838): the wizard speaks the language chosen in Accessibility & language.
  const language = useUiLanguage();
  const t = (key: Parameters<typeof setupText>[0]) => setupText(key, language);
  const connectT = useArea(connectAppWords);
  const recordingT = useArea(recordingAloneWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const userId = useAuthStore(s => s.user?.uid ?? null);
  const role = useCurrentRole();
  const accounts = useLedgerStore(s => s.accounts);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const deviceZone = useMemo(() => {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
  }, []);
  const [name, setName] = useState(workspace?.name || '');
  const [currency, setCurrency] = useState(workspace?.currency || openBooksCurrency());
  const [timezone, setTimezone] = useState(workspace?.timezone || deviceZone);
  const [fiscalStart, setFiscalStart] = useState(workspace?.fiscalYearStartMonth || 1);
  const [kinds, setKinds] = useState<string[]>(() => businessKinds(workspace).filter(id => presetForBusiness(id)));
  const [about, setAbout] = useState('');
  const proposedKinds = useMemo(() => proposeBusinessKinds(about), [about]);
  const [templates, setTemplates] = useState<string[]>(() => accounts.length ? [] : kinds);
  // what the person ticked, typed or added themselves; everything else follows the kinds of business
  const [ticked, setTicked] = useState<Record<string, boolean>>({});
  const [ownBalance, setOwnBalance] = useState<Record<string, boolean>>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [ownLabels, setOwnLabels] = useState<DimensionDefinition[]>([]);
  const [showAiSteps, setShowAiSteps] = useState(false);
  const [assistantAddress, setAssistantAddress] = useState(defaultAssistantAddress);
  const [aiConnection, setAiConnection] = useState<'idle' | 'checking' | 'none' | 'failed'>('idle');

  useEffect(() => {
    if (step === 2 && workspace?.id) void recordConnectAiSeen(workspace.id, userId);
  }, [step, workspace?.id, userId]);

  // as they were when this step opened: a retry after a half-saved step still holds the names that were typed
  const [existing, setExisting] = useState(() => ownDimensions(workspace?.dimensions));
  const suggested = suggestedLabels(kinds);
  const offered = [...labelChoices(suggested, language), ...ownLabels].filter(d => !existing.some(e => e.id === d.id));
  const chosen: ChosenLabel[] = offered.filter(d => ticked[d.id] ?? suggested.some(s => s.id === d.id)).map(d => {
    const role = suggested.find(s => s.id === d.id)?.role || d.role || 'informational';
    const wanted = d.id in ownBalance ? (ownBalance[d.id] ? 'self-balancing' : 'informational') : role;
    return { label: withLabelRole([d], d.id, wanted)[0], names: names[d.id] ?? namesFromNodes(dimensionNodes, d.id) };
  });
  if (!workspace) return null;
  if (reviewUnavailable) {
    return (
      <main lang={language} dir={directionOf(language)} className="flex-1 p-4 sm:p-8 text-[var(--text)]">
        <div className="max-w-2xl mx-auto space-y-4">
          <div>
            <button type="button" className="btn-tonal min-h-11" onClick={onDone}>{t('setup.back')}</button>
          </div>
          <p role="alert" className="text-sm">{t('setup.review.workspaceUnavailable')}</p>
        </div>
      </main>
    );
  }
  if (role !== 'owner' && role !== 'accountant') {
    return (
      <main lang={language} dir={directionOf(language)} className="flex-1 flex items-center justify-center p-6 text-[var(--text)]">
        <p className="max-w-md text-center text-[var(--muted)]">{t(reviewOnly ? 'setup.review.noAccess' : 'setup.notSetUp')}</p>
      </main>
    );
  }
  if (reviewOnly) {
    return (
      <main lang={language} dir={directionOf(language)} className="flex-1 p-4 sm:p-8 text-[var(--text)]">
        <div className="max-w-2xl mx-auto space-y-4">
          <div>
            <button type="button" className="btn-tonal min-h-11" onClick={onDone}>{t('setup.back')}</button>
          </div>
          <SetupWithFlo workspaceId={workspace.id} currency={workspace.currency || currency} hasAccounts={accounts.length > 0} language={language}
            onStarted={() => {}} onSaved={async () => { onDone(); }} />
        </div>
      </main>
    );
  }

  const call = async (path: string, body?: unknown) =>
    runCommand<Record<string, unknown>>({ path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/${path}`, method: 'POST', body });

  const run = async (action: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    onStarted();
    try {
      await action();
    } catch (err) {
      const described = describeError(err, 'update', uiLanguageNow());
      toast.error(described.title, { description: described.remedy });
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const toggleKind = (id: string) => {
    const next = kinds.includes(id) ? kinds.filter(kind => kind !== id) : [...kinds, id];
    setKinds(next);
    setTemplates(next);
  };

  const addOwnLabel = (label: string) => {
    const known = offered.find(d => d.name.toLowerCase() === label.toLowerCase());
    if (existing.some(d => d.name.toLowerCase() === label.toLowerCase())) return;
    const id = known?.id || deriveDimensionAxisId(label, [...existing, ...LABEL_CHOICES, ...ownLabels, { id: 'category', name: 'Category' }]);
    if (!known) setOwnLabels(labels => [...labels, { id, name: label }]);
    setTicked(all => ({ ...all, [id]: true }));
  };

  const saveBusiness = () => run(async () => {
    const workspaceId = workspace.id;
    const businessType = kinds[0];
    // the axes are not a setting (they have their own command); the rest of the step is
    const dimensions = addMissingLabels(workspace.dimensions, chosen.map(c => c.label));
    const fields = { businessType, businessTypes: kinds, name: name.trim() || workspace.name, currency, timezone, fiscalYearStartMonth: fiscalStart, fiscalYearStartDay: 1 };
    const axesChanged = chosen.length > 0;
    const kindsChanged = kinds.join() !== businessKinds(workspace).join();
    const changed = kindsChanged || axesChanged || fields.name !== workspace.name || currency !== workspace.currency || timezone !== workspace.timezone
      || fiscalStart !== (workspace.fiscalYearStartMonth || 1);
    if (axesChanged) await saveWorkspaceAxes(workspaceId, dimensions, workspace.dimensions);
    for (const { label, names: typed } of chosen) {
      // a name these books already have is found, never made twice
      for (const value of namesOf(typed)) {
        // a name is saved in the books that are open: other books opened meanwhile never get it
        if (useAuthStore.getState().currentWorkspaceId !== workspaceId) return;
        await registerDimensionNodeInline(label.id, value, [], undefined, { preserveArchived: true });
      }
    }
    if (changed) {
      await saveWorkspaceSettings(workspaceId, fields);
      const nextModules = kindsChanged ? modulesForBusiness(kinds) : workspace.modules;
      if (kindsChanged) {
        await runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/modules`, method: 'PUT', body: { modules: nextModules } });
      }
      const store = useAuthStore.getState();
      if (store.currentWorkspaceId && store.currentWorkspaceId !== workspaceId) return;
      store.setWorkspaces(store.workspaces.map(w => (w.id === workspaceId ? { ...w, ...fields, dimensions, ...(nextModules ? { modules: nextModules } : {}) } : w)));
    }
    setExisting(ownDimensions(dimensions));
    setStep(1);
  });

  const applyChart = () => run(async () => {
    if (templates.length > 0) {
      const businessType = kinds[0] || templates[0];
      await call('apply-template', templates.length === 1 ? { templateId: templates[0] } : { templateIds: templates });
      if (templates[0] !== businessType) await saveWorkspaceSettings(workspace.id, { businessType });
      const store = useAuthStore.getState();
      store.setWorkspaces(store.workspaces.map(w => w.id === workspace.id ? { ...w, businessType } : w));
    }
    await call('setup-complete');
    setStep(2);
  });

  const startFromZero = () => run(async () => {
    await call('setup-complete');
    setStep(3);
  });

  const continueFromAi = () => run(async () => {
    // move on at once, then come back here with the reason when the server finds no active connection
    setStep(3);
    setAiConnection('checking');
    try {
      const body = await runCommand<{ grants?: PartnerGrantPublic[] }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/connected-apps` });
      const connected = (Array.isArray(body.grants) ? body.grants : []).some(grant => grant.status === 'active');
      if (!connected) {
        setAiConnection('none');
        setStep(2);
        return;
      }
      setAiConnection('idle');
    } catch {
      setAiConnection('failed');
      setStep(2);
    }
  });

  const openAiSteps = () => {
    setShowAiSteps(true);
    setAiConnection('idle');
    if (role !== 'owner') return;
    void runCommand<{ assistantAddress?: string }>({ path: `/api/v1/workspaces/${workspace.id}/connected-apps` })
      .then(body => { if (body.assistantAddress) setAssistantAddress(body.assistantAddress); })
      .catch(() => undefined);
  };

  const copyAiAddress = () => {
    void copyWithFeedback(assistantAddress, connectT('address.copied'));
    recordConnectAiStage(workspace.id, 'started');
  };

  const finish = (tab?: string) => {
    const store = useAuthStore.getState();
    store.setWorkspaces(store.workspaces.map(w => (w.id === workspace.id ? { ...w, setupCompletedAt: new Date().toISOString() } : w)));
    if (tab) useUIStore.getState().setActiveTab(tab);
    onDone();
  };

  const field = 'w-full px-3 py-2 bg-[var(--ink)] border border-[var(--line)] rounded-lg text-sm';
  return (
    <main lang={language} dir={directionOf(language)} className="flex-1 p-4 sm:p-8 text-[var(--text)]">
      <div className="max-w-2xl mx-auto space-y-6">
        <header className="space-y-2">
          <h1 className="text-2xl font-bold">{t('setup.title')}</h1>
          <ol className="flex flex-wrap gap-2 text-xs" aria-label={t('setup.stepsLabel')}>
            {STEP_KEYS.map((key, i) => (
              <li key={key} aria-current={i === step ? 'step' : undefined}
                className={`px-2.5 py-1 rounded-md border ${i === step ? 'border-[var(--brass)] text-[var(--text)] font-semibold' : 'border-[var(--line)] text-[var(--muted)]'}`}>
                {i + 1}. {t(key)}
              </li>
            ))}
          </ol>
        </header>

        {step === 0 && (
          <section className="space-y-4" aria-labelledby="setup-business">
            <SetupWithFlo workspaceId={workspace.id} currency={currency} hasAccounts={accounts.length > 0} language={language} onStarted={onStarted}
              onSaved={async () => { await call('setup-complete'); setStep(2); }} />
            <h2 id="setup-business" className="text-lg font-semibold">{t('setup.business.heading')}</h2>
            <div className="space-y-1">
              <label htmlFor="setup-about" className="micro-label">{t('setup.business.about')}</label>
              <textarea id="setup-about" rows={2} maxLength={500} dir="auto" className={`input-field ${field}`} placeholder={t('setup.business.about.hint')}
                value={about} onChange={e => setAbout(e.target.value)} />
            </div>
            <BusinessKindsField kinds={kinds} onToggle={toggleKind} language={language} />
            {proposedKinds.length > 0 && proposedKinds.join() !== kinds.join() && (
              <div className="rounded-lg border border-[var(--line)] bg-[var(--ink)] p-3 text-sm flex flex-wrap items-center gap-3">
                <p className="flex-1 min-w-[12rem]">
                  {setupTextWith('setup.business.proposal', language, { kinds: proposedKinds.map(id => businessPresetName(id, presetForBusiness(id)?.name || id, language)).join(', ') })}
                </p>
                <button type="button" className="btn-tonal min-h-11" onClick={() => { setKinds(proposedKinds); setTemplates(proposedKinds); }}>{t('setup.business.useProposal')}</button>
              </div>
            )}
            {/* EU-A4: people moving from another package start with their own books, not a blank set */}
            <div className="rounded-lg border border-[var(--line)] bg-[var(--ink)] p-3 text-sm flex flex-wrap items-center gap-3" data-testid="setup-coming-from">
              <span className="flex-1 min-w-[12rem]">{t('setup.comingFrom')}</span>
              <button type="button" onClick={() => { useUIStore.getState().goToPage({ tab: 'settings', sub: 'import' }); onDone(); }} disabled={busy} aria-busy={false}
                className="min-h-11 px-3 rounded-lg border border-[var(--line)] font-semibold">{t('setup.comingFrom.button')}</button>
            </div>
            <LabelChoicesField chosen={chosen} existing={existing} offered={offered} language={language} onAdd={addOwnLabel}
              onToggle={id => setTicked(all => ({ ...all, [id]: !chosen.some(c => c.label.id === id) }))}
              onNames={(id, text) => setNames(all => ({ ...all, [id]: text }))}
              onOwnBalance={(id, own) => setOwnBalance(all => ({ ...all, [id]: own }))} />
            <div className="space-y-1">
              <label htmlFor="setup-name" className="micro-label">{t('setup.field.name')}</label>
              <input id="setup-name" className={['input-field', field].filter(Boolean).join(' ')} value={name} onChange={e => setName(e.target.value)} />
            </div>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor="setup-currency" className="micro-label">{t('setup.field.currency')}</label>
                <select id="setup-currency" className={['input-field', field].filter(Boolean).join(' ')} value={currency} onChange={e => setCurrency(e.target.value)}>
                  {[...new Set<string>([currency, ...WORLD_CURRENCIES])].map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="setup-fiscal" className="micro-label">{t('setup.field.fiscal')}</label>
                <select id="setup-fiscal" className={['input-field', field].filter(Boolean).join(' ')} value={fiscalStart} onChange={e => setFiscalStart(Number(e.target.value))}>
                  {monthNames(language).map((m, i) => <option key={m} value={i + 1} dir="auto">{m}</option>)}
                </select>
              </div>
              <div className="space-y-1">
                <label htmlFor="setup-tz" className="micro-label">{t('setup.field.timezone')}</label>
                <select id="setup-tz" className={['input-field', field].filter(Boolean).join(' ')} value={timezone} onChange={e => setTimezone(e.target.value)}>
                  {timeZones(timezone).map(z => <option key={z} value={z} dir="ltr">{z}</option>)}
                </select>
              </div>
            </div>
            <p className="text-xs text-[var(--muted)]">{t('setup.currencyLocked')}</p>
            <div className="flex justify-between">
              <button type="button" className="btn-tonal min-h-11" onClick={startFromZero} disabled={busy} aria-busy={busy || undefined}>{busy ? t('setup.saving') : t('setup.skip')}</button>
              <button type="button" className="btn-primary min-h-11 bg-[var(--text)] text-[var(--surface)]" onClick={saveBusiness} disabled={busy || kinds.length === 0} aria-busy={busy || undefined}>{busy ? t('setup.saving') : t('setup.next')}</button>
            </div>
          </section>
        )}

        {step === 1 && (
          <section className="space-y-4" aria-labelledby="setup-chart">
            <h2 id="setup-chart" className="text-lg font-semibold">{t('setup.chart.heading')}</h2>
            {accounts.length > 0 && (
              <p className="text-sm text-[var(--muted)]">{setupTextWith('setup.chart.existing', language, { count: accounts.length })}</p>
            )}
            <ChartTemplatesField templates={templates} hasAccounts={accounts.length > 0} onChange={setTemplates} language={language} />
            <div className="flex justify-between">
              <button type="button" className="btn-tonal min-h-11" onClick={() => setStep(0)} disabled={busy} aria-busy={false}>{t('setup.back')}</button>
              <button type="button" className="btn-primary min-h-11 bg-[var(--text)] text-[var(--surface)]" onClick={applyChart} disabled={busy || (templates.length === 0 && accounts.length === 0)} aria-busy={busy || undefined}>
                {busy ? t('setup.applying') : t('setup.next')}
              </button>
            </div>
          </section>
        )}

        {step === 2 && (
          <section className="space-y-4" aria-labelledby="setup-ai">
            <h2 id="setup-ai" className="text-lg font-semibold">{t('setup.connectAi.heading')}</h2>
            <p className="text-base font-medium">{t('setup.connectAi.question')}</p>
            {role !== 'owner' ? (
              <>
                <p className="text-sm text-[var(--muted)]">{t('setup.connectAi.ownerOnly')}</p>
                <div className="flex justify-end">
                  <button type="button" className="btn-tonal min-h-11" onClick={() => setStep(3)}>{t('setup.connectAi.continue')}</button>
                </div>
              </>
            ) : !showAiSteps ? (
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-primary min-h-11 bg-[var(--text)] text-[var(--surface)]" onClick={openAiSteps}>{t('setup.connectAi.yes')}</button>
                <button type="button" className="btn-tonal min-h-11" onClick={() => setStep(3)}>{t('setup.connectAi.notNow')}</button>
              </div>
            ) : (
              <>
                <ol className="list-decimal space-y-1 ps-5 text-sm text-[var(--text)]">
                  <li>{t('setup.connectAi.step1')}</li>
                  <li>{t('setup.connectAi.step2')}</li>
                  <li>{t('setup.connectAi.step3')}</li>
                </ol>
                <div className="flex flex-wrap items-center gap-2">
                  <code dir="ltr" className="min-w-0 flex-1 basis-64 break-all rounded-lg border border-[var(--line)] bg-[var(--ink)] px-2.5 py-2 font-mono text-xs">{assistantAddress}</code>
                  <button type="button" className="btn-tonal min-h-11 px-3 text-sm flex items-center gap-2" onClick={copyAiAddress}>
                    <Copy size={15} aria-hidden="true" /> {connectT('address.copy')}
                  </button>
                </div>
                <p className="text-xs text-[var(--muted)]">{t('setup.connectAi.onTheDay')}</p>
                {aiConnection !== 'idle' && (
                  <p role="status" className="text-sm">{t(aiConnection === 'checking' ? 'setup.connectAi.checking' : aiConnection === 'none' ? 'setup.connectAi.notConnected' : 'setup.connectAi.checkFailed')}</p>
                )}
                <div className="flex justify-between">
                  <button type="button" className="btn-tonal min-h-11" onClick={() => { setAiConnection('idle'); setShowAiSteps(false); }} disabled={busy} aria-busy={false}>{t('setup.back')}</button>
                  <button type="button" className="btn-tonal min-h-11" onClick={continueFromAi} disabled={busy} aria-busy={busy || undefined}>{busy ? t('setup.connectAi.checking') : t('setup.connectAi.continue')}</button>
                </div>
              </>
            )}
            {role === 'owner' && (
              <div className="space-y-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-4" data-testid="setup-record-alone">
                <p className="text-sm text-[var(--muted)]">{recordingT('setup.question')}</p>
                <FloRecordingSetting />
              </div>
            )}
          </section>
        )}

        {step === 3 && (
          <section className="space-y-4" aria-labelledby="setup-done">
            <h2 id="setup-done" className="text-lg font-semibold flex items-center gap-2"><CheckCircle2 className="text-[var(--pos)]" aria-hidden="true" /> {t('setup.done.heading')}</h2>
            <p className="text-sm text-[var(--muted)]">
              {t('setup.done.body')}
            </p>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary min-h-11 bg-[var(--text)] text-[var(--surface)]" onClick={() => finish('sales')}>{t('setup.done.invoice')}</button>
              <button type="button" className="btn-tonal min-h-11" onClick={() => finish('banking')}>{t('setup.done.bank')}</button>
              <button type="button" className="btn-tonal min-h-11" onClick={() => finish()}>{t('setup.done.overview')}</button>
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
