import React, { useEffect, useId, useRef, useState } from 'react';
import ExpandableSection from '../ui/ExpandableSection';
import { RECORD_DETAIL_FIELDS, loadRecordDetails, saveRecordDetails } from '../../lib/recordDetails';
import { suggestionsFrom } from '../../lib/inlineEdit';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import type { DetailAdapter, DetailData, DetailTarget } from '../../lib/recordDetails';
import { contactsWords } from '../../locales/areas/contacts';
import { useArea } from '../../locales/useArea';
const LABELS: Record<string, string> = { get name() { return contactsWords.t('partyModal.name'); }, get email() { return contactsWords.t('partyModal.email'); }, get phone() { return contactsWords.t('partyModal.phone'); }, get address() { return contactsWords.t('partyModal.address'); }, get notes() { return contactsWords.t('partyProfilePanel.notes'); }, get category() { return contactsWords.t('partyModal.category'); }, get description() { return contactsWords.t('recordDetailsForm.description'); }, sku: 'SKU' };
export function RecordDetailsForm({ target, adapter, onSaved }: { target: DetailTarget; adapter: DetailAdapter; onSaved?: (record: DetailData) => void }) {
  const t = useArea(contactsWords);
  const suggestionId = useId();
  useLedgerCollections('customers', 'vendors', 'projects', 'inventory');
  const records = useLedgerStore(state => state[target.kind]);
  const suggestions = (field: string) => suggestionsFrom<object>(records.filter(record => record.workspaceId === adapter.session()?.workspaceId), record => (record as Record<string, unknown>)[field]);
  const [baseline, setBaseline] = useState<DetailData>();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const active = useRef(true), busy = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const focusOrigin = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const dialog = form.current?.closest<HTMLElement>('[role="dialog"]');
    if (pending) {
      // Disabling the focused field/button can move native focus to body.
      if (document.activeElement === document.body) dialog?.focus();
      return;
    }
    const element = focusOrigin.current;
    focusOrigin.current = null;
    if (element?.isConnected && (document.activeElement === document.body || document.activeElement === dialog)) {
      if (element.hasAttribute('disabled')) dialog?.focus(); else element.focus();
    }
  }, [pending]);
  useEffect(() => {
    active.current = true; let cancelled = false;
    loadRecordDetails(adapter, target).then(record => { if (cancelled) return; setBaseline(record); setDraft(Object.fromEntries(RECORD_DETAIL_FIELDS[target.kind].map(key => [key, String(record[key] ?? '')]))); }).catch(error => { if (!cancelled) setError(error instanceof Error ? error.message : contactsWords.t('recordDetailsForm.couldNotLoadDetails')); });
    return () => { cancelled = true; active.current = false; };
  }, [adapter, target, attempt]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); if (!baseline || busy.current) return;
    focusOrigin.current = document.activeElement instanceof HTMLElement && event.currentTarget.contains(document.activeElement) ? document.activeElement : null;
    busy.current = true; setPending(true); setError(''); setSaved(false);
    try { const record = await saveRecordDetails(adapter, target, baseline, draft); if (active.current) { setBaseline(record); setDraft(Object.fromEntries(RECORD_DETAIL_FIELDS[target.kind].map(key => [key, String(record[key] ?? '')]))); setSaved(true); onSaved?.(record); } }
    catch (error) { if (active.current) setError(error instanceof Error ? error.message : t('recordDetailsForm.couldNotSaveDetails')); }
    finally { busy.current = false; if (active.current) setPending(false); }
  };
  return <form ref={form} onSubmit={submit} className="space-y-4">
    {error && <p role="alert" className="text-sm text-[var(--neg)]">{error}</p>}
    {!baseline && error && <button type="button" onClick={() => { setError(""); setAttempt(attempt + 1); }} className="min-h-11 underline">{t('recordDetailsForm.retryLoadingDetails')}</button>}
    {!baseline && !error && <p role="status">{t('recordDetailsForm.loadingRecordDetails')}</p>}
    {baseline && <>
      {RECORD_DETAIL_FIELDS[target.kind].map(key => <div key={key}><label className="block text-sm font-medium">{LABELS[key]}
        {['address', 'description', 'notes'].includes(key) ? <textarea aria-label={LABELS[key]} value={draft[key] ?? ''} disabled={pending || !adapter.session()?.writable} dir="auto" onChange={event => { setDraft({ ...draft, [key]: event.target.value }); setSaved(false); }} className="input-field mt-1 w-full min-h-24 p-3" /> : <input aria-label={LABELS[key]} list={`${suggestionId}-${key}`} type={key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text'} required={key === 'name'} value={draft[key] ?? ''} disabled={pending || !adapter.session()?.writable} dir="auto" onChange={event => { setDraft({ ...draft, [key]: event.target.value }); setSaved(false); }} className="input-field mt-1 w-full" />}
      </label>
        {!['address', 'description', 'notes'].includes(key) && <datalist id={`${suggestionId}-${key}`}>{suggestions(key).map(value => <option key={value} value={value} />)}</datalist>}
        {['address', 'description', 'notes'].includes(key) && suggestions(key).some(value => value !== draft[key]) && <ExpandableSection className="mt-1" summaryClassName="text-xs" title={t('recordDetailsForm.suggestions', { labels: LABELS[key] })}><ul>{suggestions(key).filter(value => value !== draft[key]).slice(0, 5).map(value => <li key={value}><button type="button" disabled={pending || !adapter.session()?.writable} onClick={() => { setDraft({ ...draft, [key]: value }); setSaved(false); }} className="min-h-11 text-start underline whitespace-pre-wrap"><bdi>{value}</bdi></button></li>)}</ul></ExpandableSection>}
      </div>)}
      <button type="submit" disabled={pending || !adapter.session()?.writable} className="btn-primary min-h-11 px-4">{pending ? t('partyProfilePanel.saving') : t('recordDetailsForm.saveDetails')}</button>
      {!adapter.session()?.writable && <p className="text-sm">{t('recordDetailsForm.yourWorkspaceRoleHasRead')}</p>}
      {saved && <p role="status">{t('recordDetailsForm.detailsSavedFutureUse')}</p>}
    </>}
  </form>;
}
