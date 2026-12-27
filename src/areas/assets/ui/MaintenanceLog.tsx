import React, { useRef, useState } from 'react';
import ExpandableSection from '../../../components/ui/ExpandableSection';
import { toast } from 'sonner';
import type { FixedAsset } from '../../../types';
import { useEntityOperations } from '../../../hooks/useEntityOperations';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { formatDate, formatCurrency, getLocalDateISO, readAmountCents } from '../../../lib/utils';
import { currencyDigits } from '../../../lib/currencyMinorUnits';
import { MAX_MAINTENANCE, maintenanceCost, maintenanceProblem, withEntry } from '../domain/assetMaintenance';
import { inlineRecordAdapter } from '../../../lib/inlineRecordAdapter';
import AttachmentsPanel from '../../../components/common/AttachmentsPanel';
import { assetsWords } from '../../../locales/areas/assets';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';

const field = 'min-h-11 max-w-full px-2 py-1 text-xs border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]';
const emptyDraft = () => ({ date: getLocalDateISO(), description: '', cost: '', by: '', nextDue: '' });

/** Costs are notes only. Saves use the existing asset update; refused drafts stay for retry. */
function ScopedMaintenanceLog({ asset, currency }: { asset: FixedAsset; currency: string }) {
  const t = useArea(assetsWords);
  const { updateEntity } = useEntityOperations();
  useLedgerCollections('assets');
  const role = useCurrentRole();
  const canChange = ['owner', 'accountant', 'bookkeeper'].includes(role);
  const log = asset.maintenance || [];
  const [draft, setDraft] = useState(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [open, setOpen] = useState(false);
  const pending = useRef(false);
  const [scope] = useState(() => inlineRecordAdapter.session());
  const sameScope = (requireWritable = true) => {
    const current = inlineRecordAdapter.session();
    return Boolean(current && (!requireWritable || current.writable) && current.uid === scope?.uid && current.workspaceId === scope?.workspaceId && current.workspaceId === asset.workspaceId);
  };
  // MU-01: the cost is in the books' currency's minor units (whole yen, three-decimal dinars)
  const digits = currencyDigits(currency);
  const costCents = draft.cost.trim() ? (readAmountCents(draft.cost.trim().replace(',', '.'), { currency }) ?? Number.NaN) : undefined;
  const invalidCost = draft.cost.trim() && !new RegExp(digits ? `^\\d+(?:[.,]\\d{1,${digits}})?$` : '^\\d+$').test(draft.cost.trim());
  const problem = invalidCost ? (digits ? t('maintenanceLog.enterCostMostDecimalPlaces', { digits }) : t('maintenanceLog.enterCostWholeUnits')) : maintenanceProblem({
    date: draft.date, description: draft.description, costCents, nextDue: draft.nextDue || undefined, by: draft.by,
  });
  const atLimit = log.length >= MAX_MAINTENANCE;

  const save = async (maintenance: FixedAsset['maintenance'], extra: Partial<FixedAsset>, message: string): Promise<boolean> => {
    if (pending.current || !canChange || !sameScope()) return false;
    pending.current = true;
    setBusy(true); setError('');
    try {
      await updateEntity('assets', asset.id, { maintenance, ...extra });
      if (!sameScope()) return false;
      // Patch only confirmed metadata; keep newer financial fields and unrelated records intact.
      useLedgerStore.setState(state => ({ assets: state.assets.map(record =>
        record.id === asset.id && record.workspaceId === asset.workspaceId ? { ...record, maintenance, ...extra } : record) }));
      toast.success(message);
      return true;
    } catch (err) {
      if (sameScope()) {
        let message = err instanceof Error ? err.message : String(err);
        // The shared database error handler wraps the useful message in an auth-context JSON blob.
        try { const details = JSON.parse(message) as { error?: string }; message = details.error || message; } catch { /* already plain text */ }
        setError(t('maintenanceLog.notSaved', { message }));
      }
      return false;
    } finally {
      pending.current = false;
      // Busy is not sensitive metadata: release it even if this same user has lost write permission.
      if (sameScope(false)) setBusy(false);
    }
  };
  const add = async () => {
    if (problem || atLimit || pending.current || !canChange || !sameScope()) return;
    const entry = {
      id: globalThis.crypto.randomUUID(), date: draft.date, description: draft.description.trim(),
      ...(costCents !== undefined ? { costCents } : {}), ...(draft.by.trim() ? { by: draft.by.trim() } : {}),
    };
    if (await save(withEntry(log, entry), draft.nextDue ? { nextServiceDue: draft.nextDue } : {}, t('maintenanceLog.maintenanceNoted', { name: asset.name }))) {
      setDraft(emptyDraft());
    }
  };

  return (
    <ExpandableSection
      open={open}
      onOpenChange={setOpen}
      className="text-xs font-normal text-[var(--muted)] [overflow-wrap:anywhere]"
      title={<>{t(log.length ? 'maintenanceLog.maintenanceLogAll' : 'maintenanceLog.maintenanceLog', { count: log.length, amount: formatCurrency(maintenanceCost(log), currency) })}<span className="sr-only"> {t('fixedAssetsView.of', { name: asset.name })}</span></>}
    >
      <ol className="mt-1 space-y-1">
        {log.map(entry => (
          <li key={entry.id} className="flex flex-wrap items-center gap-2">
            <span className="font-mono">{formatDate(entry.date)}</span><bdi className="text-[var(--text)]">{entry.description}</bdi>
            {entry.by && <span>{fillNodes(t('maintenanceLog.by'), { by: <bdi>{entry.by}</bdi> })}</span>}
            {entry.costCents !== undefined && <bdi className="font-mono" dir="ltr">{formatCurrency(entry.costCents, currency)}</bdi>}
            {canChange && (
              <button type="button" disabled={busy} aria-busy={busy} onClick={() => void save(log.filter(item => item.id !== entry.id), {}, t('maintenanceLog.maintenanceEntryRemovedFrom', { name: asset.name }))} className="btn-danger min-h-11 px-2 text-xs link-affordance">
                {busy ? t('maintenanceLog.saving') : t('maintenanceLog.remove')}<span className="sr-only link-affordance"> {t('fixedAssetsView.on', { description: entry.description, date: formatDate(entry.date) })}</span>
              </button>
            )}
          </li>
        ))}
      </ol>
      {error && <p role="alert" className="text-[var(--neg)]">{error} {t('maintenanceLog.yourDraftKeptRetryWhen')}</p>}
      {canChange && asset.status !== 'disposed' && (
        <fieldset disabled={busy} className="mt-1 min-w-0 flex flex-wrap items-end gap-2">
          <legend className="sr-only">{t('maintenanceLog.noteServiceRepairInspection', { name: asset.name })}</legend>
          <input type="date" aria-label={t('maintenanceLog.dayDone')} value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
          <input aria-label={t('maintenanceLog.whatWasDone')} placeholder={t('maintenanceLog.whatWasDone')} maxLength={300} value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
          <input aria-label={t('maintenanceLog.by2')} placeholder={t('maintenanceLog.optional')} maxLength={120} value={draft.by} onChange={event => setDraft({ ...draft, by: event.target.value })} className={`input-field ${field} w-28`} />
          <span className="inline-flex items-center gap-1"><input inputMode="decimal" aria-label={t('fixedAssetsView.cost')} placeholder={t('maintenanceLog.costOptional')} value={draft.cost} onChange={event => setDraft({ ...draft, cost: event.target.value })} className={`input-field ${field} w-24 text-right`} /><span className="text-xs text-[var(--muted)]">{currency}</span></span>
          <label className="flex flex-col">{t('assetInlineDetails.nextService')}<input type="date" value={draft.nextDue} onChange={event => setDraft({ ...draft, nextDue: event.target.value })} className={['input-field', field].filter(Boolean).join(' ')} /></label>
          <button type="button" disabled={busy || Boolean(problem) || atLimit} aria-busy={busy} onClick={() => void add()} className="btn-primary min-h-11 px-3">{busy ? t('maintenanceLog.saving') : t('maintenanceLog.note')}</button>
          {draft.description && problem && <span role="status" className="text-[var(--warn)] dark:text-[var(--warn)]">{problem}</span>}
          {atLimit && <p role="status">{t('maintenanceLog.logHasEntriesRemoveOne', { maxMaintenance: MAX_MAINTENANCE })}</p>}
          <span className="basis-full">{t('maintenanceLog.costHereNoteServicesBill')}</span>
        </fieldset>
      )}
      {open && <AttachmentsPanel className="[&_label]:relative [&_label]:inline-flex [&_label]:min-h-11 [&_label]:items-center [&_label:focus-within]:outline-2 [&_label:focus-within]:outline-offset-2 [&_label:focus-within]:outline-[var(--focus)] [&_input[type=file]]:left-0" target={{ collection: 'assets', id: asset.id, label: t('maintenanceLog.assetMaintenance', { name: asset.name }), scope: t('maintenanceLog.assetMaintenance2') }} />}
    </ExpandableSection>
  );
}

/** Changing workspace/user/asset unmounts the old draft and isolates late save responses. */
export function MaintenanceLog(props: { asset: FixedAsset; currency: string }) {
  const workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const uid = useAuthStore(state => state.user?.uid);
  return <ScopedMaintenanceLog key={`${uid}:${workspaceId}:${props.asset.id}`} {...props} />;
}
