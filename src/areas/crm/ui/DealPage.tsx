import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { runCommand } from '../../../lib/runCommand';
import { runNamedCommand } from '../../../lib/commandByName';
import { formatMoney } from '../../../lib/moneyFormat';
import { formatDate, getLocalDateISO } from '../../../lib/utils';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useDialog } from '../../../hooks/useDialog';
import { crmWords } from '../../../locales/areas/crm';
import { useArea } from '../../../locales/useArea';
import InlineEdit, { type InlineEditStatus } from '../../../components/ui/InlineEdit';
import { ModalShell } from '../../../components/ui/ModalShell';
import RecordNotesPanel from '../../../components/common/RecordNotesPanel';
import { isRealDay, type Deal, type Lead } from '../model';
import { docStatusLabel, expectedText, memberIds, personLabel, stageTitle, stagesWithClosed, type CrmPerson } from './crmUi';
import { dealFormOf } from './dealFormState';

interface Row { [key: string]: unknown }
interface Detail {
  deal: Deal; lead?: Lead | null; estimates: Row[]; invoices: Row[];
  paid?: boolean; byCurrency?: Record<string, { invoicedCents: number; paidCents: number }>;
  tasks?: Array<{ id: string; title: string; due?: string; status?: string; assignee?: string }>;
  history?: Row[];
  people?: CrmPerson[];
}
interface MadeDocument { kind: 'estimate' | 'invoice'; id: string; number: string; customerName: string; customerCreated: boolean; existed: boolean }

/** The deal page: details edited in place, labels, stage, conversion, notes, tasks, linked documents and history. */
export default function DealPage({ dealId, onBack, canWrite }: { dealId: string; onBack: () => void; canWrite: boolean }) {
  const t = useArea(crmWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace()) as unknown as Record<string, unknown> | undefined;
  const workspaceId = String(workspace?.id || '');
  const guest = useAuthStore(s => s.isGuest && !s.user);
  useLedgerCollections('customers', 'deals', 'leads');
  const storeDeal = useLedgerStore(s => s.deals.find(deal => deal.id === dealId));
  const customers = useLedgerStore(s => s.customers);
  const leads = useLedgerStore(s => s.leads);
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const openRecord = useUIStore(s => s.openRecord);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState('');
  const [made, setMade] = useState<MadeDocument | null>(null);
  const [lostOpen, setLostOpen] = useState(false);
  const [lostReason, setLostReason] = useState('');
  const [lostProblem, setLostProblem] = useState('');
  const [savingLost, setSavingLost] = useState(false);
  const lostSaving = useRef(false);
  const openedDeal = useRef<Partial<Record<string, Deal>>>({});
  const editStates = useRef<Partial<Record<string, InlineEditStatus>>>({});
  const pendingSaves = useRef(new Set<Promise<void>>());
  const lostReasonBox = useRef<HTMLTextAreaElement>(null);
  const { dialogProps: lostDialogProps, titleId: lostTitleId } = useDialog(() => { setLostOpen(false); setLostReason(''); setLostProblem(''); }, lostOpen);
  useLayoutEffect(() => { if (lostOpen) lostReasonBox.current?.focus(); }, [lostOpen]);
  const deal = detail?.deal || storeDeal;
  const stages = useMemo(() => stagesWithClosed(workspace), [workspace]);
  const owners = useMemo(() => memberIds(workspace), [workspace]);
  const people = detail?.people || [];
  const dimensions = useMemo(() => (Array.isArray(workspace?.dimensions) ? (workspace.dimensions as Array<Record<string, unknown>>) : []).filter(dim => typeof dim.id === 'string' && nodes.some(node => node.dimensionId === dim.id && node.status !== 'archived')), [workspace, nodes]);

  const fetchDetail = useCallback(async (): Promise<Detail> => {
    if (guest) {
      const state = useLedgerStore.getState();
      const current = state.deals.find(entry => entry.id === dealId);
      if (!current) throw new Error(t('loading'));
      return {
        deal: current, lead: state.leads.find(entry => entry.id === current.leadId) || null,
        estimates: [], invoices: [], tasks: [], history: [],
        people: [{ uid: current.ownerUid, name: t('owner') }],
      };
    }
    return runCommand<Detail>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/crm/deals/${encodeURIComponent(dealId)}`, method: 'GET' });
  }, [workspaceId, dealId, guest, t]);
  const load = useCallback(async () => {
    try {
      const data = await fetchDetail();
      setDetail(data); setFailed('');
    } catch (error) { setFailed(error instanceof Error ? error.message : String(error)); }
  }, [fetchDetail]);
  useEffect(() => {
    let active = true;
    void fetchDetail().then(data => { if (!active) return; setDetail(data); setFailed(''); })
      .catch((error: unknown) => { if (active) setFailed(error instanceof Error ? error.message : String(error)); });
    return () => { active = false; };
  }, [fetchDetail, storeDeal?.updatedAt]);

  if (!deal) {
    return (
      <div className="p-6 space-y-3">
        <button type="button" onClick={onBack} className="btn-quiet">{t('back')}</button>
        {failed ? <p role="alert" className="text-sm text-[var(--neg)]">{failed}</p> : <p role="status" className="text-sm text-[var(--muted)]">{t('loading')}</p>}
      </div>
    );
  }

  const rememberOpened = (field: string) => { openedDeal.current[field] = deal; };
  const rememberState = (field: string, status: InlineEditStatus) => { editStates.current[field] = status; };
  const saveFields = (field: string, data: Record<string, unknown>, opened = openedDeal.current[field] ?? deal): Promise<void> => {
    const request = (async () => {
      try {
        // `opened` carries the copy the screen showed when this field was opened, so a colleague's newer change is not put back unseen.
        const answer = await runNamedCommand<{ deal?: Deal }>('crm.dealupdate', { id: deal.id, opened, data }, { workspaceId });
        if (answer.deal) {
          const saved = answer.deal;
          setDetail(shown => (shown ? { ...shown, deal: saved } : shown));
        }
        delete openedDeal.current[field];
        toast.success(t('dealSaved'));
        await load();
      } catch (error) {
        await load(); // show what is saved now; what was typed stays in the inline field
        throw error;
      }
    })();
    pendingSaves.current.add(request);
    void request.then(() => pendingSaves.current.delete(request), () => pendingSaves.current.delete(request));
    return request;
  };

  const saveStage = async (value: string | number) => {
    const stage = String(value);
    if (stage === 'lost') {
      setLostReason('');
      setLostProblem('');
      setLostOpen(true);
      return;
    }
    await saveFields('stage', { stage });
  };

  const confirmLost = async () => {
    if (lostSaving.current) return;
    const reason = lostReason.trim();
    if (!reason) { setLostProblem(t('lostReasonRequired')); return; }
    setLostProblem('');
    lostSaving.current = true; setSavingLost(true);
    try {
      await saveFields('stage', { stage: 'lost', lostReason: reason });
      setLostOpen(false); setLostReason('');
    } catch (error) { setLostProblem(error instanceof Error ? error.message : String(error)); }
    finally { lostSaving.current = false; setSavingLost(false); }
  };

  const makeDocument = async (kind: 'estimate' | 'invoice') => {
    if (guest) { toast.error(t('needsWorkspace')); return; }
    setBusy(kind);
    try {
      while (pendingSaves.current.size > 0) {
        const results = await Promise.allSettled([...pendingSaves.current]);
        // A refused save already says why in its field; create no document from the old deal.
        if (results.some(result => result.status === 'rejected')) return;
      }
      const fields = Object.values(editStates.current);
      const refusedField = fields.find(field => field?.state === 'refused');
      if (refusedField?.state === 'refused') { toast.error(refusedField.message); return; }
      if (fields.some(field => field?.state === 'editing' || field?.state === 'saving')) { toast.error(t('saveFirst')); return; }
      const result = await runNamedCommand<{ estimateId?: string; invoiceId?: string; number?: string; customerName?: string; customerCreated?: boolean; created?: boolean }>(
        kind === 'estimate' ? 'crm.dealestimate' : 'crm.dealinvoice', { dealId: deal.id }, { workspaceId },
      );
      const id = String(result.estimateId || result.invoiceId || '');
      const number = String(result.number || id);
      const customerName = String(result.customerName || deal.title);
      const existed = result.created === false;
      setMade({ kind, id, number, customerName, customerCreated: Boolean(result.customerCreated), existed });
      const documentLine = `${existed ? t('documentExists', { number }) : kind === 'estimate' ? t('estimateMade', { number }) : t('invoiceMade', { number })} · ${result.customerCreated ? t('customerMade', { name: customerName }) : t('customerUsed', { name: customerName })}`;
      toast.success(documentLine);
      await load();
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); } finally { setBusy(''); }
  };

  const tickTask = async (taskId: string, done: boolean) => {
    try {
      await runCommand({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/tasks/${encodeURIComponent(taskId)}`, method: 'PATCH', body: { status: done ? 'open' : 'done' } });
      await load();
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
  };

  const ownerChoices = [...new Set([deal.ownerUid, ...owners, ...people.map(person => person.uid)])].filter(Boolean);
  const leadChoices = deal.leadId && !leads.some(lead => lead.id === deal.leadId)
    ? [{ id: deal.leadId, name: deal.leadId }, ...leads]
    : leads;
  const customerChoices = deal.customerId && !customers.some(customer => customer.id === deal.customerId)
    ? [{ id: deal.customerId, name: deal.customerId }, ...customers]
    : customers;
  const stageLabel = (id: string) => stageTitle(stages.find(stage => stage.id === id) || { id }, t as never);
  const openLinked = (kind: 'estimate' | 'invoice', id: string) => openRecord({ type: kind, id });

  return (
    <>
    <div role="region" aria-label={deal.title} className="h-full overflow-auto p-4 md:p-6">
      <div className="max-w-4xl mx-auto space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={onBack} className="btn-quiet">{t('back')}</button>
          <h1 className="text-xl font-bold text-[var(--text)] flex-1 min-w-40"><bdi>{deal.title}</bdi></h1>
          {deal.stage === 'won' && <span className="rounded-full border border-[var(--line)] px-2 py-0.5 text-xs font-semibold">{t('won')}</span>}
          <span className="rounded-full border border-[var(--line)] px-2 py-0.5 text-xs font-semibold">{detail?.paid ? t('paid') : t('notPaid')}</span>
        </div>
        {failed && <p role="alert" className="text-sm text-[var(--neg)]">{failed}</p>}
        <section aria-label={t('details')} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-3 text-sm">
          <div className="flex flex-wrap gap-3">
            <div className="flex flex-col gap-1 text-xs text-[var(--muted)] flex-1 min-w-48">{t('titleField')}
              <InlineEdit value={deal.title} label={t('titleField')} canEdit={canWrite} onEditStart={() => rememberOpened('title')} onEditStateChange={status => rememberState('title', status)}
                validate={value => String(value).trim() ? null : t('titleRequired')}
                onSave={value => saveFields('title', { title: String(value).trim() })} className="text-base font-semibold text-[var(--text)]" />
            </div>
            <div className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('amount')}
              <InlineEdit kind="money" currency={deal.currency} value={deal.expectedAmountCents} display={formatMoney(deal.expectedAmountCents, deal.currency)}
                label={t('amount')} canEdit={canWrite} onEditStart={() => rememberOpened('amount')} onEditStateChange={status => rememberState('amount', status)}
                validate={value => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? null : t('amountInvalid')}
                onSave={value => saveFields('amount', { expectedAmountCents: Number(value) })} />
            </div>
            <div className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('currency')}
              <span className="px-0.5 py-1 text-sm text-[var(--text)]">{deal.currency}</span>
            </div>
            <div className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('closeDate')}
              <InlineEdit kind="date" value={deal.expectedCloseDate} display={deal.expectedCloseDate ? formatDate(deal.expectedCloseDate) : t('noDate')}
                label={t('closeDate')} canEdit={canWrite} onEditStart={() => rememberOpened('closeDate')} onEditStateChange={status => rememberState('closeDate', status)}
                validate={value => isRealDay(String(value)) ? null : t('closeDateInvalid')}
                onSave={value => saveFields('closeDate', { expectedCloseDate: String(value) })} />
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            <div className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('ownerField')}
              <InlineEdit kind="select" value={deal.ownerUid} display={personLabel(people, deal.ownerUid)} label={t('ownerField')} canEdit={canWrite} onEditStart={() => rememberOpened('owner')} onEditStateChange={status => rememberState('owner', status)}
                options={ownerChoices.map(uid => ({ value: uid, label: personLabel(people, uid) }))}
                onSave={value => saveFields('owner', { ownerUid: String(value) })} />
            </div>
            <div className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('stageField')}
              <InlineEdit kind="select" value={deal.stage} display={stageLabel(deal.stage)} label={t('stageField')} canEdit={canWrite} onEditStart={() => rememberOpened('stage')} onEditStateChange={status => rememberState('stage', status)}
                options={stages.map(stage => ({ value: stage.id, label: stageTitle(stage, t as never) }))}
                onSave={saveStage} />
            </div>
            <div className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('lead')}
              <InlineEdit kind="select" value={deal.leadId || ''} display={leadChoices.find(lead => lead.id === deal.leadId)?.name || t('selectLead')}
                label={t('lead')} canEdit={canWrite} onEditStart={() => rememberOpened('lead')} onEditStateChange={status => rememberState('lead', status)}
                options={[{ value: '', label: t('selectLead') }, ...leadChoices.map(lead => ({ value: lead.id, label: lead.name }))]}
                onSave={value => saveFields('lead', { leadId: String(value) || null })} />
            </div>
            <div className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('customer')}
              <InlineEdit kind="select" value={deal.customerId || ''} display={customerChoices.find(customer => customer.id === deal.customerId)?.name || t('selectCustomer')}
                label={t('customer')} canEdit={canWrite} onEditStart={() => rememberOpened('customer')} onEditStateChange={status => rememberState('customer', status)}
                options={[{ value: '', label: t('selectCustomer') }, ...customerChoices.map(customer => ({ value: customer.id, label: customer.name }))]}
                onSave={value => saveFields('customer', { customerId: String(value) || null })} />
            </div>
          </div>
          {deal.stage === 'lost' && <div className="flex flex-col gap-1 text-xs text-[var(--muted)] max-w-md">{t('lostReason')}
            <InlineEdit value={deal.lostReason || ''} label={t('lostReason')} canEdit={canWrite} onEditStart={() => rememberOpened('lostReason')} onEditStateChange={status => rememberState('lostReason', status)}
              validate={value => String(value).trim() ? null : t('lostReasonRequired')}
              onSave={value => saveFields('lostReason', { stage: 'lost', lostReason: String(value).trim() })} />
          </div>}
          {dimensions.length > 0 && <fieldset className="flex flex-wrap gap-3">
            <legend className="text-xs text-[var(--muted)]">{t('otherLabels')}</legend>
            {dimensions.map(dim => {
              const axisId = String(dim.id);
              const options = nodes.filter(node => node.dimensionId === axisId && node.status !== 'archived');
              if (!options.length) return null;
              const current = options.find(node => node.id === deal.labels?.[axisId]);
              const label = String(dim.name || axisId);
              const field = `label:${axisId}`;
              return (
                <div key={axisId} className="flex flex-col gap-1 text-xs text-[var(--muted)]">{label}
                  <InlineEdit kind="select" value={deal.labels?.[axisId] || ''} display={current?.description || deal.labels?.[axisId] || t('selectCompany')}
                    label={label} canEdit={canWrite} onEditStart={() => rememberOpened(field)} onEditStateChange={status => rememberState(field, status)}
                    options={[{ value: '', label: t('selectCompany') }, ...options.map(node => ({ value: node.id, label: node.description || node.id }))]}
                    onSave={value => {
                      const next = dealFormOf(openedDeal.current[field] ?? deal).labels;
                      const id = String(value);
                      if (id) next[axisId] = id; else delete next[axisId];
                      return saveFields(field, { labels: next });
                    }} />
                </div>
              );
            })}
          </fieldset>}
          {canWrite && (
            <div className="space-y-2">
              {guest && <p id="deal-needs-workspace" className="text-xs text-[var(--muted)]">{t('needsWorkspace')}</p>}
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy !== '' || guest} aria-busy={busy === 'estimate' || undefined} aria-describedby={guest ? 'deal-needs-workspace' : undefined} onClick={() => void makeDocument('estimate')} className="btn-tonal">{busy === 'estimate' ? t('creatingEstimate') : t('makeEstimate')}</button>
                <button type="button" disabled={busy !== '' || guest} aria-busy={busy === 'invoice' || undefined} aria-describedby={guest ? 'deal-needs-workspace' : undefined} onClick={() => void makeDocument('invoice')} className="btn-tonal">{busy === 'invoice' ? t('creatingInvoice') : t('makeInvoice')}</button>
              </div>
            </div>
          )}
          {made && (
            <p role="status" className="text-xs text-[var(--muted)]">
              {made.existed ? t('documentExists', { number: made.number }) : made.kind === 'estimate' ? t('estimateMade', { number: made.number }) : t('invoiceMade', { number: made.number })}
              {' · '}{made.customerCreated ? t('customerMade', { name: made.customerName }) : t('customerUsed', { name: made.customerName })}
              {' · '}
              <button type="button" className="link-affordance" onClick={() => openLinked(made.kind, made.id)}>{t('openDocument')}</button>
            </p>
          )}
        </section>
        <section aria-label={t('invoices')} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2 text-sm">
          <h2 className="font-semibold">{t('estimates')}</h2>
          {(detail?.estimates ?? []).length === 0 ? <p className="text-[var(--muted)]">{t('none')}</p> : (
            <ul className="space-y-1">{detail!.estimates.map(row => <li key={String(row.id)}>
              <button type="button" className="link-affordance" onClick={() => openLinked('estimate', String(row.id))}><bdi>{String(row.number || row.id)}</bdi></button>
              {' — '}{docStatusLabel(t as never, row.status)}{' — '}{formatMoney(Number(row.amountCents) || 0, String(row.currency || deal.currency))}
            </li>)}</ul>
          )}
          <h2 className="font-semibold pt-2">{t('invoices')}</h2>
          {(detail?.invoices ?? []).length === 0 ? <p className="text-[var(--muted)]">{t('none')}</p> : (
            <ul className="space-y-1">{detail!.invoices.map(row => <li key={String(row.id)}>
              <button type="button" className="link-affordance" onClick={() => openLinked('invoice', String(row.id))}><bdi>{String(row.number || row.id)}</bdi></button>
              {' — '}{docStatusLabel(t as never, row.status)}{' — '}{formatMoney(Number(row.amountCents) || 0, String(row.currency || deal.currency))}
            </li>)}</ul>
          )}
          {Object.entries(detail?.byCurrency ?? {}).map(([currency, sums]) => (
            <p key={currency} className="text-xs text-[var(--muted)]">{t('paidOf', { paid: formatMoney(sums.paidCents, currency), invoiced: formatMoney(sums.invoicedCents, currency) })}</p>
          ))}
          <p className="text-xs text-[var(--muted)]">{expectedText(t as never, deal.expectedAmountCents, deal.currency)}</p>
        </section>
        <section aria-label={t('tasks')} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2 text-sm">
          <h2 className="font-semibold">{t('tasks')}</h2>
          {(detail?.tasks ?? []).length === 0 ? <p className="text-[var(--muted)]">{t('none')}</p> : (
            <ul className="space-y-2">
              {(detail?.tasks ?? []).map(task => (
                <li key={task.id} className="flex items-start gap-2">
                  <input type="checkbox" checked={task.status === 'done'} aria-label={`${t('tickDone')}: ${task.title}`} onChange={() => void tickTask(task.id, task.status === 'done')} className="mt-1" />
                  <span className={task.status === 'done' ? 'line-through' : ''}><bdi>{task.title}</bdi>{task.due ? ` · ${formatDate(task.due)}` : ''}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-label={t('notes')} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2 text-sm">
          <RecordNotesPanel entityType="deal" entityId={deal.id} entityName={deal.title} metadata={deal.metadata} canEdit={canWrite}
            onSaveNotes={async metadata => {
              try { await runNamedCommand('crm.dealupdate', { id: deal.id, data: { metadata } }, { workspaceId }); await load(); return true; }
              catch { toast.error(t('notesSaveFailed')); return false; }
            }} />
        </section>
        <section aria-label={t('history')} className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 space-y-2 text-sm">
          <h2 className="font-semibold">{t('history')}</h2>
          {(detail?.history ?? []).length === 0 ? <p className="text-[var(--muted)]">{t('historyEmpty')}</p> : (
            <ul className="space-y-1">
              {(detail?.history ?? []).slice(0, 30).map(row => (
                <li key={`${String(row.id || row.action || 'row')}-${String(row.timestamp || row.createdAt || '')}-${String(row.description || '').slice(0, 40)}`} className="text-xs">
                  <span className="text-[var(--text)]"><bdi>{String(row.description || (row.details as Row | undefined)?.description || row.action || '')}</bdi></span>
                  <span className="text-[var(--muted)]"> · {formatDate(String(row.timestamp || row.createdAt || getLocalDateISO()).slice(0, 10))}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
    {lostOpen && (
      <ModalShell dialogProps={lostDialogProps} onClose={() => { setLostOpen(false); setLostReason(''); setLostProblem(''); }}
        panelClassName="w-full max-w-md rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-5 space-y-4 text-sm">
        <h2 id={lostTitleId} className="text-base font-semibold text-[var(--text)]">{t('lostReason')}</h2>
        <p className="text-xs text-[var(--muted)]"><bdi>{deal.title}</bdi></p>
        <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('lostReason')}
          <textarea ref={lostReasonBox} className="input-field text-sm" rows={3} maxLength={500} value={lostReason} onChange={event => setLostReason(event.target.value)} />
        </label>
        {lostProblem && <p role="alert" className="text-sm text-[var(--neg)]">{lostProblem}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-quiet" onClick={() => { setLostOpen(false); setLostReason(''); setLostProblem(''); }}>{t('cancel')}</button>
          <button type="button" className="btn-tonal" disabled={savingLost} aria-busy={savingLost || undefined} onClick={() => void confirmLost()}>{savingLost ? t('saving') : t('save')}</button>
        </div>
      </ModalShell>
    )}
    </>
  );
}
