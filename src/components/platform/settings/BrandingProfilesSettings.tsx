import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Palette, Trash2 } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { getIdToken, db } from '../../../firebase';
import { doc, getDoc } from '../../../lib/db/firestore';
import { companyNameOf, DEFAULT_BRAND_COLOR, DOCUMENT_STYLES, MAX_LOGO_BYTES } from '../../../lib/brandingConstants';
import { DOCUMENT_LANGUAGES } from '../../../lib/documentLanguage';
import type { WorkspaceBranding } from '../../../lib/brandingConstants';
import { HowToPayFields } from '../../../areas/sales/ui/HowToPayFields';
import { brandingForLabels, brandingProfilesProblem, labelKey } from '../../../lib/entityBranding';
import type { BrandingProfiles } from '../../../lib/entityBranding';
import { registerUnsavedWorkGuard } from '../../../lib/pwaUpdateManager';
import { runCommand } from '../../../lib/runCommand';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { fillNodes } from '../../../locales/fillNodes';
import { workspaceRole } from '../../../areas/platform/domain/workspaceMembership';

const PROFILE_WRITES_AVAILABLE = true; // AUP-01: PUT /branding-profiles (workspace.brandingprofiles) saves, and PDFs use it

const field = 'min-h-11 w-full rounded border border-[var(--line)] bg-[var(--surface)] px-2';
const areaField = 'w-full px-3 py-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]';

/** Per-dimension-label branding overrides editor scoped to the active user and workspace. */
export default function BrandingProfilesSettings() {
  const uid = useAuthStore(s => s.user?.uid), workspaceId = useAuthStore(s => s.currentWorkspaceId);
  return <Scoped key={JSON.stringify([uid, workspaceId])} />;
}

/** Inner workspace-scoped editor managing per-label branding profile drafts and saves. */
function Scoped() {
  const t = useArea(settingsWords);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const uid = useAuthStore(s => s.user?.uid);
  const nodes = useLedgerStore(s => s.dimensionNodes);
  const truncated = useLedgerStore(s => s.truncatedCollections.dimensionNodes);
  const dimensions = workspace?.dimensions || [];
  const order = dimensions.map(d => d.id);
  const role = useCurrentRole();
  const isGuest = useAuthStore(s => s.isGuest);
  const hasEditRole = !isGuest && (role === 'owner' || role === 'accountant');
  const canEdit = hasEditRole;
  const canSave = PROFILE_WRITES_AVAILABLE && hasEditRole;

  const profiles: BrandingProfiles = workspace?.brandingProfiles || {};
  const workspaceBranding: WorkspaceBranding = workspace?.branding || {};

  const [target, setTarget] = useState('books');
  const [editing, setEditing] = useState<{ target: string; original: WorkspaceBranding | undefined; draft: WorkspaceBranding } | null>(null);
  const dirty = editing !== null && JSON.stringify(editing.draft) !== JSON.stringify(editing.original || {});
  useEffect(() => (dirty ? registerUnsavedWorkGuard(() => true) : undefined), [dirty]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const pending = useRef(false);
  const mounted = useRef(true);
  const editButton = useRef<HTMLButtonElement>(null);
  const draftAddress = useRef<HTMLTextAreaElement>(null);
  const previouslyEditing = useRef(false);

  useEffect(() => {
    if (editing && !previouslyEditing.current) draftAddress.current?.focus();
    if (!editing && previouslyEditing.current) editButton.current?.focus();
    previouslyEditing.current = Boolean(editing);
  }, [editing]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const current = () => mounted.current && useAuthStore.getState().currentWorkspaceId === workspace?.id && useAuthStore.getState().user?.uid === uid;

  const own = (key: string, value: BrandingProfiles = profiles): WorkspaceBranding | undefined =>
    key === 'books' ? undefined : value.labels?.[key];

  const names = new Map(nodes.map(node => [`${node.dimensionId}:${node.id}`, (node.description || node.id)]));
  const targets = [...new Set(['books', ...(editing ? [editing.target] : []), ...Object.keys(profiles.labels || {}), ...names.keys()])];

  const resolved = (key: string): WorkspaceBranding => {
    if (key === 'books') return workspaceBranding;
    const dimensionId = key.slice(0, key.indexOf(':'));
    const nodeId = key.slice(key.indexOf(':') + 1);
    return brandingForLabels(workspaceBranding, profiles, { [dimensionId]: nodeId }, order.length ? order : [dimensionId], workspace?.taxProfiles?.family);
  };
  const selected = resolved(target);
  const ownSelected = own(target);

  function edit(key: string) {
    if (!canEdit || busy) return;
    setTarget(key);
    setError('');
    setNotice('');
    const draft = structuredClone(own(key) || {});
    setEditing({ target: key, original: structuredClone(own(key)), draft });
  }
  function change(next: WorkspaceBranding) {
    if (editing && !busy) setEditing({ ...editing, draft: next });
  }
  const pickLogo = (file: File | undefined) => {
    if (!file || !editing) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) { toast.error(t('brandingProfilesSettings.usePngJpegImageLogo')); return; }
    if (file.size > MAX_LOGO_BYTES) { toast.error(t('brandingProfilesSettings.logoKbUseOneUnder', { count: Math.round(file.size / 1000), maxLogoBytes: MAX_LOGO_BYTES / 1000 })); return; }
    const reader = new FileReader();
    reader.onload = () => change({ ...editing.draft, logoDataUrl: String(reader.result) });
    reader.onerror = () => toast.error(t('brandingProfilesSettings.imageCouldNotBeRead'));
    reader.readAsDataURL(file);
  };

  async function save() {
    if (!workspace || !uid || !editing || pending.current || !canSave || !current()) return;
    const submitted = structuredClone(editing);
    const candidate: BrandingProfiles = submitted.target === 'books' ? {} : { labels: { [submitted.target]: submitted.draft } };
    const problem = brandingProfilesProblem(candidate as BrandingProfiles);
    if (problem) { setError(problem); return; }
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const fresh = await getDoc(doc(db, 'workspaces', workspace.id));
      if (!current()) return;
      if (!fresh.exists()) throw new Error(t('brandingProfilesSettings.workspaceNoLongerAvailable'));
      const data = fresh.data() as { brandingProfiles?: BrandingProfiles; roles?: Record<string, string>; uid?: string };
      const latest = (data.brandingProfiles || {}) as BrandingProfiles;
      const currentRole = workspaceRole(data, uid);
      if (currentRole !== 'owner' && currentRole !== 'accountant') throw new Error(t('brandingProfilesSettings.onlyOwnersAccountantsCanEdit'));
      if (brandingProfilesProblem(latest)) throw new Error(t('brandingProfilesSettings.currentBrandingProfilesNotReadable'));
      if (JSON.stringify(own(submitted.target, latest)) !== JSON.stringify(submitted.original)) {
        throw new Error(t('brandingProfilesSettings.brandingChangedWhileYouWere'));
      }
      // Build next: books target edits workspace branding? For A-77 we store per-label only.
      // Keep workspace.branding untouched; per-label overrides live in brandingProfiles.
      let next: BrandingProfiles;
      if (submitted.target === 'books') {
        throw new Error(t('brandingProfilesSettings.booksBrandingEditedSettingsBranding'));
      } else {
        // Empty override means remove the label's override (inherit fully)
        const isEmpty = !submitted.draft || Object.keys(submitted.draft).length === 0 || Object.values(submitted.draft).every(v => v === '' || v === undefined || v === null || (typeof v === 'object' && Object.keys(v as object).length === 0));
        if (isEmpty) {
          const { [submitted.target]: _removed, ...rest } = latest.labels || {};
          next = { ...latest, labels: rest };
          if (Object.keys(next.labels || {}).length === 0) delete (next as Record<string, unknown>).labels;
        } else {
          next = { ...latest, labels: { ...latest.labels, [submitted.target]: submitted.draft } };
        }
      }
      const token = await getIdToken();
      if (!current()) return;
      if (!token) throw new Error(t('brandingProfilesSettings.signAgainBeforeSaving'));
      const active = useAuthStore.getState();
      const activeWorkspace = active.getCurrentWorkspace();
      const activeRole = activeWorkspace ? workspaceRole(activeWorkspace, uid) : undefined;
      if (active.isGuest || (activeRole !== 'owner' && activeRole !== 'accountant')) throw new Error(t('brandingProfilesSettings.yourPermissionsChangedDraftRetained'));
      let result: Record<string, unknown>;
      try {
        result = await runCommand<Record<string, unknown>>({
          path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/branding-profiles`,
          method: 'PUT',
          // one label, checked against what the editor saw, so another person's label saved meanwhile is kept
          body: { label: submitted.target, branding: next.labels?.[submitted.target] ?? null, expected: latest.labels?.[submitted.target] ?? null },
        }) ?? {};
      } catch (error) {
        if (!current()) return;
        throw error;
      }
      if (!current()) return;
      if (result.status !== 'success' || brandingProfilesProblem((result.profiles as BrandingProfiles) || next)) throw new Error(t('brandingProfilesSettings.serverDidNotConfirmValid'));
      const auth = useAuthStore.getState();
      auth.setWorkspaces(auth.workspaces.map(row => (row.id === workspace.id ? { ...row, brandingProfiles: result.profiles as BrandingProfiles } : row)));
      setEditing(null);
      setNotice(t('brandingProfilesSettings.brandingProfileSavedNewPdfs'));
    } catch (reason) {
      if (current()) setError(reason instanceof Error ? reason.message : t('brandingProfilesSettings.brandingProfileWasNotSaved'));
    } finally {
      pending.current = false;
      if (current()) setBusy(false);
    }
  }

  if (!workspace) return <p>{t('brandingProfilesSettings.noWorkspaceSelected')}</p>;
  const unreadable = brandingProfilesProblem(profiles);
  if (unreadable) return <section aria-label={t('brandingProfilesSettings.brandingProfiles')} className="p-4"><h2>{t('brandingProfilesSettings.brandingPerLabel')}</h2><p role="alert">{t('brandingProfilesSettings.savedBrandingProfilesCannotBe', { unreadable })}</p></section>;

  const addLabel = () => {
    const key = newLabel.trim();
    const problem = brandingProfilesProblem({ labels: { [key]: {} } });
    if (problem) { setError(problem); return; }
    edit(key);
  };

  // Helper to show inheritance source for a field
  const sourceFor = (key: keyof WorkspaceBranding): string | null => {
    if (target === 'books') return null;
    if (ownSelected && (ownSelected as Record<string, unknown>)[key] !== undefined && (ownSelected as Record<string, unknown>)[key] !== '' && (ownSelected as Record<string, unknown>)[key] !== null) return target;
    // Walk ancestry to find which parent provides it
    const dimensionId = target.slice(0, target.indexOf(':'));
    const nodeId = target.slice(target.indexOf(':') + 1);
    const parts = nodeId.split('/').map(p => p.trim()).filter(Boolean);
    for (let i = parts.length - 1; i >= 1; i--) {
      const ancestor = parts.slice(0, i).join('/');
      const k = labelKey(dimensionId, ancestor);
      const parentBranding = profiles.labels?.[k];
      if (parentBranding && (parentBranding as Record<string, unknown>)[key] !== undefined && (parentBranding as Record<string, unknown>)[key] !== '' && (parentBranding as Record<string, unknown>)[key] !== null) return k;
    }
    if ((workspaceBranding as Record<string, unknown>)[key] !== undefined && (workspaceBranding as Record<string, unknown>)[key] !== '' && (workspaceBranding as Record<string, unknown>)[key] !== null) return 'books';
    return null;
  };

  return (
    <section aria-label={t('brandingProfilesSettings.brandingProfiles')} className="space-y-4 p-4 min-w-0">
      <div className="flex items-start gap-3">
        <Palette aria-hidden="true" className="w-5 h-5 text-[var(--brass-text)] mt-1" />
        <div>
          <h2 className="text-lg font-bold text-[var(--text)]">{t('brandingProfilesSettings.brandingPerLabel')}</h2>
          <p className="text-xs text-[var(--muted)]">{t('brandingProfilesSettings.setLogoColourAddressFooter')}</p>
        </div>
      </div>
      {truncated && <p role="status" className="text-xs text-[var(--muted)]">{t('brandingProfilesSettings.loadedLabelCatalogueIncompleteExisting')}</p>}
      <label className="block text-sm">
        {t('brandingProfilesSettings.label')}
        <select className={['input-field', field].filter(Boolean).join(' ')} value={target} disabled={Boolean(editing)} onChange={e => setTarget(e.target.value)}>
          {targets.map(key => <option key={key} value={key}>{key === 'books' ? t('brandingProfilesSettings.booksDefaultEditBrandingPdfs') : `${names.get(key) || key} (${key})`}</option>)}
        </select>
      </label>

      <div className="rounded border border-[var(--line)] p-3 space-y-3 bg-[var(--surface)]">
        <h3 className="text-sm font-bold text-[var(--text)]">{target === 'books' ? t('brandingProfilesSettings.effectiveBrandingBooks') : t('brandingProfilesSettings.effectiveBranding', { target })}</h3>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
          {([
            [t('brandingProfilesSettings.field.logo'), selected.logoDataUrl ? t('brandingProfilesSettings.value.set') : '', 'logoDataUrl' as const],
            [t('brandingProfilesSettings.field.color'), selected.color || DEFAULT_BRAND_COLOR, 'color' as const],
            [t('brandingProfilesSettings.companyName'), companyNameOf(selected, workspace), 'companyName' as const],
            [t('brandingProfilesSettings.field.address'), selected.address || '', 'address' as const],
            [t('brandingProfilesSettings.field.footer'), selected.footer || '', 'footer' as const],
            [t('brandingProfilesSettings.field.howToPay'), [selected.howToPay?.text, ...Object.entries(selected.howToPay?.currencies ?? {}).map(([code, text]) => `${code}: ${text}`), selected.howToPay?.link].filter(Boolean).join('\n'), 'howToPay' as const],
            [t('brandingProfilesSettings.field.style'), DOCUMENT_STYLES.find(style => style.value === (selected.style || 'classic'))?.label ?? '', 'style' as const],
            [t('brandingProfilesSettings.field.language'), DOCUMENT_LANGUAGES.find(language => language.value === (selected.language || 'en'))?.label ?? '', 'language' as const],
          ] as Array<[string, string, keyof WorkspaceBranding]>).map(([label, value, key]) => {
            const src = sourceFor(key);
            const inherited = Boolean(value && src && src !== target && src !== null);
            return (
              <div key={key}>
                <dt className="font-semibold text-xs text-[var(--muted)]">{label}</dt>
                <dd className={inherited ? 'min-w-0 break-words text-[var(--muted)]' : 'min-w-0 break-words text-[var(--text)]'}>
                  {key === 'logoDataUrl' && selected.logoDataUrl ? <img src={selected.logoDataUrl} alt={t('brandingProfilesSettings.logoPreview')} className="max-h-10 max-w-[140px] border border-[var(--line)] rounded bg-white p-1" /> : key === 'color' ? <span className="inline-flex items-center gap-2"><span className="inline-block h-4 w-4 rounded border border-[var(--line)]" style={{ background: value }} aria-hidden />{value}</span> : <bdi dir="auto" className="break-words whitespace-pre-wrap">{value || t('brandingProfilesSettings.value.notSet')}</bdi>}
                  {inherited && src && <span className="block text-xs">{fillNodes(t('brandingProfilesSettings.inheritedFrom'), { src: <bdi>{src === 'books' ? t('brandingProfilesSettings.books') : src}</bdi> })}</span>}
                </dd>
              </div>
            );
          })}
        </dl>
        {selected.terms && Object.keys(selected.terms).length > 0 && (
          <div className="text-xs">
            <div className="font-semibold text-[var(--muted)]">{t('brandingProfilesSettings.terms')}</div>
            {Object.entries(selected.terms).map(([doc, text]) => text && <div key={doc}><span className="font-semibold">{doc}:</span> <bdi dir="auto">{String(text).slice(0, 120)}{String(text).length > 120 ? '…' : ''}</bdi></div>)}
          </div>
        )}
      </div>

      {!editing && canEdit && target !== 'books' && <button ref={editButton} type="button" onClick={() => edit(target)} className="min-h-11 border rounded px-3 text-sm">{t('brandingProfilesSettings.editLabelsBranding')}</button>}
      {!editing && canEdit && (
        <div className="flex flex-wrap gap-2 items-end">
          <label className="min-w-0 text-sm">{t('brandingProfilesSettings.anotherLabelValueKey')}<input value={newLabel} onChange={e => setNewLabel(e.target.value)} placeholder={t('brandingProfilesSettings.brandNorthCostcentreEu')} className={['input-field', field].filter(Boolean).join(' ')} /></label>
          <button type="button" onClick={addLabel} className="min-h-11 border rounded px-3 text-sm">{t('brandingProfilesSettings.editLabelBranding')}</button>
        </div>
      )}
      {!hasEditRole && <p role="status" className="text-xs text-[var(--muted)]">{t('brandingProfilesSettings.onlyOwnersAccountantsCanChange')}</p>}

      {editing && (
        <form onSubmit={e => { e.preventDefault(); void save(); }} aria-label={t('brandingProfilesSettings.editBrandingProfile')} className="rounded border p-3 space-y-4 bg-[var(--surface)]">
          <p className="text-xs text-[var(--muted)]">{fillNodes(t('brandingProfilesSettings.leaveFieldEmptyInheritFrom'), { target: <bdi>{editing.target}</bdi> })}</p>
          <fieldset disabled={busy || !canEdit} className="space-y-4">
            <legend className="sr-only">{t('brandingProfilesSettings.ownBrandingFields')}</legend>
            <div className="space-y-2">
              <label htmlFor="branding-logo" className="block text-xs font-semibold text-[var(--text)]">{t('brandingProfilesSettings.logoPngJpegUpKb', { maxLogoBytes: MAX_LOGO_BYTES / 1000 })}</label>
              <input id="branding-logo" type="file" accept="image/png,image/jpeg" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; pickLogo(file); }} className="text-xs" />
              {editing.draft.logoDataUrl && (
                <div className="flex items-center gap-3">
                  <img src={editing.draft.logoDataUrl} alt={t('brandingProfilesSettings.logoPreview')} className="max-h-14 max-w-[160px] border border-[var(--line)] rounded bg-white p-1" />
                  <button type="button" onClick={() => change({ ...editing.draft, logoDataUrl: '' })} className="inline-flex items-center gap-1 text-xs text-[var(--neg)]">
                    <Trash2 aria-hidden="true" className="w-3.5 h-3.5" /> {t('brandingProfilesSettings.removeLogo')}
                  </button>
                </div>
              )}
            </div>
            <div>
              <label htmlFor="branding-colour" className="block text-xs font-semibold mb-1 text-[var(--text)]">{t('brandingProfilesSettings.brandColour')}</label>
              <div className="flex items-center gap-2">
                <input id="branding-colour" type="color" value={editing.draft.color || DEFAULT_BRAND_COLOR} onChange={e => change({ ...editing.draft, color: e.target.value.toUpperCase() })} className="h-9 w-14 rounded border border-[var(--line)]" />
                <span className="font-mono text-xs text-[var(--muted)]">{(editing.draft.color || DEFAULT_BRAND_COLOR).toUpperCase()}</span>
                <button type="button" onClick={() => change({ ...editing.draft, color: '' })} className="text-xs underline">{t('brandingProfilesSettings.inherit')}</button>
              </div>
            </div>
            <div>
              <label htmlFor="branding-company" className="block text-xs font-semibold mb-1 text-[var(--text)]">{t('brandingProfilesSettings.companyName')}</label>
              <input id="branding-company" type="text" dir="auto" maxLength={120} value={editing.draft.companyName || ''} placeholder={companyNameOf(workspaceBranding, workspace)} onChange={e => change({ ...editing.draft, companyName: e.target.value })} className={['input-field', field].filter(Boolean).join(' ')} />
              <p className="mt-1 text-xs text-[var(--muted)]">{t('brandingProfilesSettings.companyNameWhere')}</p>
            </div>
            <div>
              <label htmlFor="branding-address" className="block text-xs font-semibold mb-1 text-[var(--text)]">{t('brandingProfilesSettings.addressUnderCompanyName')}</label>
              <textarea id="branding-address" ref={draftAddress} rows={3} maxLength={300} value={editing.draft.address || ''} onChange={e => change({ ...editing.draft, address: e.target.value })} className={['input-field', areaField].filter(Boolean).join(' ')} placeholder={t('brandingProfilesSettings.leaveEmptyInherit')} />
            </div>
            <div>
              <label htmlFor="branding-footer" className="block text-xs font-semibold mb-1 text-[var(--text)]">{t('brandingProfilesSettings.footerEveryPage')}</label>
              <textarea id="branding-footer" rows={3} maxLength={300} value={editing.draft.footer || ''} onChange={e => change({ ...editing.draft, footer: e.target.value })} className={['input-field', areaField].filter(Boolean).join(' ')} placeholder={t('brandingProfilesSettings.leaveEmptyInherit')} />
            </div>
            <HowToPayFields inherits value={editing.draft.howToPay} onChange={howToPay => change({ ...editing.draft, howToPay })} />
            <button type="submit" disabled={!canSave} className="min-h-11 border rounded px-3 text-sm font-semibold bg-[var(--brass)] text-[var(--ink)] disabled:opacity-50">{busy ? t('alertsSettings.saving') : t('brandingProfilesSettings.saveBranding')}</button>
          </fieldset>
          <button type="button" disabled={busy} onClick={() => { setEditing(null); setError(''); }} className="min-h-11 border rounded px-3 text-sm">{t('brandingProfilesSettings.cancel')}</button>
        </form>
      )}
      {error && <p role="alert" className="text-sm text-[var(--neg)] whitespace-pre-wrap">{error}</p>}
      <p role="status" className="text-xs text-[var(--muted)]">{notice}</p>
    </section>
  );
}
