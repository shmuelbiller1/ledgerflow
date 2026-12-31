import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { operationIdFor } from '../../../lib/serverAction';
import { runNamedCommand } from '../../../lib/commandByName';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { crmWords } from '../../../locales/areas/crm';
import { useArea } from '../../../locales/useArea';
import type { Lead } from '../model';

interface LeadWarning { type: string; id: string; name: string; matchedOn: string }

interface LeadFormProps { leadId?: string; onDone: () => void; onMakeDeal: (lead: Lead) => void; canWrite: boolean }

/** An existing lead is drawn only when it is here: an empty form over a lead that arrives later would clear it at Save. */
export default function CrmLeadForm(props: LeadFormProps) {
  const t = useArea(crmWords);
  const { loading } = useLedgerCollections('leads');
  const here = useLedgerStore(s => !props.leadId || s.leads.some(lead => lead.id === props.leadId));
  if (here) return <LeadForm key={props.leadId || 'new'} {...props} />;
  return (
    <div className="p-6 space-y-3">
      <button type="button" onClick={props.onDone} className="btn-quiet">{t('back')}</button>
      <p role="status" className="text-sm text-[var(--muted)]">{t(loading ? 'loading' : 'leadNotHere')}</p>
    </div>
  );
}

/** Add or edit a lead: duplicate warning with the known match, notes and "Make deal". */
function LeadForm({ leadId, onDone, onMakeDeal, canWrite }: LeadFormProps) {
  const t = useArea(crmWords);
  const workspaceId = String(useAuthStore(s => s.currentWorkspaceId) || '');
  useLedgerCollections('leads');
  const existing = useLedgerStore(s => s.leads.find(lead => lead.id === leadId));
  const [draft, setDraft] = useState(() => ({
    name: existing?.name || '', companyName: existing?.companyName || '', email: existing?.email || '',
    phone: existing?.phone || '', taxNumber: existing?.taxNumber || '', source: existing?.source || '', notes: existing?.notes || '',
  }));
  const [saved, setSaved] = useState<Lead | undefined>(existing);
  const [warnings, setWarnings] = useState<LeadWarning[]>([]);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const saves = useRef(new Map<string, string>());

  const save = async () => {
    if (!canWrite) return;
    const name = draft.name.trim();
    if (!name) { setProblem(t('leadNameRequired')); return; }
    setBusy(true); setProblem('');
    try {
      const data = {
        name, companyName: draft.companyName.trim(), email: draft.email.trim(), phone: draft.phone.trim(),
        taxNumber: draft.taxNumber.trim(), source: draft.source.trim(), notes: draft.notes.trim(),
      };
      // `saved` is the lead as this form last read or wrote it: a second Save changes that lead and never makes a second one
      const id = leadId || saved?.id;
      const result = id
        ? await runNamedCommand<{ lead: Lead; warnings?: LeadWarning[] }>('crm.leadupdate', { id, data, ...(saved ? { opened: saved } : {}) }, { workspaceId })
        : await runNamedCommand<{ lead: Lead; warnings?: LeadWarning[] }>('crm.leadcreate', { lead: data }, {
          // the same lead sent again after a lost answer is the same save, not a second lead
          workspaceId, operationId: operationIdFor(saves.current, `${workspaceId} ${JSON.stringify(data)}`),
        });
      setSaved(result.lead);
      setWarnings(result.warnings || []);
      toast.success(t('leadSaved'));
    } catch (error) { setProblem(error instanceof Error ? error.message : String(error)); toast.error(error instanceof Error ? error.message : String(error)); } finally { setBusy(false); }
  };

  return (
    <div role="region" aria-label={t('newLead')} className="h-full overflow-auto p-4 md:p-6">
      <div className="max-w-2xl mx-auto space-y-4 text-sm">
        <div className="flex items-center gap-2">
          <button type="button" onClick={onDone} className="btn-quiet">{t('back')}</button>
          <h1 className="text-xl font-bold text-[var(--text)]">{t('newLead')}</h1>
        </div>
        <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('leadName')}<input className="input-field text-sm" maxLength={200} value={draft.name} disabled={!canWrite} onChange={event => setDraft(d => ({ ...d, name: event.target.value }))} /></label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('leadCompany')}<input className="input-field text-sm" maxLength={200} value={draft.companyName} disabled={!canWrite} onChange={event => setDraft(d => ({ ...d, companyName: event.target.value }))} /></label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('leadEmail')}<input className="input-field text-sm" type="email" maxLength={320} value={draft.email} disabled={!canWrite} onChange={event => setDraft(d => ({ ...d, email: event.target.value }))} /></label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('leadPhone')}<input className="input-field text-sm" maxLength={60} value={draft.phone} disabled={!canWrite} onChange={event => setDraft(d => ({ ...d, phone: event.target.value }))} /></label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('leadTaxNumber')}<input className="input-field text-sm" maxLength={100} value={draft.taxNumber} disabled={!canWrite} onChange={event => setDraft(d => ({ ...d, taxNumber: event.target.value }))} /></label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('leadSource')}<input className="input-field text-sm" maxLength={80} value={draft.source} disabled={!canWrite} onChange={event => setDraft(d => ({ ...d, source: event.target.value }))} /></label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)] md:col-span-2">{t('leadNotes')}<textarea className="input-field text-sm" rows={3} maxLength={4000} value={draft.notes} disabled={!canWrite} onChange={event => setDraft(d => ({ ...d, notes: event.target.value }))} /></label>
          {problem && <p role="alert" className="text-sm text-[var(--neg)] md:col-span-2">{problem}</p>}
          {warnings.map(warning => (
            <p key={`${warning.type}:${warning.id}:${warning.matchedOn}`} role="status" className="text-xs text-[var(--warn)] md:col-span-2">
              {t('duplicateWarning', { name: warning.name, what: warning.matchedOn })}
            </p>
          ))}
          {saved?.convertedCustomerId && <p className="text-xs text-[var(--muted)] md:col-span-2">{t('convertedCustomer')}</p>}
          <div className="flex flex-wrap gap-2 md:col-span-2">
            {canWrite && <button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => void save()} className="btn-primary">{busy ? t('saving') : t('save')}</button>}
            {(saved || existing || leadId) && canWrite && <button type="button" onClick={() => {
              const lead = saved ?? existing ?? ({ id: String(leadId), name: draft.name } as Lead);
              onMakeDeal(lead);
            }} className="btn-tonal">{t('makeDeal')}</button>}
          </div>
        </div>
      </div>
    </div>
  );
}
