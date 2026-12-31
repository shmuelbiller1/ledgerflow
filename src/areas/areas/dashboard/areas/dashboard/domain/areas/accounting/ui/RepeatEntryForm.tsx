import { useState } from 'react';
import { getLocalDateISO } from '../../../lib/calendarDate';
import { ledgerWords } from '../../../locales/areas/ledger';
import { useArea } from '../../../locales/useArea';
import type { RecurringTransaction } from '../../../types';
import { canRepeatFrom } from '../domain/scheduleEnd';

export interface EntryRepeat { frequency: RecurringTransaction['frequency']; first: string; last: string }
const FREQUENCIES = ['daily', 'weekly', 'monthly', 'quarterly', 'yearly'] as const;
const field = 'input-field px-2 py-1 border border-[var(--line)] rounded bg-[var(--panel)]';

/** CD-01, under an entry of the journal: record it again on a day to come, once or every so often until a day. */
export default function RepeatEntryForm({ foreign, onSave, onCancel }: { foreign: boolean; onSave: (repeat: EntryRepeat) => Promise<unknown> | unknown; onCancel: () => void }) {
  const t = useArea(ledgerWords);
  const today = getLocalDateISO();
  const [often, setOften] = useState<'once' | RecurringTransaction['frequency']>('monthly');
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [saving, setSaving] = useState(false);
  const until = often === 'once' ? first : last;
  const save = async () => {
    setSaving(true);
    try { await onSave({ frequency: often === 'once' ? 'monthly' : often, first, last: until }); } finally { setSaving(false); }
  };
  return (
    <div className="space-y-1 px-4 pb-3 pl-12 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-1">{t('repeatEntry.howOften')}
          <select value={often} onChange={e => setOften(e.target.value as typeof often)} className={['input-field', field].join(' ')}>
            <option value="once">{t('repeatEntry.once')}</option>
            {FREQUENCIES.map(f => <option key={f} value={f}>{t(`recurringTransactionsView.${f}`)}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-1">{t(often === 'once' ? 'repeatEntry.on' : 'repeatEntry.from')}
          <input type="date" value={first} min={today} onChange={e => setFirst(e.target.value)} className={`input-field ${field}`} />
        </label>
        {often !== 'once' && <label className="flex items-center gap-1">{t('repeatEntry.until')}
          <input type="date" value={last} min={first || today} onChange={e => setLast(e.target.value)} className={`input-field ${field}`} />
        </label>}
        <button type="button" disabled={saving || !canRepeatFrom(first, until, today)} onClick={() => void save()} className="btn-tonal disabled:opacity-50">{t('repeatEntry.save')}</button>
        <button type="button" onClick={onCancel} className="btn-quiet">{t('journalEntryModal.cancel')}</button>
      </div>
      <p className="text-[var(--muted)]">{t('repeatEntry.explain')}{foreign ? ` ${t('repeatEntry.sameRate')}` : ''}</p>
    </div>
  );
}
