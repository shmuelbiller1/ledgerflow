import React, { useState } from 'react';
import { Copy, KeyRound } from 'lucide-react';
import { runCommand } from '../../../lib/runCommand';
import { isDefinitiveCommandRefusal } from '../../../lib/commandTransport';
import { copyWithFeedback } from '../../../lib/clipboard';
import { useArea } from '../../../locales/useArea';
import { connectAppWords } from '../../../locales/areas/connect-app';
import WorkKindChoices from './WorkKindChoices';
import {
  PARTNER_ALWAYS_OPERATIONS, PARTNER_DEFAULT_OPERATIONS, PARTNER_GRANT_DEFAULT_DAYS, PARTNER_KEY_OPERATIONS, PARTNER_WORK_KINDS, withNeededOperations,
  type PartnerGrantPublic, type PartnerOperation, type PartnerWorkKind,
} from '../../../lib/agentPartnerContract';

const DAY_CHOICES = [7, PARTNER_GRANT_DEFAULT_DAYS, 90] as const;

/** A key for an app that has only a box for one ("bearer token") and cannot open the sign-in page. Shown once. */
export default function ConnectionKeyCard({ workspaceId, onMade, revokedId = '' }: { workspaceId: string; onMade: () => Promise<void>; /** the connection just revoked: its key is not offered any more */ revokedId?: string }) {
  const t = useArea(connectAppWords);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [operations, setOperations] = useState<PartnerOperation[]>([...PARTNER_DEFAULT_OPERATIONS]);
  const [work, setWork] = useState<PartnerWorkKind[]>([...PARTNER_WORK_KINDS]);
  const [days, setDays] = useState<number>(PARTNER_GRANT_DEFAULT_DAYS);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [made, setMade] = useState<{ key: string; name: string; grantId: string } | null>(null);
  // each key starts with reading only, whatever the one before it was given
  const start = (show: boolean) => { setOpen(show); setName(''); setOperations([...PARTNER_DEFAULT_OPERATIONS]); setWork([...PARTNER_WORK_KINDS]); setDays(PARTNER_GRANT_DEFAULT_DAYS); setError(''); };
  const shown = made && made.grantId !== revokedId ? made : null;
  const prepares = operations.includes('drafts.prepare');

  const toggle = (operation: PartnerOperation) => setOperations(current => {
    if (!current.includes(operation)) return withNeededOperations([...current, operation]);
    return current.filter(item => item !== operation && !(operation === 'evidence.submit' && item === 'bills.propose'));
  });

  const make = async (event: React.FormEvent): Promise<{ ok: boolean }> => {
    event.preventDefault();
    if (busy || !name.trim()) return { ok: false };
    setBusy(true);
    setError('');
    try {
      const body = await runCommand<{ key: string; grant: PartnerGrantPublic }>({
        path: `/api/v1/workspaces/${workspaceId}/connected-apps`, method: 'POST',
        body: { connectionKey: { name: name.trim(), operations, expiresInDays: days, ...(prepares && work.length < PARTNER_WORK_KINDS.length ? { work } : {}) } },
      });
      setMade({ key: body.key, name: body.grant.clientName, grantId: body.grant.id });
      start(false);
      await onMade();
      return { ok: true };
    } catch (err) {
      // no clear "no": the key may exist although nobody can read it any more, so another try is not the first advice
      const lost = !isDefinitiveCommandRefusal(err);
      const refusal = err instanceof Error && err.message ? err.message : t('key.failed');
      setError(lost ? t('key.lost') : refusal);
      if (lost) await onMade();
      return { ok: false };
    } finally { setBusy(false); }
  };

  const label = 'block text-sm font-semibold text-[var(--text)] space-y-1';
  return (
    <div className="space-y-3 rounded-xl border border-[var(--line)] p-4">
      <h3 className="text-sm font-bold text-[var(--text)] flex items-center gap-2"><KeyRound size={16} /> {t('key.title')}</h3>
      <p className="text-sm text-[var(--muted)] max-w-2xl">{t('key.how')}</p>
      {shown && (
        <div role="status" className="space-y-2 rounded-lg border border-[var(--brass-line)] p-3">
          <p className="text-sm font-semibold text-[var(--text)]">{t('key.ready', { name: shown.name })}</p>
          <code dir="ltr" className="block rounded border border-[var(--line)] px-2 py-1 font-mono text-xs break-all">{shown.key}</code>
          <p className="text-sm text-[var(--muted)]">{t('key.once')}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-tonal min-h-11 px-3 text-sm flex items-center gap-1" onClick={() => void copyWithFeedback(shown.key, t('key.copied'))}><Copy size={14} /> {t('key.copy')}</button>
            <button type="button" className="btn-tonal min-h-11 px-3 text-sm" onClick={() => setMade(null)}>{t('key.done')}</button>
          </div>
        </div>
      )}
      {!open && !shown && <button type="button" className="btn-tonal min-h-11 px-4 text-sm" onClick={() => start(true)}>{t('key.new')}</button>}
      {open && (
        <form onSubmit={make} className="space-y-4">
          <label className={label}><span>{t('key.name')}</span>
            <input className="input-field w-full text-sm" value={name} onChange={e => setName(e.target.value)} placeholder={t('key.nameExample')} maxLength={80} required />
          </label>
          <fieldset className="space-y-1">
            <legend className="text-sm font-semibold">{t('may')}</legend>
            {PARTNER_KEY_OPERATIONS.map(operation => {
              const locked = PARTNER_ALWAYS_OPERATIONS.includes(operation);
              return (
                <label key={operation} className="flex min-h-11 items-center gap-3 text-sm">
                  <input type="checkbox" checked={locked || operations.includes(operation)} disabled={locked || busy} onChange={() => toggle(operation)} className="h-5 w-5 shrink-0" />
                  <span>{t(`op.${operation}`)}{locked && <span className="text-[var(--muted)]"> ({t('always')})</span>}</span>
                </label>
              );
            })}
            {prepares && <WorkKindChoices value={work} onChange={setWork} disabled={busy} />}
          </fieldset>
          <label className={label}><span>{t('until')}</span>
            <select className="input-field w-full text-sm" value={days} onChange={e => setDays(Number(e.target.value))}>
              {DAY_CHOICES.map(n => <option key={n} value={n}>{t('days', { n })}</option>)}
            </select>
          </label>
          <p className="text-sm text-[var(--muted)]">{t('key.risk')}</p>
          {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy || !name.trim()} className="btn-primary min-h-11 px-4 text-sm disabled:opacity-50">{t(busy ? 'key.making' : 'key.make')}</button>
            <button type="button" disabled={busy} className="btn-tonal min-h-11 px-4 text-sm" onClick={() => start(false)}>{t('key.cancel')}</button>
          </div>
        </form>
      )}
    </div>
  );
}
