import { runCommand, commandErrorMessage } from '../../lib/runCommand';
import { commonWords } from '../../locales/areas/common';

import { uiLanguageNow } from '../../lib/i18n/uiLanguageNow';
import React, { useState } from 'react';
import ExpandableSection from '../ui/ExpandableSection';
import AsyncButton from '../ui/AsyncButton';
import { toast } from 'sonner';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { formatCurrency, readAmountCents } from '../../lib/utils';
import type { TimeRates } from '../../areas/work/domain/timeEntries';
import { collaborationWords } from '../../locales/areas/collaboration';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { activitiesOf, activityKey } from '../../areas/work/domain/activities';
import { useBookCurrency } from '../../hooks/useBookCurrency';

type Kind = 'activities' | 'people' | 'customers' | 'projects';
/** in the order they are looked at */
const KINDS: Kind[] = ['activities', 'projects', 'customers', 'people'];
const KIND_LABEL = { activities: 'timeRatesPanel.aKindOfWork', projects: 'timeRatesPanel.aProject', customers: 'timeRatesPanel.aCustomer', people: 'timeRatesPanel.aPerson' } as const;
const field = 'px-2 py-1.5 text-sm border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';

/**
 * Hourly rates (V-04) on Time, for owners and accountants: by kind of work of a project (CF-02), project, customer and person; for an
 * entry the first that applies is used (its own, then its kind of work's, its project's, its customer's, its person's).
 */
export default function TimeRatesPanel({ workspaceId, rates, onSaved, people }: { workspaceId: string; rates: TimeRates; onSaved: (rates: TimeRates) => void; people: Array<{ uid: string; email?: string; role: string }> }) {
  const t = useArea(collaborationWords);
  useLedgerCollections('customers', 'projects');
  const customers = useLedgerStore(s => s.customers);
  const projects = useLedgerStore(s => s.projects);
  const [kind, setKind] = useState<Kind>('projects');
  const [id, setId] = useState('');
  const [amount, setAmount] = useState('');
  const [pending, setPending] = useState('');
  // MU-01: hourly rates are in the books' currency's minor units (whole yen, three-decimal dinars)
  const currency = useBookCurrency();
  const names: Record<Kind, Array<{ id: string; name: string }>> = {
    activities: (projects || []).flatMap(p => activitiesOf(p).map(a => ({ id: activityKey(p.id, a.id), name: `${p.name} · ${a.name}` }))),
    projects: (projects || []).map(p => ({ id: p.id, name: p.name })),
    customers: (customers || []).map(c => ({ id: c.id, name: c.name })),
    people: people.map(p => ({ id: p.uid, name: p.email || t('handOver.teammate2', { role: p.role }) })),
  };
  const nameOf = (k: Kind, key: string) => names[k].find(n => n.id === key)?.name || key;
  const save = async (next: TimeRates, key: string) => {
    if (pending) return;
    setPending(key);
    try {
      const data = await runCommand<{ rates?: TimeRates }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/time/rates`, method: 'PUT', body: { rates: next, opened: rates } });
      onSaved(data.rates ?? next);
      setId(''); setAmount('');
    } catch (err) { toast.error(commandErrorMessage(err, uiLanguageNow())); }
    finally { setPending(''); }
  };
  const cents = readAmountCents(amount.trim().replace(',', '.'), { currency }) ?? Number.NaN;
  const set = () => save({ ...rates, [kind]: { ...(rates[kind] || {}), [id]: cents } }, 'set');
  const drop = (k: Kind, key: string) => { const { [key]: _gone, ...rest } = rates[k] || {}; void save({ ...rates, [k]: rest }, `${k}:${key}`); };

  return (
    <ExpandableSection title={t('timeRatesPanel.hourlyRates')} className="bg-[var(--surface)] text-sm">
      <p className="mt-2 text-xs text-[var(--muted)]">{t('timeRatesPanel.eachEntryFirstAppliesUsed')}</p>
      <ul className="mt-2 space-y-1">
        {KINDS.flatMap(k => Object.entries(rates[k] || {}).map(([key, value]) => (
          <li key={`${k}-${key}`} className="flex items-center justify-between gap-2">
            <span>{fillNodes(t('timeRatesPanel.hour'), { kindLabel: t(KIND_LABEL[k]), nameOf: <bdi>{nameOf(k, key)}</bdi>, amount: formatCurrency(value, currency) })}</span>
            <AsyncButton type="button" variant="ghost" size="sm" loading={pending === `${k}:${key}`} disabled={Boolean(pending)} onClick={() => drop(k, key)} className="text-xs text-[var(--neg)] link-affordance" loadingText={commonWords.t('loading')}>{t('tasksView.remove')}<span className="sr-only"> {t('timeRatesPanel.rate', { nameOf: nameOf(k, key) })}</span></AsyncButton>
          </li>
        )))}
      </ul>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[var(--muted)]">{t('timeRatesPanel.for')}
          <select value={kind} onChange={e => { setKind(e.target.value as Kind); setId(''); }} className={['input-field', field].filter(Boolean).join(' ')}>
            {KINDS.map(k => <option key={k} value={k}>{t(KIND_LABEL[k])}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[var(--muted)]">{t('timeRatesPanel.which')}
          <select value={id} onChange={e => setId(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')}>
            <option value="">{t('tasksView.choose')}</option>
            {names[kind].map(n => <option key={n.id} value={n.id}>{n.name}</option>)}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-[var(--muted)]">{t('timeRatesPanel.hour2')}<input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} className={`input-field ${field} w-28`} /></label>
        <AsyncButton type="button" variant="secondary" loading={pending === 'set'} disabled={!id || !(cents >= 0) || amount.trim() === '' || Boolean(pending)} onClick={() => set()} loadingText={commonWords.t('loading')}>{t('timeRatesPanel.setRate')}</AsyncButton>
      </div>
    </ExpandableSection>
  );
}
