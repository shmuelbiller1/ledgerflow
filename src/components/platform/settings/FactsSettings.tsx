/**
 * C-56: Settings → Facts — the facts kept on the books and on label values
 * (`workspaces.factSources`, PLAN §10), shown as what a person can read: each fact's attribute,
 * value, validity window and evidence, with "Declared" and "Verified" stated in words — never a
 * field hidden in JSON. Owners and accountants declare new facts and mark a fact verified with a
 * reference; the server stamps who verified it and when (src/lib/rules/factSourcesSave.ts), so the
 * browser's own stamps are never trusted. Rules can require verified facts, so a declaration here
 * never by itself creates a legal status.
 *
 * Saving replaces the whole set through PUT /api/v1/workspaces/:id/facts, the same fresh-read,
 * conflict-checked flow as Settings → Tax profiles: the other targets are kept as they are now, a
 * concurrent edit to this target is refused instead of overwritten, and a refusal keeps the draft.
 */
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
import type { Evidence, Fact, FactAttribute, FactSources } from '../../../lib/rules/facts';

const field = 'min-h-11 w-full rounded border border-[var(--line)] bg-[var(--surface)] px-2';

/** Attribute names in the reader's language; the raw id stays in the value column. */
const ATTRIBUTE_LABELS: Record<FactAttribute, { en: string; he: string }> = {
  legalForm: { en: 'Legal form', he: 'סוג ישות' },
  taxTreatment: { en: 'Tax treatment', he: 'מעמד מס' },
  exemptStatus: { en: 'Exempt status', he: 'סטטוס פטור' },
  country: { en: 'Country', he: 'מדינה' },
  state: { en: 'State / region', he: 'אזור / מדינה' },
  county: { en: 'County', he: 'מחוז' },
  city: { en: 'City', he: 'עיר' },
  district: { en: 'District', he: 'רובע' },
  activity: { en: 'Activity', he: 'פעילות' },
  productCategory: { en: 'Product category', he: 'מוצר' },
  accountingMethod: { en: 'Accounting method', he: 'שיטת חשבונאות' },
  channel: { en: 'Sales channel', he: 'ערוץ מכירה' },
  paymentType: { en: 'Payment type', he: 'סוג תשלום' },
  payeeResidence: { en: 'Payee residence', he: 'תושבות נמען' },
  buyerCountry: { en: 'Buyer country', he: 'ארץ קונה' },
  buyerVatStatus: { en: 'Buyer VAT status', he: 'סטטוס מע"מ של קונה' },
  supplyKind: { en: 'Supply kind', he: 'סוג אספקה' },
  taxCollectedBySeller: { en: 'Tax collected by seller', he: 'מס שנגבה במוכר' },
  schemeCategory: { en: 'Scheme category', he: 'מדרגת הסדר' },
  registration: { en: 'Registration', he: 'רישום' },
};

const EVIDENCE_KINDS: ReadonlyArray<Evidence['kind']> = ['declared', 'document', 'registration', 'authority'];
const EVIDENCE_LABELS: Record<Evidence['kind'], { en: string; he: string }> = {
  declared: { en: 'Declared', he: 'הצהרה' },
  document: { en: 'Document', he: 'מסמך' },
  registration: { en: 'Registration', he: 'רישום' },
  authority: { en: 'Authority letter', he: 'מכתב רשות' },
};

const TEXT = {
  en: {
    title: 'Facts',
    intro: 'What is true about the books and about each label value: legal form, place, registrations and the other attributes the rules read. A fact you declare is a statement; it becomes verified only when someone checks evidence and the server records who checked it and when. Rules that require a verified fact will not accept a declaration.',
    target: 'Target',
    attribute: 'Attribute',
    value: 'Value',
    valid: 'Valid',
    evidence: 'Evidence',
    status: 'Status',
    actions: 'Actions',
    declared: 'Declared',
    verified: 'Verified',
    verifiedLine: (by: string, at: string) => `Checked by ${by} on ${at}`,
    noFacts: 'No facts on this target yet.',
    declare: 'Declare fact',
    verify: 'Verify…',
    markVerified: 'Mark verified',
    remove: 'Remove',
    cancel: 'Cancel',
    add: 'Add fact',
    attributeLabel: 'Attribute',
    valueLabel: 'Value',
    valueHint: 'What is true, e.g. llc, accrual, US, IL…',
    validFrom: 'Valid from',
    validTo: 'Valid to',
    kind: 'Evidence kind',
    ref: 'Evidence reference',
    refHint: 'A document id, a registration number or a letter’s reference',
    verifyCheck: 'I checked this evidence — record me as the verifier',
    saving: 'Saving…',
    saved: 'Facts saved.',
    lastEdit: (who: string, when: string) => `Last saved by ${who} on ${when}`,
    conflict: 'These facts changed while you were editing. Your draft is retained; review the newer version before saving.',
    onlyWriters: 'Only owners and accountants can change facts.',
    emptyValue: 'Enter what is true before adding the fact.',
    notDeclaredKind: 'A declared fact cannot be verified — choose a document, a registration or an authority letter.',
  },
  he: {
    title: 'עובדות',
    intro: 'מה נכון על הספרים ועל כל ערך תווית: סוג ישות, מקום, רישומים ושאר השדות שהכללים קוראים. עובדה שאתם מצהירים היא הצהרה; היא הופכת למאומתת רק כשמישהו בודק ראיה והשרת רושם מי בדק ומתי. כלל שדורש עובדה מאומתת לא יקבל הצהרה.',
    target: 'יעד',
    attribute: 'שדה',
    value: 'ערך',
    valid: 'בתוקף',
    evidence: 'ראיה',
    status: 'סטטוס',
    actions: 'פעולות',
    declared: 'הצהרה',
    verified: 'מאומתת',
    verifiedLine: (by: string, at: string) => `נבדק על ידי ${by} בתאריך ${at}`,
    noFacts: 'אין עובדות עדיין ביעד הזה.',
    declare: 'הצהרת עובדה',
    verify: 'אימות…',
    markVerified: 'סמן כמאומתת',
    remove: 'הסר',
    cancel: 'ביטול',
    add: 'הוסף עובדה',
    attributeLabel: 'שדה',
    valueLabel: 'ערך',
    valueHint: 'מה נכון, למשל llc, accrual, US, IL…',
    validFrom: 'בתוקף מ',
    validTo: 'בתוקף עד',
    kind: 'סוג ראיה',
    ref: 'הפניית ראיה',
    refHint: 'מזהה מסמך, מספר רישום או הפניית מכתב',
    verifyCheck: 'בדקתי את הראיה — רשמו אותי כמאמת',
    saving: 'שומר…',
    saved: 'העובדות נשמרו.',
    lastEdit: (who: string, when: string) => `נשמר לאחרונה על ידי ${who} בתאריך ${when}`,
    conflict: 'עובדות אלו השתנו תוך כדי העריכה. הטיוטה נשמרה; בדקו את הגרסה החדשה לפני השמירה.',
    onlyWriters: 'רק בעלים ורואי חשבון יכולים לשנות עובדות.',
    emptyValue: 'הזינו מה נכון לפני הוספת העובדה.',
    notDeclaredKind: 'עובדת הצהרה לא יכולה להיות מאומתת — בחרו מסמך, רישום או מכתב רשות.',
  },
} as const;

type Draft = { attribute: FactAttribute; value: string; validFrom: string; validTo: string; kind: Evidence['kind']; ref: string; verify: boolean };

/** One fact as the shared list draws it: the index keeps the testids and actions tied to the row. */
type FactRow = { key: string; fact: Fact; index: number };

const EMPTY_DRAFT: Draft = { attribute: 'legalForm', value: '', validFrom: '', validTo: '', kind: 'declared', ref: '', verify: false };

/** The stored set without anything the browser must not echo back (the server rejects unknown parts). */
function storedSet(raw: FactSources | undefined): FactSources {
  return { books: raw?.books || [], labels: { ...(raw?.labels || {}) } };
}

function targetFacts(set: FactSources, target: string): Fact[] {
  return target === 'books' ? set.books || [] : set.labels?.[target] || [];
}

function withTarget(set: FactSources, target: string, facts: Fact[]): FactSources {
  const books = target === 'books' ? facts : set.books || [];
  const labels = { ...(set.labels || {}) };
  if (target !== 'books') {
    if (facts.length) labels[target] = facts;
    else delete labels[target];
  }
  return { ...(books.length ? { books } : {}), ...(Object.keys(labels).length ? { labels } : {}) };
}

export default function FactsSettings() {
  const uid = useAuthStore(state => state.user?.uid), workspaceId = useAuthStore(state => state.currentWorkspaceId);
  return <ScopedFacts key={JSON.stringify([uid, workspaceId])} />;
}

function ScopedFacts() {
  const workspace = useAuthStore(state => state.getCurrentWorkspace()), uid = useAuthStore(state => state.user?.uid);
  const user = useAuthStore(state => state.user);
  const language = useUIStore(state => state.language);
  const nodes = useLedgerStore(state => state.dimensionNodes);
  const role = useCurrentRole(), isGuest = useAuthStore(state => state.isGuest);
  const canEdit = !isGuest && (role === 'owner' || role === 'accountant');
  const t = TEXT[language === 'he' ? 'he' : 'en'];
  // The last FACT_SOURCES_SET line in the workspace's audit log names the last editor (the server
  // writes it with the caller's email); the same collection the Audit trail screen reads.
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
    if (!fresh.exists()) throw new Error('This workspace is no longer available.');
    const data = fresh.data();
    const currentRole = data.uid === uid ? 'owner' : data.roles?.[uid];
    if (currentRole !== 'owner' && currentRole !== 'accountant') throw new Error(t.onlyWriters);
    const latest = storedSet(data.factSources as FactSources | undefined);
    if (JSON.stringify(targetFacts(latest, target)) !== JSON.stringify(originalList)) throw new Error(t.conflict);
    const merged = withTarget(latest, target, nextList);
    const active = useAuthStore.getState(), activeWorkspace = active.getCurrentWorkspace();
    const activeRole = activeWorkspace?.uid === uid ? 'owner' : activeWorkspace?.roles?.[uid];
    if (active.isGuest || (activeRole !== 'owner' && activeRole !== 'accountant')) throw new Error(t.onlyWriters);
    const result = await runCommand<{ status?: string; facts?: FactSources }>({
      path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/facts`,
      method: 'PUT',
      body: { facts: merged },
      token,
    });
    if (!current()) return false;
    if (result.status !== 'success') throw new Error('The server did not confirm the facts. Reload to check the saved state.');
    const saved = result.facts || merged;
    const auth = useAuthStore.getState();
    auth.setWorkspaces(auth.workspaces.map(row => row.id === workspace.id ? { ...row, factSources: saved } : row));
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
      if (current()) setError(reason instanceof Error ? reason.message : 'The facts were not saved.');
    } finally {
      pending.current = false; if (current()) setBusy(false);
    }
  }

  function declare() {
    if (!canEdit || busy) return;
    if (!draft.value.trim()) { setError(t.emptyValue); return; }
    const fact: Fact = {
      attribute: draft.attribute,
      value: draft.value.trim(),
      ...(draft.validFrom ? { validFrom: draft.validFrom } : {}),
      ...(draft.validTo ? { validTo: draft.validTo } : {}),
      // `verify` is the one field only the server understands: it asks for the stamp, and the
      // server ignores any verifiedBy/verifiedAt the browser might send (src/lib/rules/factSourcesSave.ts)
      evidence: (draft.kind === 'declared'
        ? { kind: 'declared' as const }
        : { kind: draft.kind, ...(draft.ref.trim() ? { ref: draft.ref.trim() } : {}), ...(draft.verify ? { verify: true } : {}) }) as Evidence,
    };
    void run([...list, fact], list, t.saved);
  }

  function confirmVerify() {
    if (!verifying || busy) return;
    if (verifying.kind === 'declared') { setError(t.notDeclaredKind); return; }
    const original = list;
    const next = list.map((fact, index) => index === verifying.index
      ? { ...fact, evidence: { kind: verifying.kind, ...(verifying.ref.trim() ? { ref: verifying.ref.trim() } : {}), verify: true } as Evidence & { verify?: boolean } }
      : fact);
    void run(next as Fact[], original, t.saved);
  }

  const day = (value?: string) => value || '';
  const attributeLabel = (attribute: FactAttribute) => ATTRIBUTE_LABELS[attribute]?.[language === 'he' ? 'he' : 'en'] || attribute;
  const rows: FactRow[] = list.map((fact, index) => ({
    key: `${index}:${fact.attribute}|${fact.value}|${fact.validFrom || ''}|${fact.validTo || ''}`,
    fact,
    index,
  }));
  const columns: ColumnDef<FactRow, unknown>[] = [
    { id: 'attribute', header: t.attribute, cell: ({ row }) => {
      const { fact, index } = row.original;
      return <span data-testid={`fact-row-${index}`} className="block">{attributeLabel(fact.attribute)}<span className="block text-xs text-[var(--muted)]">{fact.attribute}</span></span>;
    } },
    { id: 'value', header: t.value, cell: ({ row }) => <bdi dir="auto">{row.original.fact.value}</bdi> },
    { id: 'valid', header: t.valid, cell: ({ row }) => {
      const { fact } = row.original;
      return <span className="text-xs whitespace-nowrap">{day(fact.validFrom) || '…'} – {day(fact.validTo) || '…'}</span>;
    } },
    { id: 'evidence', header: t.evidence, cell: ({ row }) => {
      const evidence = row.original.fact.evidence;
      return <span className="text-xs">{evidence
        ? <>{EVIDENCE_LABELS[evidence.kind][language === 'he' ? 'he' : 'en']}{evidence.ref && <span className="block text-[var(--muted)]"><bdi dir="auto">{evidence.ref}</bdi></span>}</>
        : <span className="text-[var(--muted)]">—</span>}</span>;
    } },
    { id: 'status', header: t.status, cell: ({ row }) => {
      const { fact, index } = row.original;
      const evidence = fact.evidence;
      const verified = Boolean(evidence && evidence.verifiedBy && evidence.verifiedAt && evidence.kind !== 'declared');
      return <span data-testid={`fact-status-${index}`} className="block">{verified
        ? <span className="font-semibold text-emerald-700 dark:text-emerald-300">{t.verified}<span className="block text-xs font-normal text-[var(--muted)]">{t.verifiedLine(evidence!.verifiedBy!, evidence!.verifiedAt!)}</span></span>
        : <span className="text-[var(--muted)]">{t.declared}</span>}</span>;
    } },
    ...(canEdit ? [{ id: 'actions', header: t.actions, cell: ({ row }: { row: { original: FactRow } }) => {
      const { fact, index } = row.original;
      const evidence = fact.evidence;
      const verified = Boolean(evidence && evidence.verifiedBy && evidence.verifiedAt && evidence.kind !== 'declared');
      const isVerifying = verifying?.index === index;
      return (
        <span className="flex flex-wrap items-center gap-1">
          {!isVerifying && !verified && (
            <button type="button" className="min-h-9 border rounded px-2" disabled={busy} onClick={() => { setError(''); setVerifying({ index, kind: 'document', ref: evidence?.ref || '' }); }}>{t.verify}</button>
          )}
          {!isVerifying && (
            <button type="button" className="min-h-9 border rounded px-2" disabled={busy} onClick={() => void run(list.filter((_, i) => i !== index), list, t.saved)}>{t.remove}</button>
          )}
          {isVerifying && verifying && (
            <span className="flex flex-wrap items-end gap-1" role="group" aria-label={t.verify}>
              <label className="text-xs">{t.kind}
                <select className="min-h-9 rounded border border-[var(--line)] bg-[var(--surface)] px-1" value={verifying.kind} disabled={busy} onChange={event => setVerifying({ ...verifying, kind: event.target.value as Evidence['kind'] })}>
                  {EVIDENCE_KINDS.filter(kind => kind !== 'declared').map(kind => <option key={kind} value={kind}>{EVIDENCE_LABELS[kind][language === 'he' ? 'he' : 'en']}</option>)}
                </select>
              </label>
              <label className="text-xs">{t.ref}
                <input className="min-h-9 rounded border border-[var(--line)] bg-[var(--surface)] px-1" value={verifying.ref} disabled={busy} maxLength={200} onChange={event => setVerifying({ ...verifying, ref: event.target.value })} />
              </label>
              <button type="button" className="min-h-9 border rounded px-2" disabled={busy} onClick={confirmVerify}>{busy ? t.saving : t.markVerified}</button>
              <button type="button" className="min-h-9 border rounded px-2" disabled={busy} onClick={() => { setVerifying(null); setError(''); }}>{t.cancel}</button>
            </span>
          )}
        </span>
      );
    } }] : []),
  ];

  return (
    <section aria-labelledby="facts-title" className="space-y-4 p-4">
      <div>
        <h2 id="facts-title" className="text-lg font-bold">{t.title}</h2>
        <p className="text-sm text-[var(--muted)] mt-1">{t.intro}</p>
      </div>
      {lastEdit && !auditLoading && (
        <p className="text-xs text-[var(--muted)]" data-testid="facts-last-editor">
          {t.lastEdit(editorOf(lastEdit), new Date(lastEdit.timestamp).toLocaleDateString())}
        </p>
      )}
      <label className="block text-sm">{t.target}
        <select className={field} value={target} disabled={busy || adding || Boolean(verifying)} onChange={event => { setTarget(event.target.value); setError(''); setNotice(''); setVerifying(null); }}>
          {targets.map(key => <option key={key} value={key}>{key === 'books' ? 'The books' : `${names.get(key) || key} (${key})`}</option>)}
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
            announceRow={row => `${attributeLabel(row.fact.attribute)}: ${row.fact.value}`}
          />
        </div>
      )}

      {canEdit && !adding && !verifying && (
        <button type="button" className="min-h-11 border rounded px-3" onClick={() => { setAdding(true); setError(''); setNotice(''); }}>{t.declare}</button>
      )}

      {canEdit && adding && (
        <form aria-label={t.declare} className="rounded border p-3 space-y-3" onSubmit={event => { event.preventDefault(); declare(); }}>
          <fieldset disabled={busy} className="space-y-3">
            <legend className="sr-only">{t.declare}</legend>
            <label className="block text-sm">{t.attributeLabel}
              <select ref={addFocus} className={field} value={draft.attribute} onChange={event => setDraft({ ...draft, attribute: event.target.value as FactAttribute })}>
                {FACT_ATTRIBUTES.map(attribute => <option key={attribute} value={attribute}>{ATTRIBUTE_LABELS[attribute][language === 'he' ? 'he' : 'en']}</option>)}
              </select>
            </label>
            <label className="block text-sm">{t.valueLabel}
              <input className={field} value={draft.value} maxLength={200} placeholder={t.valueHint} onChange={event => setDraft({ ...draft, value: event.target.value })} />
            </label>
            <div className="flex flex-wrap gap-3">
              <label className="block text-sm">{t.validFrom}<input type="date" className={field} value={draft.validFrom} onChange={event => setDraft({ ...draft, validFrom: event.target.value })} /></label>
              <label className="block text-sm">{t.validTo}<input type="date" className={field} value={draft.validTo} onChange={event => setDraft({ ...draft, validTo: event.target.value })} /></label>
            </div>
            <label className="block text-sm">{t.kind}
              <select className={field} value={draft.kind} onChange={event => setDraft({ ...draft, kind: event.target.value as Evidence['kind'], verify: event.target.value === 'declared' ? false : draft.verify })}>
                {EVIDENCE_KINDS.map(kind => <option key={kind} value={kind}>{EVIDENCE_LABELS[kind][language === 'he' ? 'he' : 'en']}</option>)}
              </select>
            </label>
            {draft.kind !== 'declared' && (
              <>
                <label className="block text-sm">{t.ref}<input className={field} value={draft.ref} maxLength={200} placeholder={t.refHint} onChange={event => setDraft({ ...draft, ref: event.target.value })} /></label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.verify} onChange={event => setDraft({ ...draft, verify: event.target.checked })} />{t.verifyCheck}</label>
              </>
            )}
            <div className="flex gap-2">
              <button type="submit" className="min-h-11 border rounded px-3">{busy ? t.saving : t.add}</button>
              <button type="button" className="min-h-11 border rounded px-3" disabled={busy} onClick={() => { setAdding(false); setDraft(EMPTY_DRAFT); setError(''); }}>{t.cancel}</button>
            </div>
          </fieldset>
        </form>
      )}

      {error && <p role="alert" className="text-sm text-rose-600 dark:text-rose-300">{error}</p>}
      <p role="status" className="text-sm">{notice}</p>
    </section>
  );
}
