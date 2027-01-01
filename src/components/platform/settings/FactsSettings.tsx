/**
 * C-56: Settings → Facts — the facts kept on the books and on label values (`workspaces.factSources`,
 * PLAN §10): attribute, value, validity window and evidence, with "Declared" and "Verified" in words.
 * A declaration is a statement; the server stamps verification (src/lib/rules/factSourcesSave.ts), so
 * the browser's own stamps are never trusted. Saving replaces the target's set through
 * PUT /api/v1/workspaces/:id/facts — the fresh-read, conflict-checked flow of Settings → Tax profiles;
 * a refusal keeps the draft.
 */
import { entityFactsRows, entityFactsWords } from '../../../locales/both/entity-facts';
import { localized } from '../../../locales/config';
import { useEffect, useRef, useState } from 'react';
import { db, getIdToken } from '../../../firebase';
import { doc, getDoc } from '../../../lib/db/firestore';
import { runCommand } from '../../../lib/runCommand';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useUIStore } from '../../../stores/useUIStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { TanStackDataGrid } from '../../ui/TanStackDataGrid';
import type { ColumnDef } from '@tanstack/react-table';
import { FACT_ATTRIBUTES } from '../../../lib/rules/factSourcesSave';
import { workspaceRole } from '../../../areas/platform/domain/workspaceMembership';
import type { Evidence, Fact, FactAttribute, FactSources } from '../../../lib/rules/facts';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { screenLocale } from '../../../lib/monthTitle';

const field = 'min-h-11 w-full rounded border border-[var(--line)] bg-[var(--surface)] px-2';
const pick = 'min-h-9 rounded border border-[var(--line)] bg-[var(--surface)] px-1';
const btn = 'min-h-9 border rounded px-2';
const btnWide = 'min-h-11 border rounded px-3';

/** Attribute names in the reader's language; the raw id stays in the value column. */
const ATTRIBUTE_LABELS: Record<FactAttribute, readonly [string, string]> = {
  legalForm: [entityFactsRows['factsSettings.legalForm'].en, entityFactsRows['factsSettings.legalForm'].he],
  taxTreatment: [entityFactsRows['factsSettings.taxTreatment'].en, entityFactsRows['factsSettings.taxTreatment'].he],
  exemptStatus: [entityFactsRows['factsSettings.exemptStatus'].en, entityFactsRows['factsSettings.exemptStatus'].he],
  country: [entityFactsRows['factsSettings.country'].en, entityFactsRows['factsSettings.country'].he],
  state: [entityFactsRows['factsSettings.state'].en, entityFactsRows['factsSettings.state'].he],
  county: [entityFactsRows['factsSettings.county'].en, entityFactsRows['factsSettings.county'].he],
  city: [entityFactsRows['factsSettings.city'].en, entityFactsRows['factsSettings.city'].he],
  district: [entityFactsRows['factsSettings.district'].en, entityFactsRows['factsSettings.district'].he],
  activity: [entityFactsRows['factsSettings.activity'].en, entityFactsRows['factsSettings.activity'].he],
  productCategory: [entityFactsRows['factsSettings.productCategory'].en, entityFactsRows['factsSettings.productCategory'].he],
  accountingMethod: [entityFactsRows['factsSettings.accountingMethod'].en, entityFactsRows['factsSettings.accountingMethod'].he],
  channel: [entityFactsRows['factsSettings.channel'].en, entityFactsRows['factsSettings.channel'].he],
  paymentType: [entityFactsRows['factsSettings.paymentType'].en, entityFactsRows['factsSettings.paymentType'].he],
  payeeResidence: [entityFactsRows['factsSettings.payeeResidence'].en, entityFactsRows['factsSettings.payeeResidence'].he],
  buyerCountry: [entityFactsRows['factsSettings.buyerCountry'].en, entityFactsRows['factsSettings.buyerCountry'].he],
  buyerVatStatus: [entityFactsRows['factsSettings.buyerVatStatus'].en, entityFactsRows['factsSettings.buyerVatStatus'].he],
  supplyKind: [entityFactsRows['factsSettings.supplyKind'].en, entityFactsRows['factsSettings.supplyKind'].he],
  taxCollectedBySeller: [entityFactsRows['factsSettings.taxCollectedBySeller'].en, entityFactsRows['factsSettings.taxCollectedBySeller'].he],
  schemeCategory: [entityFactsRows['factsSettings.schemeCategory'].en, entityFactsRows['factsSettings.schemeCategory'].he],
  registration: [entityFactsRows['factsSettings.registration'].en, entityFactsRows['factsSettings.registration'].he],
};

const EVIDENCE_KINDS: ReadonlyArray<Evidence['kind']> = ['declared', 'document', 'registration', 'authority'];
const EVIDENCE_LABELS: Record<Evidence['kind'], readonly [string, string]> = {
  declared: [entityFactsRows['factsSettings.declared'].en, entityFactsRows['factsSettings.declared'].he],
  document: [entityFactsRows['factsSettings.document'].en, entityFactsRows['factsSettings.document'].he],
  registration: [entityFactsRows['factsSettings.registration'].en, entityFactsRows['factsSettings.registration'].he],
  authority: [entityFactsRows['factsSettings.authority'].en, entityFactsRows['factsSettings.authority'].he],
};

const TEXT = {
  en: {
    title: entityFactsRows['factsSettings.title'].en,
    short: entityFactsRows['factsSettings.short'].en,
    target: entityFactsRows['factsSettings.target'].en,
    attribute: entityFactsRows['factsSettings.attribute'].en,
    value: entityFactsRows['factsSettings.value'].en,
    valid: entityFactsRows['factsSettings.valid'].en,
    evidence: entityFactsRows['factsSettings.evidence'].en,
    status: entityFactsRows['factsSettings.status'].en,
    actions: entityFactsRows['factsSettings.actions'].en,
    declared: entityFactsRows['factsSettings.declared'].en,
    verified: entityFactsRows['factsSettings.verified'].en,
    verifiedLine: (by: string, at: string) => entityFactsWords.t('factsSettings.verifiedLine', { by, at }, 'en'),
    noFacts: entityFactsRows['factsSettings.noFacts'].en,
    declare: entityFactsRows['factsSettings.declare'].en,
    verify: entityFactsRows['factsSettings.verify'].en,
    markVerified: entityFactsRows['factsSettings.markVerified'].en,
    remove: entityFactsRows['factsSettings.remove'].en,
    cancel: entityFactsRows['factsSettings.cancel'].en,
    add: entityFactsRows['factsSettings.add'].en,
    valueHint: entityFactsRows['factsSettings.valueHint'].en,
    validFrom: entityFactsRows['factsSettings.validFrom'].en,
    validTo: entityFactsRows['factsSettings.validTo'].en,
    kind: entityFactsRows['factsSettings.kind'].en,
    ref: entityFactsRows['factsSettings.ref'].en,
    refHint: entityFactsRows['factsSettings.refHint'].en,
    verifyCheck: entityFactsRows['factsSettings.verifyCheck'].en,
    saving: entityFactsRows['factsSettings.saving'].en,
    saved: entityFactsRows['factsSettings.saved'].en,
    lastEdit: (who: string, when: string) => entityFactsWords.t('factsSettings.lastEdit', { who, when }, 'en'),
    conflict: entityFactsRows['factsSettings.conflict'].en,
    onlyWriters: entityFactsRows['factsSettings.onlyWriters'].en,
    emptyValue: entityFactsRows['factsSettings.emptyValue'].en,
    notDeclaredKind: entityFactsRows['factsSettings.notDeclaredKind'].en,
  },
  he: {
    title: entityFactsRows['factsSettings.title'].he,
    short: entityFactsRows['factsSettings.short'].he,
    target: entityFactsRows['factsSettings.target'].he,
    attribute: entityFactsRows['factsSettings.attribute'].he,
    value: entityFactsRows['factsSettings.value'].he,
    valid: entityFactsRows['factsSettings.valid'].he,
    evidence: entityFactsRows['factsSettings.evidence'].he,
    status: entityFactsRows['factsSettings.status'].he,
    actions: entityFactsRows['factsSettings.actions'].he,
    declared: entityFactsRows['factsSettings.declared'].he,
    verified: entityFactsRows['factsSettings.verified'].he,
    verifiedLine: (by: string, at: string) => entityFactsWords.t('factsSettings.verifiedLine', { by, at }, 'he'),
    noFacts: entityFactsRows['factsSettings.noFacts'].he,
    declare: entityFactsRows['factsSettings.declare'].he,
    verify: entityFactsRows['factsSettings.verify'].he,
    markVerified: entityFactsRows['factsSettings.markVerified'].he,
    remove: entityFactsRows['factsSettings.remove'].he,
    cancel: entityFactsRows['factsSettings.cancel'].he,
    add: entityFactsRows['factsSettings.add'].he,
    valueHint: entityFactsRows['factsSettings.valueHint'].he,
    validFrom: entityFactsRows['factsSettings.validFrom'].he,
    validTo: entityFactsRows['factsSettings.validTo'].he,
    kind: entityFactsRows['factsSettings.kind'].he,
    ref: entityFactsRows['factsSettings.ref'].he,
    refHint: entityFactsRows['factsSettings.refHint'].he,
    verifyCheck: entityFactsRows['factsSettings.verifyCheck'].he,
    saving: entityFactsRows['factsSettings.saving'].he,
    saved: entityFactsRows['factsSettings.saved'].he,
    lastEdit: (who: string, when: string) => entityFactsWords.t('factsSettings.lastEdit', { who, when }, 'he'),
    conflict: entityFactsRows['factsSettings.conflict'].he,
    onlyWriters: entityFactsRows['factsSettings.onlyWriters'].he,
    emptyValue: entityFactsRows['factsSettings.emptyValue'].he,
    notDeclaredKind: entityFactsRows['factsSettings.notDeclaredKind'].he,
  },
} as const;

type Draft = { attribute: FactAttribute; value: string; validFrom: string; validTo: string; kind: Evidence['kind']; ref: string; verify: boolean };
type FactRow = { key: string; fact: Fact; index: number };
const EMPTY_DRAFT: Draft = { attribute: 'legalForm', value: '', validFrom: '', validTo: '', kind: 'declared', ref: '', verify: false };

const storedSet = (raw?: FactSources): FactSources => ({ books: raw?.books || [], labels: { ...(raw?.labels || {}) } });
const targetFacts = (set: FactSources, target: string): Fact[] => (target === 'books' ? set.books || [] : set.labels?.[target] || []);
function withTarget(set: FactSources, target: string, facts: Fact[]): FactSources {
  const books = target === 'books' ? facts : set.books || [];
  const labels = { ...(set.labels || {}) };
  if (target !== 'books') { if (facts.length) labels[target] = facts; else delete labels[target]; }
  return { ...(books.length ? { books } : {}), ...(Object.keys(labels).length ? { labels } : {}) };
}
const verifiedStamp = (evidence?: Evidence) =>
  evidence && evidence.verifiedBy && evidence.verifiedAt && evidence.kind !== 'declared' ? evidence : null;

export default function FactsSettings() {
  const uid = useAuthStore(state => state.user?.uid), workspaceId = useAuthStore(state => state.currentWorkspaceId);
  return <ScopedFacts key={JSON.stringify([uid, workspaceId])} />;
}

function ScopedFacts() {
  const words = useArea(settingsWords);
  const workspace = useAuthStore(state => state.getCurrentWorkspace()), uid = useAuthStore(state => state.user?.uid);
  const user = useAuthStore(state => state.user);
  const language = useUIStore(state => state.language);
  const t = localized({ en: TEXT.en, he: TEXT.he }, language);
  const nodes = useLedgerStore(state => state.dimensionNodes);
  const role = useCurrentRole(), isGuest = useAuthStore(state => state.isGuest);
  const canEdit = !isGuest && (role === 'owner' || role === 'accountant');
  // The last FACT_SOURCES_SET line in the audit log names the last editor (the server writes the
  // caller's email); the same collection the Audit trail screen reads.
  const { loading: auditLoading } = useLedgerCollections('auditLogs');
  const auditLogs = useLedgerStore(state => state.auditLogs || []);

  const [target, setTarget] = useState('books');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [adding, setAdding] = useState(false), [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [verifying, setVerifying] = useState<{ index: number; kind: Evidence['kind']; ref: string } | null>(null);
  const pending = useRef(false), mounted = useRef(true);
  const addFocus = useRef<HTMLSelectElement>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => { if (adding) addFocus.current?.focus(); }, [adding]);
  const current = () => mounted.current && useAuthStore.getState().currentWorkspaceId === workspace?.id && useAuthStore.getState().user?.uid === uid;

  const set = storedSet(workspace?.factSources);
  const list = targetFacts(set, target);
  const names = new Map(nodes.map(node => [`${node.dimensionId}:${node.id}`, node.description]));
  const targets = [...new Set(['books', ...Object.keys(set.labels || {}), ...names.keys()])];
  const lastEdit = auditLogs.find(log => log.action === 'FACT_SOURCES_SET' && log.entityType === 'workspaces');
  const editorOf = (log: { uid?: string; email?: string }) =>
    log.email || (log.uid && log.uid === user?.uid ? user?.email || log.uid : log.uid) || '—';

  async function persist(nextList: Fact[], originalList: Fact[]): Promise<boolean> {
    if (!workspace || !uid) return false;
    const token = await getIdToken();
    if (!current()) return false;
    const fresh = await getDoc(doc(db, 'workspaces', workspace.id));
    if (!current()) return false;
    if (!fresh.exists()) throw new Error(words('brandingProfilesSettings.workspaceNoLongerAvailable'));
    const data = fresh.data();
    const freshRole = workspaceRole(data, uid);
    if (freshRole !== 'owner' && freshRole !== 'accountant') throw new Error(t.onlyWriters);
    const latest = storedSet(data.factSources as FactSources | undefined);
    if (JSON.stringify(targetFacts(latest, target)) !== JSON.stringify(originalList)) throw new Error(t.conflict);
    const merged = withTarget(latest, target, nextList);
    const active = useAuthStore.getState(), activeWorkspace = active.getCurrentWorkspace();
    const activeRole = activeWorkspace ? workspaceRole(activeWorkspace, uid) : undefined;
    if (active.isGuest || (activeRole !== 'owner' && activeRole !== 'accountant')) throw new Error(t.onlyWriters);
    const result = await runCommand<{ status?: string; facts?: FactSources }>({
      path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/facts`,
      method: 'PUT', body: { facts: merged }, token,
    });
    if (!current()) return false;
    if (result.status !== 'success') throw new Error(words('factsSettings.serverDidNotConfirmFacts'));
    const auth = useAuthStore.getState();
    auth.setWorkspaces(auth.workspaces.map(row => row.id === workspace.id ? { ...row, factSources: result.facts || merged } : row));
    return true;
  }

  async function run(nextList: Fact[], originalList: Fact[], savedMessage: string) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(''); setNotice('');
    try {
      if (await persist(nextList, originalList)) {
        setNotice(savedMessage); setAdding(false); setDraft(EMPTY_DRAFT); setVerifying(null);
      }
    } catch (reason) {
      if (current()) setError(reason instanceof Error ? reason.message : words('factsSettings.factsWereNotSaved'));
    } finally {
      pending.current = false; if (current()) setBusy(false);
    }
  }

  function declare() {
    if (!canEdit || busy) return;
    if (!draft.value.trim()) { setError(t.emptyValue); return; }
    // `verify` is the one field only the server understands; it ignores any verifiedBy/verifiedAt
    // the browser might send (src/lib/rules/factSourcesSave.ts).
    const evidence = draft.kind === 'declared'
      ? { kind: 'declared' as const }
      : { kind: draft.kind, ...(draft.ref.trim() ? { ref: draft.ref.trim() } : {}), ...(draft.verify ? { verify: true } : {}) };
    const fact: Fact = {
      attribute: draft.attribute, value: draft.value.trim(),
      ...(draft.validFrom ? { validFrom: draft.validFrom } : {}),
      ...(draft.validTo ? { validTo: draft.validTo } : {}),
      evidence: evidence as Evidence,
    };
    void run([...list, fact], list, t.saved);
  }

  function confirmVerify() {
    if (!verifying || busy) return;
    if (verifying.kind === 'declared') { setError(t.notDeclaredKind); return; }
    const evidence = { kind: verifying.kind, ...(verifying.ref.trim() ? { ref: verifying.ref.trim() } : {}), verify: true };
    void run(list.map((fact, index) => index === verifying!.index ? { ...fact, evidence: evidence as Evidence & { verify?: boolean } } : fact) as Fact[], list, t.saved);
  }

  const aLabel = (attribute: FactAttribute) => localized({ en: ATTRIBUTE_LABELS[attribute]?.[0] || attribute, he: ATTRIBUTE_LABELS[attribute]?.[1] || attribute }, language);
  const eLabel = (kind: Evidence['kind']) => localized({ en: EVIDENCE_LABELS[kind][0], he: EVIDENCE_LABELS[kind][1] }, language);
  const rows: FactRow[] = list.map((fact, index) => ({
    key: `${index}:${fact.attribute}|${fact.value}|${fact.validFrom || ''}|${fact.validTo || ''}`, fact, index,
  }));
  const columns: ColumnDef<FactRow, unknown>[] = [
    { id: 'attribute', header: t.attribute, cell: ({ row }) => {
      const { fact, index } = row.original;
      return <span data-testid={`fact-row-${index}`} className="block">{aLabel(fact.attribute)}<span className="block text-xs text-[var(--muted)]">{fact.attribute}</span></span>;
    } },
    { id: 'value', header: t.value, cell: ({ row }) => <bdi dir="auto">{row.original.fact.value}</bdi> },
    { id: 'valid', header: t.valid, cell: ({ row }) => {
      const { fact } = row.original;
      return <span className="text-xs whitespace-nowrap">{fact.validFrom || '…'} – {fact.validTo || '…'}</span>;
    } },
    { id: 'evidence', header: t.evidence, cell: ({ row }) => {
      const evidence = row.original.fact.evidence;
      return <span className="text-xs">{evidence
        ? <>{eLabel(evidence.kind)}{evidence.ref && <span className="block text-[var(--muted)]"><bdi dir="auto">{evidence.ref}</bdi></span>}</>
        : <span className="text-[var(--muted)]">—</span>}</span>;
    } },
    { id: 'status', header: t.status, cell: ({ row }) => {
      const { fact, index } = row.original, stamp = verifiedStamp(fact.evidence);
      return <span data-testid={`fact-status-${index}`} className="block">{stamp
        ? <span className="font-semibold text-[var(--pos)]">{t.verified}<span className="block text-xs font-normal text-[var(--muted)]">{t.verifiedLine(stamp.verifiedBy!, stamp.verifiedAt!)}</span></span>
        : <span className="text-[var(--muted)]">{t.declared}</span>}</span>;
    } },
    ...(canEdit ? [{ id: 'actions', header: t.actions, cell: ({ row }: { row: { original: FactRow } }) => {
      const { fact, index } = row.original, stamp = verifiedStamp(fact.evidence), isVerifying = verifying?.index === index;
      if (isVerifying && verifying) return (
        <span className="flex flex-wrap items-end gap-1" role="group" aria-label={t.verify}>
          <label className="text-xs">{t.kind}
            <select className={['input-field', pick].filter(Boolean).join(' ')} value={verifying.kind} disabled={busy} onChange={event => setVerifying({ ...verifying, kind: event.target.value as Evidence['kind'] })}>
              {EVIDENCE_KINDS.slice(1).map(kind => <option key={kind} value={kind}>{eLabel(kind)}</option>)}
            </select>
          </label>
          <label className="text-xs">{t.ref}
            <input className={['input-field', pick].filter(Boolean).join(' ')} value={verifying.ref} disabled={busy} maxLength={200} onChange={event => setVerifying({ ...verifying, ref: event.target.value })} />
          </label>
          <button type="button" className={btn} disabled={busy} onClick={confirmVerify}>{busy ? t.saving : t.markVerified}</button>
          <button type="button" className={btn} disabled={busy} onClick={() => { setVerifying(null); setError(''); }}>{t.cancel}</button>
        </span>
      );
      return (
        <span className="flex flex-wrap items-center gap-1">
          {!stamp && <button type="button" className={btn} disabled={busy} onClick={() => { setError(''); setVerifying({ index, kind: 'document', ref: fact.evidence?.ref || '' }); }}>{t.verify}</button>}
          <button type="button" className={btn} disabled={busy} onClick={() => void run(list.filter((_, i) => i !== index), list, t.saved)}>{t.remove}</button>
        </span>
      );
    } }] : []),
  ];

  return (
    <section aria-labelledby="facts-title" className="space-y-4 p-4">
      <div>
        <h2 id="facts-title" className="text-lg font-bold">{t.title}</h2>
        <p className="text-sm text-[var(--muted)] mt-1">{t.short}</p>
      </div>
      {lastEdit && !auditLoading && (
        <p className="text-xs text-[var(--muted)]" data-testid="facts-last-editor">
          {t.lastEdit(editorOf(lastEdit), new Date(lastEdit.timestamp).toLocaleDateString(screenLocale()))}
        </p>
      )}
      <label className="block text-sm">{t.target}
        <select className={['input-field', field].filter(Boolean).join(' ')} value={target} disabled={busy || adding || Boolean(verifying)} onChange={event => { setTarget(event.target.value); setError(''); setNotice(''); setVerifying(null); }}>
          {targets.map(key => <option key={key} value={key}>{key === 'books' ? words('factsSettings.books') : `${names.get(key) || key} (${key})`}</option>)}
        </select>
      </label>

      {list.length === 0 && <p className="text-sm text-[var(--muted)]">{t.noFacts}</p>}

      {list.length > 0 && (
        <div data-testid="facts-table">
          <TanStackDataGrid
            data={rows}
            columns={columns}
            getRowId={row => row.key}
            caption={t.title}
            rowHeaderColumn="attribute"
            enableGlobalFilter={false}
            pageSize={100}
            hidePaginationOnSinglePage
            announceRow={row => `${aLabel(row.fact.attribute)}: ${row.fact.value}`}
          />
        </div>
      )}

      {canEdit && !adding && !verifying && (
        <button type="button" className={btnWide} onClick={() => { setAdding(true); setError(''); setNotice(''); }}>{t.declare}</button>
      )}

      {canEdit && adding && (
        <form aria-label={t.declare} className="rounded border p-3 space-y-3" onSubmit={event => { event.preventDefault(); declare(); }}>
          <fieldset disabled={busy} className="space-y-3">
            <legend className="sr-only">{t.declare}</legend>
            <label className="block text-sm">{t.attribute}
              <select ref={addFocus} className={['input-field', field].filter(Boolean).join(' ')} value={draft.attribute} onChange={event => setDraft({ ...draft, attribute: event.target.value as FactAttribute })}>
                {FACT_ATTRIBUTES.map(attribute => <option key={attribute} value={attribute}>{aLabel(attribute)}</option>)}
              </select>
            </label>
            <label className="block text-sm">{t.value}
              <input className={['input-field', field].filter(Boolean).join(' ')} value={draft.value} maxLength={200} placeholder={t.valueHint} onChange={event => setDraft({ ...draft, value: event.target.value })} />
            </label>
            <div className="flex flex-wrap gap-3">
              <label className="block text-sm">{t.validFrom}<input type="date" className={['input-field', field].filter(Boolean).join(' ')} value={draft.validFrom} onChange={event => setDraft({ ...draft, validFrom: event.target.value })} /></label>
              <label className="block text-sm">{t.validTo}<input type="date" className={['input-field', field].filter(Boolean).join(' ')} value={draft.validTo} onChange={event => setDraft({ ...draft, validTo: event.target.value })} /></label>
            </div>
            <label className="block text-sm">{t.kind}
              <select className={['input-field', field].filter(Boolean).join(' ')} value={draft.kind} onChange={event => setDraft({ ...draft, kind: event.target.value as Evidence['kind'], verify: event.target.value === 'declared' ? false : draft.verify })}>
                {EVIDENCE_KINDS.map(kind => <option key={kind} value={kind}>{eLabel(kind)}</option>)}
              </select>
            </label>
            {draft.kind !== 'declared' && (
              <>
                <label className="block text-sm">{t.ref}<input className={['input-field', field].filter(Boolean).join(' ')} value={draft.ref} maxLength={200} placeholder={t.refHint} onChange={event => setDraft({ ...draft, ref: event.target.value })} /></label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.verify} onChange={event => setDraft({ ...draft, verify: event.target.checked })} />{t.verifyCheck}</label>
              </>
            )}
            <div className="flex gap-2">
              <button type="submit" className={btnWide}>{busy ? t.saving : t.add}</button>
              <button type="button" className={btnWide} disabled={busy} onClick={() => { setAdding(false); setDraft(EMPTY_DRAFT); setError(''); }}>{t.cancel}</button>
            </div>
          </fieldset>
        </form>
      )}

      {error && <p role="alert" className="text-sm text-[var(--neg)] dark:text-[var(--neg)]">{error}</p>}
      <p role="status" className="text-sm">{notice}</p>
    </section>
  );
}
