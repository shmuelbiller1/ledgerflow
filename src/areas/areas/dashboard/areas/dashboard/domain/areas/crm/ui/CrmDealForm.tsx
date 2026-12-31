import { useMemo, useState, useRef } from 'react';
import { toast } from 'sonner';
import { operationIdFor } from '../../../lib/serverAction';
import { runNamedCommand } from '../../../lib/commandByName';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { crmWords } from '../../../locales/areas/crm';
import { useArea } from '../../../locales/useArea';
import { worldAxisId } from '../domain/companyScope';
import { MoneyInput } from '../../../components/ui/MoneyInput';
import { monthOffset, stageTitle, stagesWithClosed } from './crmUi';
import CurrencyDefaultNote from '../../../components/common/CurrencyDefaultNote';
import { useStartingCurrency } from '../../../hooks/useStartingCurrency';
import { linesInCurrency } from '../../../lib/documentCurrencyChange';
import { documentCurrencies } from '../../../lib/exchangeRates';
import type { Lead } from '../model';

/** Add a deal: customer or lead, amount and currency, close date, owner, stage and the company label. */
export default function CrmDealForm({ leadId, lead: handedLead, onDone, canWrite }: { leadId?: string; lead?: Lead; onDone: () => void; canWrite: boolean }) {
  const t = useArea(crmWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace()) as unknown as Record<string, unknown> | undefined;
  const uid = String(useAuthStore(s => s.user?.uid) || '');
  const workspaceId = String(workspace?.id || '');
  useLedgerCollections('customers', 'leads');
  const leads = useLedgerStore(s => s.leads);
  const customers = useLedgerStore(s => s.customers);
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const stages = useMemo(() => stagesWithClosed(workspace).filter(stage => stage.id !== 'won' && stage.id !== 'lost'), [workspace]);
  const dimensions = useMemo(() => (Array.isArray(workspace?.dimensions) ? (workspace.dimensions as Array<Record<string, unknown>>) : []).filter(dim => typeof dim.id === 'string'), [workspace]);
  const world = worldAxisId(workspace);
  const lead = handedLead ?? leads.find(entry => entry.id === leadId);
  const leadChoices = handedLead && !leads.some(entry => entry.id === handedLead.id) ? [handedLead, ...leads] : leads;
  const currency = String(workspace?.currency || '').toUpperCase();
  const [form, setForm] = useState({
    title: lead?.companyName || lead?.name || '', leadId: lead?.id || leadId || '', customerId: '',
    amountCents: 0, currency, expectedCloseDate: `${monthOffset(1)}-28`, stage: stages[0]?.id || 'new', ownerUid: uid,
    labels: {} as Record<string, string>,
  });
  const customer = customers.find(entry => entry.id === form.customerId);
  // the usual default: the customer's currency, then a label's, then the person's own, then the company's
  const starting = useStartingCurrency({
    isOpen: true, isNew: true, party: customer, lines: [{ dimensions: form.labels }], home: currency, current: form.currency,
    untouched: form.amountCents === 0,
    onChange: (code, _rate, kept) => {
      const keep = {};
      const [amount] = linesInCurrency([{ id: 'deal', amountCents: form.amountCents }], { from: form.currency, to: code, kept, keep });
      setForm(f => ({ ...f, currency: code, amountCents: amount.amountCents }));
      return keep;
    },
  });
  const currencies = documentCurrencies(currency, form.currency, customers);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const saves = useRef(new Map<string, string>());

  const save = async () => {
    if (!canWrite) return;
    setProblem('');
    const title = form.title.trim();
    if (!title) { setProblem(t('titleRequired')); return; }
    const code = form.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(code)) { setProblem(t('currencyRequired')); return; }
    const cents = form.amountCents;
    if (!Number.isSafeInteger(cents) || cents < 0) { setProblem(t('amountInvalid')); return; }
    const labels = Object.fromEntries(Object.entries(form.labels).filter(([, value]) => Boolean(value)));
    if (world && !labels[world]) { setProblem(t('selectCompany')); return; }
    setBusy(true);
    try {
      const deal = {
        title, expectedAmountCents: cents, currency: code, expectedCloseDate: form.expectedCloseDate, stage: form.stage,
        ownerUid: form.ownerUid, labels, ...(form.leadId ? { leadId: form.leadId } : {}), ...(form.customerId ? { customerId: form.customerId } : {}),
      };
      // the same deal sent again after a lost answer is the same save, not a second deal
      const operationId = operationIdFor(saves.current, `${workspaceId} ${JSON.stringify(deal)}`);
      await runNamedCommand('crm.dealcreate', { deal }, { workspaceId, operationId });
      toast.success(t('dealSaved'));
      onDone();
    } catch (error) { setProblem(error instanceof Error ? error.message : String(error)); toast.error(error instanceof Error ? error.message : String(error)); } finally { setBusy(false); }
  };

  return (
    <div role="region" aria-label={t('newDeal')} className="h-full overflow-auto p-4 md:p-6">
      <div className="max-w-3xl mx-auto space-y-4 text-sm">
        <div className="flex items-center gap-2">
          <button type="button" onClick={onDone} className="btn-quiet">{t('back')}</button>
          <h1 className="text-xl font-bold text-[var(--text)]">{t('newDeal')}</h1>
        </div>
        <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-4 grid gap-3 md:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)] md:col-span-2">{t('titleField')}<input className="input-field text-sm" maxLength={200} value={form.title} disabled={!canWrite} onChange={event => setForm(f => ({ ...f, title: event.target.value }))} /></label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('amount')}<MoneyInput value={form.amountCents} currency={form.currency} disabled={!canWrite} onChange={amountCents => setForm(f => ({ ...f, amountCents }))} className="input-field text-sm" /></label>
          <div className="flex flex-col gap-1">
            <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('currency')}
              <select className="input-field text-sm" value={form.currency} disabled={!canWrite} onChange={event => starting.pick(event.target.value)}>
                {currencies.map(code => <option key={code} value={code}>{code}</option>)}
              </select>
            </label>
            {canWrite && <CurrencyDefaultNote current={form.currency} home={currency} start={starting.start} labels={starting.labels}
              party={customer ? { id: customer.id, name: customer.name, collection: 'customers' } : null} />}
          </div>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('closeDate')}<input className="input-field text-sm" type="date" value={form.expectedCloseDate} disabled={!canWrite} onChange={event => setForm(f => ({ ...f, expectedCloseDate: event.target.value }))} /></label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('stageField')}
            <select className="input-field text-sm" value={form.stage} disabled={!canWrite} onChange={event => setForm(f => ({ ...f, stage: event.target.value }))}>
              {stages.map(stage => <option key={stage.id} value={stage.id}>{stageTitle(stage, t as never)}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('lead')}
            <select className="input-field text-sm" value={form.leadId} disabled={!canWrite} onChange={event => setForm(f => ({ ...f, leadId: event.target.value }))}>
              <option value="">{t('selectLead')}</option>
              {leadChoices.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{t('customer')}
            <select className="input-field text-sm" value={form.customerId} disabled={!canWrite} onChange={event => {
              const id = event.target.value;
              setForm(f => ({ ...f, customerId: id }));
              starting.partyChanged(customers.find(entry => entry.id === id));
            }}>
              <option value="">{t('selectCustomer')}</option>
              {customers.map(customer => <option key={customer.id} value={customer.id}>{customer.name}</option>)}
            </select>
          </label>
          {dimensions.map(dim => {
            const axisId = String(dim.id);
            const options = nodes.filter(node => node.dimensionId === axisId && node.status !== 'archived');
            if (!options.length) return null;
            return (
              <label key={axisId} className="flex flex-col gap-1 text-xs text-[var(--muted)]">{axisId === world ? t('companyField') : String(dim.name || axisId)}
                <select className="input-field text-sm" value={form.labels[axisId] || ''} disabled={!canWrite} onChange={event => setForm(f => ({ ...f, labels: { ...f.labels, [axisId]: event.target.value } }))}>
                  <option value="">{t('selectCompany')}</option>
                  {options.map(node => <option key={node.id} value={node.id}>{node.description || node.id}</option>)}
                </select>
              </label>
            );
          })}
          {problem && <p role="alert" className="text-sm text-[var(--neg)] md:col-span-2">{problem}</p>}
          {canWrite && (
            <div className="md:col-span-2">
              <button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => void save()} className="btn-primary">{busy ? t('saving') : t('save')}</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
