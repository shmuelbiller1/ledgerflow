import { entityFactsRows, entityFactsWords } from '../../../locales/both/entity-facts';
import { getIdToken } from '../../../firebase';
import { useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { db } from '../../../firebase';
import { doc, getDoc } from '../../../lib/db/firestore';
import {
  entityProfilesProblem, entityProfilesRevision, MAX_TOTAL_LOGO_BYTES, TAX_ID_KINDS, TAX_ID_KIND_LABELS,
  type EntityProfile, type EntityProfiles, type EntityTaxId, type TaxIdKind,
} from '../../../lib/entityProfiles';
import { MAX_LOGO_BYTES } from '../../../lib/brandingConstants';
import { useUIStore } from '../../../stores/useUIStore';
import { runCommand, ServerCommandError } from '../../../lib/runCommand';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { serverAnswer } from '../../../locales/serverAnswer';
import { localized } from '../../../locales/config';
import { workspaceRole } from '../../../areas/platform/domain/workspaceMembership';

const field = 'min-h-11 w-full rounded border border-[var(--line)] bg-[var(--surface)] px-2';

/** Every word on the screen as an [English, Hebrew] pair (C-99: both languages must carry the page). */
const TEXT = {
  title: [entityFactsRows['entityProfileSettings.title'].en, entityFactsRows['entityProfileSettings.title'].he],
  short: [entityFactsRows['entityProfileSettings.short'].en, entityFactsRows['entityProfileSettings.short'].he],
  entity: [entityFactsRows['entityProfileSettings.entity'].en, entityFactsRows['entityProfileSettings.entity'].he],
  theBooks: [entityFactsRows['entityProfileSettings.theBooks'].en, entityFactsRows['entityProfileSettings.theBooks'].he],
  parent: [entityFactsRows['entityProfileSettings.parent'].en, entityFactsRows['entityProfileSettings.parent'].he],
  noParent: [entityFactsRows['entityProfileSettings.noParent'].en, entityFactsRows['entityProfileSettings.noParent'].he],
  parentWorkspaceId: [entityFactsRows['entityProfileSettings.parentWorkspaceId'].en, entityFactsRows['entityProfileSettings.parentWorkspaceId'].he],
  parentWorkspaceHint: [entityFactsRows['entityProfileSettings.parentWorkspaceHint'].en, entityFactsRows['entityProfileSettings.parentWorkspaceHint'].he],
  legalName: [entityFactsRows['entityProfileSettings.legalName'].en, entityFactsRows['entityProfileSettings.legalName'].he],
  taxIds: [entityFactsRows['entityProfileSettings.taxIds'].en, entityFactsRows['entityProfileSettings.taxIds'].he],
  address: [entityFactsRows['entityProfileSettings.address'].en, entityFactsRows['entityProfileSettings.address'].he],
  logo: [entityFactsRows['entityProfileSettings.logo'].en, entityFactsRows['entityProfileSettings.logo'].he],
  notSet: [entityFactsRows['entityProfileSettings.notSet'].en, entityFactsRows['entityProfileSettings.notSet'].he],
  edit: [entityFactsRows['entityProfileSettings.edit'].en, entityFactsRows['entityProfileSettings.edit'].he],
  formHint: [entityFactsWords.t('entityProfileSettings.formHint', { value: MAX_TOTAL_LOGO_BYTES / 1024 }, 'en'), entityFactsWords.t('entityProfileSettings.formHint', { value: MAX_TOTAL_LOGO_BYTES / 1024 }, 'he')],
  legalNameLabel: [entityFactsRows['entityProfileSettings.legalNameLabel'].en, entityFactsRows['entityProfileSettings.legalNameLabel'].he],
  legalNameHint: [entityFactsRows['entityProfileSettings.legalNameHint'].en, entityFactsRows['entityProfileSettings.legalNameHint'].he],
  country: [entityFactsRows['entityProfileSettings.country'].en, entityFactsRows['entityProfileSettings.country'].he],
  kind: [entityFactsRows['entityProfileSettings.kind'].en, entityFactsRows['entityProfileSettings.kind'].he],
  value: [entityFactsRows['entityProfileSettings.value'].en, entityFactsRows['entityProfileSettings.value'].he],
  addTaxId: [entityFactsRows['entityProfileSettings.addTaxId'].en, entityFactsRows['entityProfileSettings.addTaxId'].he],
  remove: [entityFactsRows['entityProfileSettings.remove'].en, entityFactsRows['entityProfileSettings.remove'].he],
  addressLegend: [entityFactsRows['entityProfileSettings.addressLegend'].en, entityFactsRows['entityProfileSettings.addressLegend'].he],
  line1: [entityFactsRows['entityProfileSettings.line1'].en, entityFactsRows['entityProfileSettings.line1'].he],
  line2: [entityFactsRows['entityProfileSettings.line2'].en, entityFactsRows['entityProfileSettings.line2'].he],
  city: [entityFactsRows['entityProfileSettings.city'].en, entityFactsRows['entityProfileSettings.city'].he],
  region: [entityFactsRows['entityProfileSettings.region'].en, entityFactsRows['entityProfileSettings.region'].he],
  postal: [entityFactsRows['entityProfileSettings.postal'].en, entityFactsRows['entityProfileSettings.postal'].he],
  countryAddress: [entityFactsRows['entityProfileSettings.countryAddress'].en, entityFactsRows['entityProfileSettings.countryAddress'].he],
  logoLegend: [entityFactsRows['entityProfileSettings.logoLegend'].en, entityFactsRows['entityProfileSettings.logoLegend'].he],
  removeLogo: [entityFactsRows['entityProfileSettings.removeLogo'].en, entityFactsRows['entityProfileSettings.removeLogo'].he],
  save: [entityFactsRows['entityProfileSettings.save'].en, entityFactsRows['entityProfileSettings.save'].he],
  saving: [entityFactsRows['entityProfileSettings.saving'].en, entityFactsRows['entityProfileSettings.saving'].he],
  cancel: [entityFactsRows['entityProfileSettings.cancel'].en, entityFactsRows['entityProfileSettings.cancel'].he],
  saved: [entityFactsRows['entityProfileSettings.saved'].en, entityFactsRows['entityProfileSettings.saved'].he],
  conflict: [entityFactsRows['entityProfileSettings.conflict'].en, entityFactsRows['entityProfileSettings.conflict'].he],
  onlyWriters: [entityFactsRows['entityProfileSettings.onlyWriters'].en, entityFactsRows['entityProfileSettings.onlyWriters'].he],
  logoType: [entityFactsRows['entityProfileSettings.logoType'].en, entityFactsRows['entityProfileSettings.logoType'].he],
  logoSize: [(kb: number) => entityFactsWords.t('entityProfileSettings.logoSize', { kb }, 'en'), (kb: number) => entityFactsWords.t('entityProfileSettings.logoSize', { kb }, 'he')],
  notReadable: [(reason: string) => entityFactsWords.t('entityProfileSettings.notReadable', { reason }, 'en'), (reason: string) => entityFactsWords.t('entityProfileSettings.notReadable', { reason }, 'he')],
  staleProfiles: [entityFactsRows['entityProfileSettings.staleProfiles'].en, entityFactsRows['entityProfileSettings.staleProfiles'].he],
  noWorkspace: [entityFactsRows['entityProfileSettings.noWorkspace'].en, entityFactsRows['entityProfileSettings.noWorkspace'].he],
  truncated: [entityFactsRows['entityProfileSettings.truncated'].en, entityFactsRows['entityProfileSettings.truncated'].he],
  saveFailed: [entityFactsRows['entityProfileSettings.saveFailed'].en, entityFactsRows['entityProfileSettings.saveFailed'].he],
  serverUnreadable: [entityFactsRows['entityProfileSettings.serverUnreadable'].en, entityFactsRows['entityProfileSettings.serverUnreadable'].he],
  gone: [entityFactsRows['entityProfileSettings.gone'].en, entityFactsRows['entityProfileSettings.gone'].he],
  permissionsChanged: [entityFactsRows['entityProfileSettings.permissionsChanged'].en, entityFactsRows['entityProfileSettings.permissionsChanged'].he],
  signIn: [entityFactsRows['entityProfileSettings.signIn'].en, entityFactsRows['entityProfileSettings.signIn'].he],
  taxIdRows: [(n: number) => entityFactsWords.t('entityProfileSettings.taxIdRows', { n }, 'en'), (n: number) => entityFactsWords.t('entityProfileSettings.taxIdRows', { n }, 'he')],
} as const;
/** The words of one language: each phrase is kept as an [English, Hebrew] pair, so the two never drift apart. */
type Copy = { [K in keyof typeof TEXT]: (typeof TEXT)[K][0] };
const COPY = ([0, 1] as const).map(at => Object.fromEntries(Object.entries(TEXT).map(([key, pair]) => [key, pair[at]])) as Copy);

/**
 * C-99: the profile of an entity — legal name, tax identification numbers, registered address and
 * logo — kept per entity (the books or one label value) on the workspace and saved only by owners and
 * accountants through `savedlist.entityprofiles`. A profile is this entity's registry identity; it is
 * not a fact (Facts), not document branding (Branding & PDFs), and saving it posts, verifies or
 * files nothing.
 */
export default function EntityProfileSettings() {
  const uid = useAuthStore(state => state.user?.uid), workspaceId = useAuthStore(state => state.currentWorkspaceId);
  return <ScopedEntityProfiles key={JSON.stringify([uid, workspaceId])} />;
}

function ScopedEntityProfiles() {
  const t = useArea(settingsWords);
  const workspace = useAuthStore(state => state.getCurrentWorkspace()), uid = useAuthStore(state => state.user?.uid);
  const language = useUIStore(state => state.language);
  const copy = localized({ en: COPY[0], he: COPY[1] }, language);
  const nodes = useLedgerStore(state => state.dimensionNodes), truncated = useLedgerStore(state => state.truncatedCollections.dimensionNodes);
  const role = useCurrentRole(), isGuest = useAuthStore(state => state.isGuest), canEdit = !isGuest && (role === 'owner' || role === 'accountant');
  const profiles = workspace?.entityProfiles || {};
  const [target, setTarget] = useState('books');
  const [editing, setEditing] = useState<{ target: string; original: EntityProfile | undefined; draft: EntityProfile; rowKeys: string[] } | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const pending = useRef(false), mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const current = () => mounted.current && useAuthStore.getState().currentWorkspaceId === workspace?.id && useAuthStore.getState().user?.uid === uid;
  const own = (key: string, value: EntityProfiles = profiles) => key === 'books' ? value.books : value.labels?.[key];
  const names = new Map(nodes.map(node => [`${node.dimensionId}:${node.id}`, node.description]));
  const targets = [...new Set(['books', ...(editing ? [editing.target] : []), ...Object.keys(profiles.labels || {}), ...names.keys()])];
  function edit(key: string) {
    if (!canEdit || busy) return;
    setTarget(key); setError(''); setNotice('');
    const draft = structuredClone(own(key) || {});
    setEditing({ target: key, original: structuredClone(own(key)), draft, rowKeys: (draft.taxIds || []).map(() => crypto.randomUUID()) });
  }
  function change(next: EntityProfile) { if (editing && !busy) setEditing({ ...editing, draft: next }); }
  /** Every address edit keeps line 1 present-or-empty, so the form can always show the street it came from. */
  function changeAddress(part: Partial<NonNullable<EntityProfile['address']>>) {
    if (!editing) return;
    const address = { line1: editing.draft.address?.line1 || '', ...editing.draft.address, ...part };
    change({ ...editing.draft, address: address.line1 || Object.values(address).some((value, i) => i > 0 && value) ? address : undefined });
  }
  /** Patch one tax id row by position — the three row inputs share this. */
  function setTaxId(at: number, patch: Partial<EntityTaxId>) {
    if (!editing || busy) return;
    change({ ...editing.draft, taxIds: (editing.draft.taxIds || []).map((row, i) => i === at ? { ...row, ...patch } : row) });
  }
  /** One address line of the form — the six address inputs share this. */
  const addressInput = (draft: EntityProfile, key: keyof NonNullable<EntityProfile['address']>, label: string, id: string, max: number) => (
    <label className="block text-xs">{label}<input className={['input-field', field].filter(Boolean).join(' ')} data-testid={id}
      value={String(draft.address?.[key] ?? '')} maxLength={max}
      onChange={event => changeAddress({ [key]: event.target.value || undefined } as Partial<NonNullable<EntityProfile['address']>>)} /></label>
  );
  function pickLogo(file: File | undefined) {
    if (!file || !editing || busy) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) { setError(copy.logoType); return; }
    if (file.size > MAX_LOGO_BYTES) { setError(copy.logoSize(Math.round(file.size / 1000))); return; }
    const reader = new FileReader();
    reader.onload = () => change({ ...editing.draft, logoDataUrl: String(reader.result) });
    reader.readAsDataURL(file);
  }
  type Submitted = { target: string; original: EntityProfile | undefined; draft: EntityProfile };
  /**
   * One save: re-reads the workspace, keeps the other entities' profiles as they are now, refuses when
   * this profile changed since it was shown, and sends the whole set to the server.
   */
  async function persist(submitted: Submitted): Promise<boolean> {
    if (!workspace || !uid) return false;
    // keys already stored are kept as they are, even from before keys had to be dimension:node (nit 4)
    const problem = entityProfilesProblem(submitted.target === 'books' ? { books: submitted.draft } : { labels: { [submitted.target]: submitted.draft } }, { storedKeys: Object.keys(profiles.labels || {}) });
    if (problem) throw new Error(serverAnswer(problem));
    // Refresh and preserve unrelated profiles instead of submitting an old whole-workspace cache.
    const fresh = await getDoc(doc(db, 'workspaces', workspace.id));
    if (!current()) return false;
    if (!fresh.exists()) throw new Error(copy.gone);
    const data = fresh.data(), latest = (data.entityProfiles || {}) as EntityProfiles;
    const currentRole = workspaceRole(data, uid);
    if (currentRole !== 'owner' && currentRole !== 'accountant') throw new Error(copy.onlyWriters);
    const storedKeys = Object.keys(latest.labels || {});
    if (entityProfilesProblem(latest, { storedKeys })) throw new Error(copy.staleProfiles);
    if (JSON.stringify(own(submitted.target, latest)) !== JSON.stringify(submitted.original)) throw new Error(copy.conflict);
    const next: EntityProfiles = submitted.target === 'books'
      ? { ...latest, books: submitted.draft }
      : { ...latest, labels: { ...latest.labels, [submitted.target]: submitted.draft } };
    // the whole set is checked too: all logos together have a cap that one profile alone cannot see
    const setProblem = entityProfilesProblem(next, { storedKeys });
    if (setProblem) throw new Error(serverAnswer(setProblem));
    if (!current()) return false;
    const active = useAuthStore.getState(), activeWorkspace = active.getCurrentWorkspace();
    const activeRole = activeWorkspace ? workspaceRole(activeWorkspace, uid) : undefined;
    if (active.isGuest || (activeRole !== 'owner' && activeRole !== 'accountant')) throw new Error(copy.permissionsChanged);
    const token = await getIdToken();
    if (!current()) return false;
    if (!token) throw new Error(copy.signIn);
    const again = useAuthStore.getState(), againWorkspace = again.getCurrentWorkspace();
    const againRole = againWorkspace ? workspaceRole(againWorkspace, uid) : undefined;
    if (again.isGuest || (againRole !== 'owner' && againRole !== 'accountant')) throw new Error(copy.permissionsChanged);
    // the revision read above: the server refuses (409) when anyone saved the profiles in between, so no edit is lost
    const result = await runCommand<{ status?: string; profiles?: EntityProfiles }>({
      path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/entity-profiles`,
      method: 'PUT',
      body: { profiles: next, revision: entityProfilesRevision(latest) },
      token,
    }).catch((reason: unknown) => { throw reason instanceof ServerCommandError && reason.status === 409 ? new Error(copy.conflict) : reason; });
    if (!current()) return false;
    if (result.status !== 'success' || entityProfilesProblem(result.profiles, { storedKeys: Object.keys(result.profiles?.labels || {}) })) throw new Error(copy.serverUnreadable);
    const auth = useAuthStore.getState();
    auth.setWorkspaces(auth.workspaces.map(row => row.id === workspace.id ? { ...row, entityProfiles: result.profiles } : row));
    return true;
  }
  async function save() {
    if (!workspace || !uid || !editing || pending.current || !canEdit || !current()) return;
    const submitted = structuredClone(editing);
    pending.current = true; setBusy(true); setError(''); setNotice('');
    try {
      if (await persist(submitted)) { setEditing(null); setNotice(copy.saved); }
    } catch (reason) { if (current()) setError(reason instanceof Error ? reason.message : copy.saveFailed); }
    finally { pending.current = false; if (current()) setBusy(false); }
  }
  if (!workspace) return <p>{copy.noWorkspace}</p>;
  const unreadable = entityProfilesProblem(profiles, { storedKeys: Object.keys(profiles.labels || {}) });
  if (unreadable) return <section aria-label={copy.title} data-testid="entity-profiles" className="p-4"><h2>{copy.title}</h2><p role="alert">{copy.notReadable(unreadable)}</p></section>;
  const selected = own(target) || {};
  const addressText = selected.address ? [selected.address.line1, selected.address.line2, selected.address.city, selected.address.region, selected.address.postalCode, selected.address.country].filter(Boolean).join(', ') : '';
  const taxIdsText = (selected.taxIds || []).map(id => `${localized(TAX_ID_KIND_LABELS[id.kind], language)} (${id.country}): ${id.value}`).join('; ');
  return <section aria-label={copy.title} data-testid="entity-profiles" className="space-y-4 p-4 min-w-0"><h2>{copy.title}</h2>
    <p>{copy.short}</p>
    {truncated && <p role="status">{copy.truncated}</p>}
    <label className="block">{copy.entity}<select className={['input-field', field].filter(Boolean).join(' ')} data-testid="entity-profile-select" value={target} disabled={Boolean(editing)} onChange={event => setTarget(event.target.value)}>{targets.map(key => <option key={key} value={key}>{key === 'books' ? copy.theBooks : `${names.get(key) || key} (${key})`}</option>)}</select></label>
    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2" data-testid="entity-profile-view">
      <div><dt className="font-semibold">{copy.parent}</dt><dd data-testid="entity-parent-company"><bdi dir="auto">{selected.parentEntityKey ? names.get(selected.parentEntityKey) || selected.parentEntityKey : selected.parentCompanyWorkspaceId || copy.notSet}</bdi></dd></div>
      <div><dt className="font-semibold">{copy.legalName}</dt><dd data-testid="entity-legal-name"><bdi dir="auto">{selected.legalName || copy.notSet}</bdi></dd></div>
      <div><dt className="font-semibold">{copy.taxIds}</dt><dd data-testid="entity-tax-ids"><bdi dir="auto">{taxIdsText || copy.notSet}</bdi></dd></div>
      <div><dt className="font-semibold">{copy.address}</dt><dd data-testid="entity-address"><bdi dir="auto">{addressText || copy.notSet}</bdi></dd></div>
      <div><dt className="font-semibold">{copy.logo}</dt><dd data-testid="entity-logo">{selected.logoDataUrl ? <img src={selected.logoDataUrl} alt={copy.logo} className="max-h-10 max-w-[140px] border border-[var(--line)] rounded bg-[var(--panel)] p-1" /> : copy.notSet}</dd></div>
    </dl>
    {!editing && canEdit && <button type="button" onClick={() => edit(target)} data-testid="entity-profile-edit" className="min-h-11 border rounded px-3">{copy.edit}</button>}
    {editing && <form onSubmit={event => { event.preventDefault(); void save(); }} aria-label={copy.edit} data-testid="entity-profile-form" className="rounded border p-3 space-y-3">
      <p><bdi>{editing.target}</bdi> — {copy.formHint}</p>
      <fieldset disabled={busy || !canEdit} className="space-y-3"><legend className="sr-only">{copy.title}</legend>
        <label className="block">{copy.parent}<select className={['input-field', field].filter(Boolean).join(' ')} data-testid="entity-parent-company-input" value={editing.draft.parentEntityKey || ''} onChange={event => change({ ...editing.draft, parentEntityKey: event.target.value || undefined })}><option value="">{copy.noParent}</option>{targets.filter(key => key !== 'books' && key !== editing.target).map(key => <option key={key} value={key}>{names.get(key) || key}</option>)}</select></label>
        <label className="block">{copy.parentWorkspaceId}<input className={['input-field', field].filter(Boolean).join(' ')} data-testid="entity-parent-workspace-id-input" value={editing.draft.parentCompanyWorkspaceId || ''} maxLength={200} onChange={event => change({ ...editing.draft, parentCompanyWorkspaceId: event.target.value || undefined })} /><span className="text-xs text-[var(--muted)]">{copy.parentWorkspaceHint}</span></label>
        <label className="block">{copy.legalNameLabel}<input className={['input-field', field].filter(Boolean).join(' ')} data-testid="entity-legal-name-input" value={editing.draft.legalName || ''} maxLength={200} placeholder={copy.legalNameHint} onChange={event => change({ ...editing.draft, legalName: event.target.value || undefined })} /></label>
        <fieldset className="rounded border p-2 space-y-2"><legend className="text-xs font-semibold">{copy.taxIds} ({copy.taxIdRows((editing.draft.taxIds || []).length)})</legend>
          {(editing.draft.taxIds || []).map((taxId, rowIndex) => <div key={editing.rowKeys[rowIndex]} className="grid grid-cols-1 sm:grid-cols-[100px_150px_1fr_auto] gap-2" data-testid={`entity-tax-id-row-${rowIndex}`}>
            <label className="block text-xs">{copy.country}<input className={['input-field', field].filter(Boolean).join(' ')} data-testid={`entity-tax-id-country-${rowIndex}`} value={taxId.country} maxLength={2} placeholder={t('entityProfileSettings.il')} onChange={event => setTaxId(rowIndex, { country: event.target.value.toUpperCase() })} /></label>
            <label className="block text-xs">{copy.kind}<select className={['input-field', field].filter(Boolean).join(' ')} data-testid={`entity-tax-id-kind-${rowIndex}`} value={taxId.kind} onChange={event => setTaxId(rowIndex, { kind: event.target.value as TaxIdKind })}>{TAX_ID_KINDS.map(kind => <option key={kind} value={kind}>{localized(TAX_ID_KIND_LABELS[kind], language)}</option>)}</select></label>
            <label className="block text-xs">{copy.value}<input className={['input-field', field].filter(Boolean).join(' ')} data-testid={`entity-tax-id-value-${rowIndex}`} value={taxId.value} maxLength={64} onChange={event => setTaxId(rowIndex, { value: event.target.value })} /></label>
            <button type="button" onClick={() => setEditing({ ...editing, draft: { ...editing.draft, taxIds: (editing.draft.taxIds || []).filter((_, i) => i !== rowIndex) }, rowKeys: editing.rowKeys.filter((_, i) => i !== rowIndex) })} data-testid={`entity-tax-id-remove-${rowIndex}`} className="min-h-11 border rounded px-3 text-xs">{copy.remove}</button>
          </div>)}
          <button type="button" disabled={(editing.draft.taxIds || []).length >= 10} onClick={() => setEditing({ ...editing, draft: { ...editing.draft, taxIds: [...(editing.draft.taxIds || []), { country: '', kind: 'vat', value: '' }] }, rowKeys: [...editing.rowKeys, crypto.randomUUID()] })} data-testid="entity-tax-id-add" className="min-h-11 border rounded px-3 text-xs">{copy.addTaxId}</button>
        </fieldset>
        <fieldset className="rounded border p-2 space-y-2"><legend className="text-xs font-semibold">{copy.addressLegend}</legend>
          {addressInput(editing.draft, 'line1', copy.line1, 'entity-address-line1', 200)}
          {addressInput(editing.draft, 'line2', copy.line2, 'entity-address-line2', 200)}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {addressInput(editing.draft, 'city', copy.city, 'entity-address-city', 100)}
            {addressInput(editing.draft, 'region', copy.region, 'entity-address-region', 100)}
            {addressInput(editing.draft, 'postalCode', copy.postal, 'entity-address-postal', 40)}
          </div>
          {addressInput(editing.draft, 'country', copy.countryAddress, 'entity-address-country', 100)}
        </fieldset>
        <fieldset className="rounded border p-2 space-y-2"><legend className="text-xs font-semibold">{copy.logoLegend}</legend>
          <input type="file" accept="image/png,image/jpeg" data-testid="entity-logo-input" className="text-xs" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; pickLogo(file); }} />
          {editing.draft.logoDataUrl && <div className="flex items-center gap-2"><img src={editing.draft.logoDataUrl} alt={t('entityProfileSettings.preview', { logo: copy.logo })} data-testid="entity-logo-preview" className="max-h-10 max-w-[140px] border border-[var(--line)] rounded bg-[var(--panel)] p-1" /><button type="button" onClick={() => change({ ...editing.draft, logoDataUrl: undefined })} data-testid="entity-logo-remove" className="min-h-11 border rounded px-3 text-xs">{copy.removeLogo}</button></div>}
        </fieldset>
        <button type="submit" data-testid="entity-profile-save" aria-busy={busy || undefined} className="min-h-11 border rounded px-3">{busy ? copy.saving : copy.save}</button>
      </fieldset>
      <button type="button" disabled={busy} aria-busy={false} onClick={() => { setEditing(null); setError(''); }} data-testid="entity-profile-cancel" className="min-h-11 border rounded px-3">{copy.cancel}</button>
    </form>}
    {error && <p role="alert" data-testid="entity-profile-error">{error}</p>}
    <p role="status" data-testid="entity-profile-notice">{notice}</p>
  </section>;
}
