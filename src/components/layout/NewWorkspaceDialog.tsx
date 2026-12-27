import { useRef, useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useAuthStore } from '../../stores/useAuthStore';
import { bookCurrencyFrom } from '../../lib/bookCurrency';
import { WORLD_CURRENCIES, openBooksCurrency } from '../../lib/currencyMinorUnits';
import { ModalShell } from '../ui/ModalShell';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';

/** The two things a new set of books needs before anything can be written in it: its name and its currency. */
export default function NewWorkspaceDialog({ onClose, onCreate }: { onClose: () => void; onCreate: (name: string, currency: string) => Promise<boolean> }) {
  const t = useArea(layoutWords);
  // a suggestion the person sees and can change, never a silent choice
  const here = bookCurrencyFrom(useAuthStore(s => s.getCurrentWorkspace())) || openBooksCurrency();
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState(here);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const guardedClose = useGuardedClose(Boolean(name.trim()), t('newWorkspace.title'), onClose);
  const close = () => { if (busy || busyRef.current) return; guardedClose(); };
  const { dialogProps, titleId } = useDialog(close, true);
  const create = async () => {
    if (busyRef.current || !name.trim()) return;
    busyRef.current = true;
    setBusy(true);
    try {
      const created = await onCreate(name.trim(), currency);
      if (created) onClose();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return (
    <ModalShell dialogProps={dialogProps} onClose={close} panelClassName="w-full max-w-md rounded-xl border border-[var(--line)] bg-[var(--panel)] p-5 shadow-2xl">
      <form className="space-y-4" onSubmit={event => { event.preventDefault(); void create(); }}>
        <h2 id={titleId} className="text-lg font-bold text-[var(--text)]">{t('newWorkspace.title')}</h2>
        <div className="space-y-1">
          <label htmlFor="new-workspace-name" className="micro-label">{t('newWorkspace.name')}</label>
          <input id="new-workspace-name" type="text" required maxLength={120} autoComplete="organization" value={name} onChange={event => setName(event.target.value)} className="input-field min-h-11 w-full" />
        </div>
        <div className="space-y-1">
          <label htmlFor="new-workspace-currency" className="micro-label">{t('newWorkspace.currency')}</label>
          <select id="new-workspace-currency" value={currency} onChange={event => setCurrency(event.target.value)} className="input-field min-h-11 w-full">
            {[...new Set<string>([here, ...WORLD_CURRENCIES])].map(code => <option key={code} value={code}>{code}</option>)}
          </select>
          <p className="text-xs text-[var(--muted)]">{t('newWorkspace.currencyNote')}</p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-tonal" onClick={close} disabled={busy} aria-busy={busy || undefined}>{t('newWorkspace.cancel')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
          <button type="submit" className="btn-primary" disabled={busy || !name.trim()} aria-busy={busy || undefined}>{busy ? t('newWorkspace.creating') : t('newWorkspace.create')}</button>
        </div>
      </form>
    </ModalShell>
  );
}
