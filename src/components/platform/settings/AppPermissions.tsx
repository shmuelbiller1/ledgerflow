import { useState } from 'react';
import { runCommand } from '../../../lib/runCommand';
import { useArea } from '../../../locales/useArea';
import { connectAppWords } from '../../../locales/areas/connect-app';
import WorkKindChoices from './WorkKindChoices';
import {
  PARTNER_ALWAYS_OPERATIONS, PARTNER_KEY_OPERATIONS, PARTNER_OPERATION_NAMES, PARTNER_WORK_KINDS, withNeededOperations,
  type PartnerGrantPublic, type PartnerOperation, type PartnerWorkKind,
} from '../../../lib/agentPartnerContract';

interface Choices { operations: PartnerOperation[]; work: PartnerWorkKind[]; addSafe: boolean }
/** `was`: how it stood when the form was opened. Only the difference is sent, so a list read again meanwhile gives nothing back. */
interface Draft extends Choices { was: Choices; fresh: PartnerOperation[] }

/** What one connected app may do: change the boxes without connecting it again, and allow or decline what is new. */
export default function AppPermissions({ grant, workspaceId, busy, onSaved }: { grant: PartnerGrantPublic; workspaceId: string; busy: boolean; onSaved: () => Promise<void> }) {
  const t = useArea(connectAppWords);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const fresh = grant.newOperations ?? [];
  const offered = grant.oauthFlow === 'connection_key' ? PARTNER_KEY_OPERATIONS : PARTNER_OPERATION_NAMES;
  const off = busy || saving;

  const send = async (change: { add?: PartnerOperation[]; remove?: PartnerOperation[]; addWork?: PartnerWorkKind[]; removeWork?: PartnerWorkKind[]; addSafe?: boolean }, shown = fresh): Promise<{ ok: boolean }> => {
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      await runCommand({ path: `/api/v1/workspaces/${workspaceId}/connected-apps`, method: 'POST', body: { permissions: { grantId: grant.id, seen: shown, ...change } } });
      setDraft(null);
      setSaved(Boolean(change.add?.length));
      await onSaved();
      return { ok: true };
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('change.failed'));
      return { ok: false };
    } finally { setSaving(false); }
  };

  const save = (next: Draft) => {
    const { was } = next;
    return send({
      add: next.operations.filter(name => !was.operations.includes(name)), remove: was.operations.filter(name => !next.operations.includes(name)),
      addWork: next.work.filter(kind => !was.work.includes(kind)), removeWork: was.work.filter(kind => !next.work.includes(kind)),
      ...(next.addSafe !== was.addSafe ? { addSafe: next.addSafe } : {}),
    }, next.fresh);
  };

  const toggle = (operation: PartnerOperation) => setDraft(current => current && {
    ...current,
    operations: current.operations.includes(operation)
      ? current.operations.filter(item => item !== operation && !(operation === 'evidence.submit' && item === 'bills.propose'))
      : withNeededOperations([...current.operations, operation]),
  });

  return (
    <div className="space-y-3 pt-2 border-t border-[var(--line)]">
      {fresh.length > 0 && !draft && (
        <div className="space-y-2 rounded-lg border border-[var(--brass-line)] p-3">
          <p className="text-sm font-semibold text-[var(--text)]">{t('new.title', { name: grant.clientName })}</p>
          <ul className="list-disc ps-5 text-sm text-[var(--text)]">{fresh.map(operation => <li key={operation}>{t(`op.${operation}`)}</li>)}</ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={off} className="btn-tonal min-h-11 px-4 text-sm font-bold disabled:opacity-50" onClick={() => void send({ add: fresh })}>{t('allow')}</button>
            <button type="button" disabled={off} className="btn-tonal min-h-11 px-4 text-sm disabled:opacity-50" onClick={() => void send({})}>{t('new.no')}</button>
          </div>
        </div>
      )}
      {!draft && (
        <button type="button" disabled={off} className="btn-tonal min-h-11 px-4 text-sm disabled:opacity-50"
          onClick={() => { setSaved(false); setError(''); const was = { operations: [...grant.operations], work: [...(grant.work ?? PARTNER_WORK_KINDS)], addSafe: grant.addSafe ?? false }; setDraft({ ...was, was, fresh }); }}>
          {t('change.open')}
        </button>
      )}
      {draft && (
        <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(draft); }}>
          <fieldset className="space-y-1">
            <legend className="text-sm font-semibold text-[var(--text)]">{t('may')}</legend>
            {offered.map(operation => {
              const locked = PARTNER_ALWAYS_OPERATIONS.includes(operation);
              return (
                <label key={operation} className="flex min-h-11 items-center gap-3 text-sm text-[var(--text)]">
                  <input type="checkbox" checked={locked || draft.operations.includes(operation)} disabled={locked || off} onChange={() => toggle(operation)} className="h-5 w-5 shrink-0" />
                  <span>{t(`op.${operation}`)}{(locked || fresh.includes(operation)) && <span className="text-[var(--muted)]"> ({t(locked ? 'always' : 'new.mark')})</span>}</span>
                </label>
              );
            })}
            {draft.operations.includes('drafts.prepare') && <WorkKindChoices value={draft.work} onChange={work => setDraft({ ...draft, work })} disabled={off} />}
          </fieldset>
          <label className="flex min-h-11 items-center gap-3 text-sm text-[var(--text)]">
            <input type="checkbox" checked={draft.addSafe} disabled={off} onChange={event => setDraft({ ...draft, addSafe: event.target.checked })} className="h-5 w-5 shrink-0" />
            <span>{t('safe.label')} <span className="text-[var(--muted)]">{t('safe.note')}</span></span>
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={off} className="btn-primary min-h-11 px-4 text-sm disabled:opacity-50">{t(saving ? 'change.saving' : 'change.save')}</button>
            <button type="button" disabled={off} className="btn-tonal min-h-11 px-4 text-sm" onClick={() => { setDraft(null); setError(''); }}>{t('key.cancel')}</button>
          </div>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
      {saved && <p role="status" className="text-sm text-[var(--text)]">{t('change.saved')}</p>}
    </div>
  );
}
