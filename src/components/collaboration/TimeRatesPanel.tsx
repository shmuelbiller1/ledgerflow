import { runCommand, commandErrorMessage } from '../../lib/runCommand';
import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import React, { useState } from 'react';
import ExpandableSection from '../ui/ExpandableSection';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { formatCurrency, readAmountCents } from '../../lib/utils';
import { useAuthStore } from '../../stores/useAuthStore';
import type { TimeRates } from '../../lib/timeEntries';
import { collaborationWords } from '../../locales/areas/collaboration';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

type Kind = 'people' | 'customers' | 'projects';
const KIND_LABEL: Record<Kind, string> = { projects: 'A project', customers: 'A customer', people: 'A person' };
const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

/**
 * Hourly rates (V-04) on Time, for owners and accountants: by project, customer and person; for an
 * entry the first that applies is used (its own, then its project's, its customer's, its person's).
 */
export default function TimeRatesPanel({ workspaceId, rates, onSaved, people }: { workspaceId: string; rates: TimeRates; onSaved: (rates: TimeRates) => void; people: Array<{ uid: string; email?: string; role: string }> }) {
  const t = useArea(collaborationWords);
  useLedgerCollections('customers', 'projects');
  const customers = useLedgerStore(s => s.customers);
  const projects = useLedgerStore(s => s.projects);
  const [kind, setKind] = useState<Kind>('projects');
  const [id, setId] = useState('');
  const [amount, setAmount] = useState('');
  // MU-01: hourly rates are in the books' currency's minor units (whole yen, three-decimal dinars)
  const currency = useAuthStore(s => s.getCurrentWorkspace()?.currency) || 'USD';
  const names: Record<Kind, Array<{ id: string; name: string }>> = {
    projects: (projects || []).map(p => ({ id: p.id, name: p.name })),
    customers: (customers || []).map(c => ({ id: c.id, name: c.name })),
    people: people.map(p => ({ id: p.uid, name: p.email || t('handOver.teammate2', { role: p.role }) })),
  };
  const nameOf = (k: Kind, key: string) => names[k].find(n => n.id === key)?.name || key;
  const save = async (next: TimeRates) => {
    try {
      const data = await runCommand<{ rates?: TimeRates }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/time/rates`, method: 'PUT', body: { rates: next } });
      onSaved(data.rates ?? next);
      setId(''); setAmount('');
    } catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); }
  };
  const cents = readAmountCents(amount.trim().replace(',', '.'), { currency }) ?? Number.NaN;
  const set = () => save({ ...rates, [kind]: { ...(rates[kind] || {}), [id]: cents } });
  const drop = (k: Kind, key: string) => { const { [key]: _gone, ...rest } = rates[k] || {}; void save({ ...rates, [k]: rest }); };

  return (
    <ExpandableSection title={t('timeRatesPanel.hourlyRates')} className="bg-[var(--surface)] text-sm">
      <p className="mt-2 text-xs text-[var(--muted)]">{t('timeRatesPanel.eachEntryFirstAppliesUsed')}</p>
      <ul className="mt-2 space-y-1">
        {(['projects', 'customers', 'people'] as Kind[]).flatMap(k => Object.entries(rates[k] || {}).map(([key, value]) => (
          <li key={`${k}-${key}`} className="flex items-center justify-between gap-2">
            <span>{fillNodes(t('timeRatesPanel.hour'), { kindLabel: KIND_LABEL[k], nameOf: <bdi>{nameOf(k, key)}</bdi>, amount: formatCurrency(value, currency) })}</span>
            <button type="button" onClick={() => drop(k, key)} className="text-xs text-[var(--neg)] hover:underline">{t('tasksView.remove')}<span className="sr-only"> {t('timeRatesPanel.rate', { nameOf: nameOf(k, key) })}</span></button>
          </li>
        )))}
      </ul>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[var(--muted)]">{t('timeRatesPanel.for')}
          <select value={kind} onChange={e => { setKind(e.target.value as Kind); setId(''); }} className={['input-field', field].filter(Boolean).join(' ')}>
            {(['projects', 'customers', 'people'] as Kind[]).map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[var(--muted)]">{t('timeRatesPanel.which')}
          <select value={id} onChange={e => setId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
            <option value="">{t('tasksView.choose')}</option>
            {names[kind].map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[var(--muted)]">{t('timeRatesPanel.hour2')}<input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} className={`input-field ${field} w-28`} /></label>
        <button type="button" disabled={!id || !(cents >= 0) || amount.trim() === ''} onClick={() => void set()} className="rounded-lg border border-[var(--line)] px-3 py-1.5 font-semibold text-[var(--text)] disabled:opacity-50">{t('timeRatesPanel.setRate')}</button>
      </div>
    </ExpandableSection>
  );
}
