import { useEffect, useMemo, useState, type DragEvent } from 'react';
import { toast } from 'sonner';
import { runCommand } from '../../../lib/runCommand';
import { runNamedCommand } from '../../../lib/commandByName';
import { ModalShell } from '../../../components/ui/ModalShell';
import { useDialog } from '../../../hooks/useDialog';
import { personLabel, type CrmPerson } from './crmUi';
import { formatDate } from '../../../lib/utils';
import { addDaysYMD, workspaceToday } from '../../../lib/calendarDate';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useUIStore } from '../../../stores/useUIStore';
import { crmWords } from '../../../locales/areas/crm';
import { useArea } from '../../../locales/useArea';
import { LoadingState } from '../../../components/ui/LoadingState';
import { RowTable } from '../../../components/ui/RowTable';
import { companyScopeFor, visibleDeals } from '../domain/companyScope';
import { isClosedStage, type CrmStage, type Deal, type Lead } from '../model';
import { companyOf, expectedText, paidInList, type paidReading, stageTitle, stagesWithClosed } from './crmUi';
import DealPage from './DealPage';
import CrmLeadForm from './CrmLeadForm';
import CrmDealForm from './CrmDealForm';
import CrmToday from './CrmToday';
import CrmForecastView from './CrmForecastView';

type Tab = 'board' | 'list' | 'today' | 'forecast';

/** The first day of the last 90 days, for the closed columns. */
function recentCutoffDay(): string {
  return addDaysYMD(workspaceToday(), -90);
}
type Panel = { kind: 'deal'; id: string } | { kind: 'lead'; id: string } | { kind: 'newLead' } | { kind: 'newDeal'; leadId?: string; lead?: Lead } | null;

/**
 * CRM page (docs/design/CRM.md §5): Board, List, Today and Forecast; the deal page and lead form
 * open from it. A lead is not a customer. A deal is not money. Expected figures always say Expected.
 */
export default function CrmView() {
  const t = useArea(crmWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace()) as unknown as Record<string, unknown> | undefined;
  const workspaceId = String(workspace?.id || '');
  const role = useCurrentRole();
  const canWrite = role !== 'viewer';
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const deals = useLedgerStore(s => s.deals);
  const leads = useLedgerStore(s => s.leads);
  const customers = useLedgerStore(s => s.customers);
  const invoices = useLedgerStore(s => s.invoices);
  const estimates = useLedgerStore(s => s.estimates);
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const dealsCut = useLedgerStore(s => s.truncatedCollections.deals === true);
  const cut = useLedgerStore(s => s.truncatedCollections.invoices === true || s.truncatedCollections.estimates === true);
  const { loading } = useLedgerCollections('leads', 'deals', 'customers', 'estimates', 'invoices');
  const focus = useUIStore(s => s.focusRecord);
  const openRecord = useUIStore(s => s.openRecord);
  const clearFocusRecord = useUIStore(s => s.clearFocusRecord);
  const [tab, setTab] = useState<Tab>('board');
  const [panel, setPanel] = useState<Panel>(null);
  const [live, setLive] = useState('');
  const [showStages, setShowStages] = useState(false);
  const [people, setPeople] = useState<CrmPerson[]>([]);
  const [allClosed, setAllClosed] = useState(false);
  const [lostFor, setLostFor] = useState<Deal | null>(null);
  const [lostReason, setLostReason] = useState('');
  const [lostProblem, setLostProblem] = useState('');
  const { dialogProps: lostDialogProps, titleId: lostTitleId } = useDialog(() => { setLostFor(null); setLostReason(''); setLostProblem(''); }, !!lostFor);

  useEffect(() => {
    if (!workspaceId || guest) return undefined;
    let active = true;
    void runCommand<{ people?: CrmPerson[] }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/crm/leads`, method: 'GET' })
      .then(data => { if (active) setPeople(data.people || []); })
      .catch(() => undefined);
    return () => { active = false; };
  }, [workspaceId, guest, t]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (focus?.type === 'deal') setPanel({ kind: 'deal', id: focus.id });
      else if (focus?.type === 'lead') setPanel({ kind: 'lead', id: focus.id });
    }, 0);
    return () => clearTimeout(timer);
  }, [focus]);

  const scoped = useMemo(() => visibleDeals(deals, companyScopeFor(workspace, 'person')), [deals, workspace]);
  const stages = useMemo(() => stagesWithClosed(workspace), [workspace]);
  const openDeal = (id: string) => openRecord({ type: 'deal', id });
  const openLead = (id: string) => openRecord({ type: 'lead', id });
  const back = () => { clearFocusRecord(); setPanel(null); };
  const applyStage = async (deal: Deal, stage: string, lostReasonText?: string) => {
    if (!canWrite) return;
    try {
      await runNamedCommand('crm.dealstage', { dealId: deal.id, stage, opened: deal, ...(lostReasonText ? { lostReason: lostReasonText } : {}) }, { workspaceId });
      setLive(t('movedTo', { title: deal.title, stage: stageTitle({ id: stage }, t as never) }));
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
  };
  const moveDeal = async (deal: Deal, stage: string) => {
    if (!canWrite) return;
    if (stage === 'lost') {
      setLostFor(deal); setLostReason(''); setLostProblem('');
      return;
    }
    await applyStage(deal, stage);
  };
  const confirmLost = async () => {
    if (!lostFor) return;
    const reason = lostReason.trim();
    if (!reason) { setLostProblem(t('lostReasonRequired')); return; }
    const target = lostFor;
    setLostFor(null); setLostReason(''); setLostProblem('');
    await applyStage(target, 'lost', reason);
  };
  const [cutoffDay] = useState(recentCutoffDay);
  const closedDay = (deal: Deal) => String(deal.closedAt || deal.updatedAt || deal.createdAt || '').slice(0, 10);
  const dropOnStage = (event: DragEvent<HTMLElement>, stageId: string) => {
    event.preventDefault();
    const id = event.dataTransfer.getData('text/plain');
    const dragged = scoped.find(entry => entry.id === id);
    if (dragged && dragged.stage !== stageId) void moveDeal(dragged, stageId);
  };

  if (panel?.kind === 'deal') return <DealPage key={panel.id} dealId={panel.id} onBack={back} canWrite={canWrite} />;
  if (panel?.kind === 'newLead') return <CrmLeadForm onDone={back} onMakeDeal={lead => setPanel({ kind: 'newDeal', lead })} canWrite={canWrite} />;
  if (panel?.kind === 'lead') return <CrmLeadForm leadId={panel.id} onDone={back} onMakeDeal={lead => setPanel({ kind: 'newDeal', lead })} canWrite={canWrite} />;
  if (panel?.kind === 'newDeal') return <CrmDealForm leadId={panel.lead?.id ?? panel.leadId} lead={panel.lead} onDone={back} canWrite={canWrite} />;

  const leadById = new Map(leads.map(lead => [lead.id, lead]));
  const shownPeople = guest ? [{ uid: 'owner-sample', name: t('owner') }] : people;

  const dealTotals = (stageId: string) => {
    const sums = new Map<string, number>();
    for (const deal of scoped) if (deal.stage === stageId) sums.set(deal.currency, (sums.get(deal.currency) || 0) + deal.expectedAmountCents);
    return [...sums.entries()];
  };

  return (
    <div role="region" aria-label={t('title')} tabIndex={0} className="h-full overflow-auto p-4 md:p-6">
      <div className="max-w-6xl mx-auto space-y-5">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-bold text-[var(--text)]">{t('title')}</h1>
            <p className="text-sm text-[var(--muted)] max-w-2xl">{t('subtitle')}</p>
            {guest && <p role="note" className="text-xs text-[var(--muted)] max-w-2xl">{t('sampleCrmNote')}</p>}
          </div>
          {canWrite && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-primary" onClick={() => setPanel({ kind: 'newDeal' })}>{t('newDeal')}</button>
              <button type="button" className="btn-tonal" onClick={() => setPanel({ kind: 'newLead' })}>{t('newLead')}</button>
            </div>
          )}
        </header>
        <div className="flex flex-wrap gap-2" role="group" aria-label={t('title')}>
          {(['board', 'list', 'today', 'forecast'] as Tab[]).map(item => (
            <button key={item} type="button" aria-pressed={tab === item} onClick={() => setTab(item)}
              className={`option-state min-h-11 px-3 py-1.5 rounded-lg border text-sm ${tab === item ? '' : 'border-[var(--line)] text-[var(--muted)]'}`}>
              {t(item === 'board' ? 'tabBoard' : item === 'list' ? 'tabList' : item === 'today' ? 'tabToday' : 'tabForecast')}
            </button>
          ))}
          {tab === 'board' && <button type="button" onClick={() => setShowStages(v => !v)} aria-expanded={showStages} className="btn-quiet">{t('stageSettings')}</button>}
        </div>
        {tab === 'board' && showStages && <StageSettings workspaceId={workspaceId} stages={stages.filter(stage => !isClosedStage(stage.id))} canWrite={canWrite} onClose={() => setShowStages(false)} />}
        {loading && <LoadingState label={t('loading')} />}
        {tab === 'board' && !loading && (
          <div className="space-y-2">
            <p role="status" aria-live="polite" className="sr-only">{live}</p>
            {dealsCut && <p role="note" className="text-sm text-[var(--muted)]">{t('boardPartial', { count: deals.length })}</p>}
            {scoped.length === 0 && <p role="status" className="text-sm text-[var(--muted)]">{t('emptyDeals')}</p>}
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {stages.map(stage => {
                const closedColumn = isClosedStage(stage.id);
                const columnDeals = scoped.filter(deal => deal.stage === stage.id && (!closedColumn || allClosed || closedDay(deal) >= cutoffDay));
                const olderHidden = closedColumn && !allClosed && scoped.some(deal => deal.stage === stage.id && closedDay(deal) < cutoffDay);
                return (
                  <section key={stage.id} aria-label={stageTitle(stage, t as never)} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-3 space-y-2"
                    onDragOver={event => { if (canWrite) event.preventDefault(); }}
                    onDrop={event => { if (canWrite) dropOnStage(event, stage.id); }}>
                    <div className="flex items-baseline justify-between gap-2">
                      <h2 className="font-semibold text-[var(--text)]">{stageTitle(stage, t as never)}</h2>
                      <span className="text-xs text-[var(--muted)]">{columnDeals.length}</span>
                    </div>
                    <ul className="space-y-1 text-xs text-[var(--muted)]">
                      {dealTotals(stage.id).map(([currency, cents]) => <li key={currency}>{expectedText(t as never, cents, currency)}</li>)}
                    </ul>
                    <ul className="space-y-2">
                      {columnDeals.map(deal => (
                        <li key={deal.id} draggable={canWrite}
                          onDragStart={event => { event.dataTransfer.setData('text/plain', deal.id); event.dataTransfer.effectAllowed = 'move'; }}
                          className="rounded-lg border border-[var(--line)] bg-[var(--panel)] p-2 space-y-1">
                          <button type="button" onClick={() => openDeal(deal.id)} className="text-start font-semibold text-[var(--text)] link-affordance"><bdi>{deal.title}</bdi></button>
                          <p className="text-xs text-[var(--muted)]"><bdi>{companyOf(deal, workspace, nodes) || (deal.leadId ? leadById.get(deal.leadId)?.name || '' : '')}</bdi></p>
                          <p className="text-xs text-[var(--text)]">{expectedText(t as never, deal.expectedAmountCents, deal.currency)}</p>
                          <p className="text-xs text-[var(--muted)]">{formatDate(deal.expectedCloseDate)}</p>
                          {canWrite && (
                            <select aria-label={`${t('moveTo')} ${deal.title}`} value={deal.stage} onChange={event => void moveDeal(deal, event.target.value)} className="input-field w-full text-xs">
                              {stages.map(option => <option key={option.id} value={option.id}>{stageTitle(option, t as never)}</option>)}
                            </select>
                          )}
                        </li>
                      ))}
                    </ul>
                    {closedColumn && (olderHidden || allClosed) && (
                      <button type="button" className="link-affordance text-xs" onClick={() => setAllClosed(value => !value)}>
                        {allClosed ? t('showRecentClosed') : t('showOlderClosed')}
                      </button>
                    )}
                  </section>
                );
              })}
            </div>
          </div>
        )}
        {tab === 'list' && !loading && <CrmList scoped={scoped} leads={leads} customers={customers} workspace={workspace} stages={stages} invoices={invoices} estimates={estimates} cut={cut} nodes={nodes} people={shownPeople} onOpenDeal={openDeal} onOpenLead={openLead} />}
        {tab === 'today' && <CrmToday workspaceId={workspaceId} deals={scoped} leads={leads} canWrite={canWrite} onOpenDeal={openDeal} onOpenLead={openLead} />}
        {tab === 'forecast' && <CrmForecastView deals={scoped} stages={stages} workspace={workspace} />}
      </div>
      {lostFor && (
        <ModalShell dialogProps={lostDialogProps} onClose={() => { setLostFor(null); setLostReason(''); setLostProblem(''); }}
          panelClassName="w-full max-w-md rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4 text-sm">
          <h2 id={lostTitleId} className="text-base font-semibold text-[var(--text)]">{t('lostReason')}</h2>
          <p className="text-xs text-[var(--muted)]"><bdi>{lostFor.title}</bdi></p>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('lostReason')}
            <textarea className="input-field text-sm" rows={3} maxLength={500} value={lostReason} onChange={event => setLostReason(event.target.value)} />
          </label>
          {lostProblem && <p role="alert" className="text-sm text-[var(--neg)]">{lostProblem}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" className="btn-quiet" onClick={() => { setLostFor(null); setLostReason(''); setLostProblem(''); }}>{t('cancel')}</button>
            <button type="button" className="btn-tonal" onClick={() => void confirmLost()}>{t('save')}</button>
          </div>
        </ModalShell>
      )}
    </div>
  );
}

function CrmList(props: {
  scoped: Deal[]; leads: Lead[]; customers: Array<{ id: string; name: string }>; workspace: Record<string, unknown> | undefined; stages: CrmStage[];
  invoices: Parameters<typeof paidReading>[1]; estimates: Parameters<typeof paidReading>[2]; nodes: Array<{ id: string; dimensionId: string; description?: string }>;
  /** the browser holds only a part of the invoices or estimates */
  cut: boolean;
  people: CrmPerson[];
  onOpenDeal: (id: string) => void; onOpenLead: (id: string) => void;
}) {
  const t = useArea(crmWords);
  const { scoped, leads, customers, workspace, stages, invoices, estimates, cut, nodes, people, onOpenDeal, onOpenLead } = props;
  const [kind, setKind] = useState<'deals' | 'leads'>('deals');
  const [query, setQuery] = useState('');
  const [stageFilter, setStageFilter] = useState('');
  const leadById = new Map(leads.map(lead => [lead.id, lead]));
  const q = query.trim().toLowerCase();
  const shownDeals = scoped.filter(deal => {
    if (stageFilter && deal.stage !== stageFilter) return false;
    if (!q) return true;
    const lead = deal.leadId ? leadById.get(deal.leadId) : undefined;
    return [deal.title, lead?.name, lead?.companyName, companyOf(deal, workspace, nodes)].some(value => String(value || '').toLowerCase().includes(q));
  });
  const shownLeads = leads.filter(lead => !q || [lead.name, lead.companyName, lead.email, lead.phone, lead.source].some(value => String(value || '').toLowerCase().includes(q)));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex gap-2" role="group" aria-label={t('tabList')}>
          {(['deals', 'leads'] as const).map(item => (
            <button key={item} type="button" aria-pressed={kind === item} onClick={() => setKind(item)} className={`option-state min-h-11 px-3 rounded-lg border text-sm ${kind === item ? '' : 'border-[var(--line)] text-[var(--muted)]'}`}>{t(item === 'deals' ? 'dealList' : 'leadList')}</button>
          ))}
        </div>
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('search')}<input value={query} onChange={event => setQuery(event.target.value)} className="input-field text-sm" /></label>
        {kind === 'deals' && (
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('stage')}
            <select value={stageFilter} onChange={event => setStageFilter(event.target.value)} className="input-field text-sm">
              <option value="">{t('allStages')}</option>
              {stages.map(stage => <option key={stage.id} value={stage.id}>{stageTitle(stage, t as never)}</option>)}
            </select>
          </label>
        )}
      </div>
      {kind === 'deals' ? (
        shownDeals.length === 0 ? <p role="status" className="text-sm text-[var(--muted)]">{t('emptyDeals')}</p> : (
          <div className="overflow-x-auto rounded-xl border border-[var(--line)]">
          <RowTable
            rows={shownDeals.map(deal => {
              const lead = deal.leadId ? leadById.get(deal.leadId) : undefined;
              return {
                deal,
                party: customers.find(customer => customer.id === deal.customerId)?.name || lead?.name || '',
                stage: stageTitle(stages.find(stage => stage.id === deal.stage) || { id: deal.stage }, t as never),
                paid: paidInList(deal, invoices, estimates, cut),
              };
            })}
            rowKey={row => row.deal.id}
            rowHeaderColumn={false}
            caption={t('dealList')}
            captionClassName="sr-only"
            tableClassName="w-full text-sm text-start"
            headRowClassName=""
            headerRowClassName="bg-[var(--surface)] text-xs text-[var(--muted)]"
            bodyClassName="divide-y divide-[var(--line)]"
            columns={[
              { header: t('titleField'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => <button type="button" onClick={() => onOpenDeal(row.deal.id)} className="link-affordance font-semibold"><bdi>{row.deal.title}</bdi></button> },
              { header: t('customer'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => <bdi>{row.party}</bdi> },
              { header: t('company'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => <bdi>{companyOf(row.deal, workspace, nodes)}</bdi> },
              { header: t('stage'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => row.stage },
              { header: t('amount'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => expectedText(t as never, row.deal.expectedAmountCents, row.deal.currency) },
              { header: t('closeDate'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => formatDate(row.deal.expectedCloseDate) },
              { header: t('owner'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => <bdi>{personLabel(people, row.deal.ownerUid)}</bdi> },
              { header: t('won'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => row.deal.stage === 'won' ? t('won') : '' },
              { header: t('paid'), headClassName: 'p-2 text-start font-semibold', className: 'p-2', cell: row => t(row.paid) },
            ]}
          />
        </div>
        )
      ) : shownLeads.length === 0 ? <p role="status" className="text-sm text-[var(--muted)]">{t('emptyLeads')}</p> : (
        <ul className="rounded-xl border border-[var(--line)] divide-y divide-[var(--line)]">
          {shownLeads.map(lead => (
            <li key={lead.id} className="p-3 text-sm flex flex-wrap gap-3">
              <button type="button" onClick={() => onOpenLead(lead.id)} className="link-affordance font-semibold"><bdi>{lead.name}</bdi></button>
              <span className="text-[var(--muted)]"><bdi>{lead.companyName || ''}</bdi></span>
              <span className="text-[var(--muted)]"><bdi>{lead.email || ''}</bdi></span>
              <span className="text-[var(--muted)]"><bdi>{lead.source || ''}</bdi></span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function StageSettings({ workspaceId, stages, canWrite, onClose }: { workspaceId: string; stages: CrmStage[]; canWrite: boolean; onClose: () => void }) {
  const t = useArea(crmWords);
  const [rows, setRows] = useState(() => stages.map(stage => ({ id: stage.id, name: stage.name || stageTitle(stage, t as never) })));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const save = async () => {
    setBusy(true); setProblem('');
    try {
      await runNamedCommand('crm.stages', { stages: rows.map(row => ({ id: row.id, ...(row.name.trim() ? { name: row.name.trim() } : {}) })) }, { workspaceId });
      toast.success(t('stagesSaved'));
    } catch (error) { setProblem(error instanceof Error ? error.message : String(error)); toast.error(error instanceof Error ? error.message : String(error)); } finally { setBusy(false); }
  };
  return (
    <section aria-label={t('stageSettings')} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3 text-sm">
      <p className="text-xs text-[var(--muted)]">{t('fixedStages')}</p>
      <ul className="space-y-2">
        {rows.map((row, index) => (
          <li key={row.id} className="flex flex-wrap items-center gap-2">
            <input aria-label={t('stageName')} value={row.name} disabled={!canWrite} maxLength={40} onChange={event => setRows(list => list.map((item, at) => at === index ? { ...item, name: event.target.value } : item))} className="input-field text-sm" />
            {canWrite && rows.length > 1 && <button type="button" onClick={() => setRows(list => list.filter((_, at) => at !== index))} className="min-h-11 px-2 text-xs link-affordance text-[var(--neg)]">{t('removeStage')}</button>}
          </li>
        ))}
      </ul>
      {canWrite && (
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => setRows(list => [...list, { id: `stage-${Date.now().toString(36)}`.slice(0, 40), name: '' }])} className="btn-tonal">{t('addStage')}</button>
          <button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => void save()} className="btn-tonal">{busy ? t('saving') : t('saveStages')}</button>
          <button type="button" onClick={onClose} className="btn-quiet">{t('cancel')}</button>
        </div>
      )}
      {problem && <p role="alert" className="text-sm text-[var(--neg)]">{problem}</p>}
    </section>
  );
}
