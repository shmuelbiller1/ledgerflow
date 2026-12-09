import { getIdToken } from '../../../firebase';
import { useEffect, useRef, useState } from 'react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { db } from '../../../firebase';
import { doc, getDoc } from '../../../lib/db/firestore';
import {
  entityProfilesProblem, TAX_ID_KINDS, TAX_ID_KIND_LABELS,
  type EntityProfile, type EntityProfiles, type TaxIdKind,
} from '../../../lib/entityProfiles';
import { MAX_LOGO_BYTES } from '../../../lib/brandingConstants';
import { useUIStore } from '../../../stores/useUIStore';
import { runCommand } from '../../../lib/runCommand';

const field = 'min-h-11 w-full rounded border border-[var(--line)] bg-[var(--surface)] px-2';

/** Every word on the screen, English and Hebrew (C-99: both languages must carry the page). */
const TEXT = {
  en: {
    title: 'Entity profiles',
    short: 'The legal name, tax ids, registered address and logo of these books and of each label value. This is the entity’s own registry record: it is not a fact, not document branding, and saving it posts nothing, verifies nothing and files nothing. Only owners and accountants can change a profile here.',
    entity: 'Entity',
    theBooks: 'The books',
    legalName: 'Legal name',
    taxIds: 'Tax ids',
    address: 'Registered address',
    logo: 'Logo',
    notSet: 'Not set',
    edit: 'Edit this profile',
    formHint: 'Leave a field empty to clear it. A tax id needs the issuing country as two uppercase letters (e.g. IL, US). The logo is a PNG or JPEG image up to 200 KB.',
    legalNameLabel: 'Legal name',
    legalNameHint: 'Acme Ltd',
    country: 'Country',
    kind: 'Kind',
    value: 'Value',
    addTaxId: 'Add tax id',
    remove: 'Remove',
    addressLegend: 'Registered address',
    line1: 'Address line 1',
    line2: 'Address line 2',
    city: 'City',
    region: 'Region',
    postal: 'Postal code',
    countryAddress: 'Country',
    logoLegend: 'Logo',
    removeLogo: 'Remove logo',
    save: 'Save profile',
    saving: 'Saving…',
    cancel: 'Cancel',
    saved: 'Entity profile saved.',
    conflict: 'This profile changed while you were editing. Your draft is retained; cancel and reopen it to review the newer version.',
    onlyWriters: 'Only owners and accountants can edit entity profiles.',
    logoType: 'Use a PNG or JPEG image for the logo.',
    logoSize: (kb: number) => `The logo is ${kb} KB; use one under 200 KB.`,
    notReadable: (reason: string) => `The saved entity profiles cannot be displayed safely: ${reason}. Reload the workspace or ask an accountant to review them.`,
    staleProfiles: 'The current entity profiles are not readable. Reload before editing.',
    noWorkspace: 'No workspace is selected.',
    truncated: 'The loaded label catalogue is incomplete. Existing profiles are listed; enter an exact label:value key to edit another.',
    saveFailed: 'The entity profile was not saved.',
    serverUnreadable: 'The server did not confirm valid entity profiles. Reload to check the saved state.',
    gone: 'This workspace is no longer available.',
    permissionsChanged: 'Your permissions changed. The draft is retained; reopen this workspace before saving.',
    signIn: 'Sign in again before saving this profile.',
    taxIdRows: (n: number) => `${n} tax id(s)`,
  },
  he: {
    title: 'פרופילי ישויות',
    short: 'השם המשפטי, מספרי המס, כתובת הרישום והלוגו של הספרים ושל כל ערך תווית. זהו רישום הרישום של הישות עצמה: אינו עובדה ואינו מיתוג מסמכים, והשמירה אינה מפרסמת, מאשרת או מגישה דבר. רק בעלים ורואי חשבון יכולים לשנות פרופיל כאן.',
    entity: 'ישות',
    theBooks: 'הספרים',
    legalName: 'שם משפטי',
    taxIds: 'מספרי מס',
    address: 'כתובת רשומה',
    logo: 'לוגו',
    notSet: 'לא הוגדר',
    edit: 'ערוך פרופיל זה',
    formHint: 'השאירו שדה ריק כדי למחוק אותו. מספר מס דורש את המדינה המנפקת בשתי אותיות גדולות (למשל IL, US). הלוגו הוא PNG או JPEG עד 200KB.',
    legalNameLabel: 'שם משפטי',
    legalNameHint: 'חברה בע"מ',
    country: 'מדינה',
    kind: 'סוג',
    value: 'ערך',
    addTaxId: 'הוסף מספר מס',
    remove: 'הסר',
    addressLegend: 'כתובת רשומה',
    line1: 'כתובת שורה 1',
    line2: 'כתובת שורה 2',
    city: 'עיר',
    region: 'אזור',
    postal: 'מיקוד',
    countryAddress: 'מדינה',
    logoLegend: 'לוגו',
    removeLogo: 'הסר לוגו',
    save: 'שמור פרופיל',
    saving: 'שומר…',
    cancel: 'ביטול',
    saved: 'פרופיל הישות נשמר.',
    conflict: 'פרופיל זה השתנה תוך כדי העריכה. הטיוטה נשמרה; ביטלו ופתחו מחדש כדי לבדוק את הגרסה החדשה.',
    onlyWriters: 'רק בעלים ורואי חשבון יכולים לערוך פרופילי ישויות.',
    logoType: 'השתמשו ב-PNG או JPEG עבור הלוגו.',
    logoSize: (kb: number) => `הלוגו הוא ${kb}KB; השתמשו בקובץ קטן מ-200KB.`,
    notReadable: (reason: string) => `לא ניתן להציג את פרופילי הישויות השמורים בבטחה: ${reason}. טענו מחדש את העבודה או בקשו מרואה חשבון לסקור אותם.`,
    staleProfiles: 'פרופיל הישויות הנוכחי אינו ניתן לקריאה. טענו מחדש לפני העריכה.',
    noWorkspace: 'לא נבחרה עבודה.',
    truncated: 'קטלוג התוויות שנטען אינו שלם. הפרופילים הקיימים מפורטים; הקלידו מפתח תווית:ערך מדויק כדי לערוך אחר.',
    saveFailed: 'פרופיל הישות לא נשמר.',
    serverUnreadable: 'השרת לא אישר פרופילי ישויות תקפים. טענו מחדש כדי לבדוק את המצב השמור.',
    gone: 'עבודה זו אינה זמינה עוד.',
    permissionsChanged: 'ההרשאות שלכם השתנו. הטיוטה נשמרה; פתחו מחדש את העבודה הזו לפני השמירה.',
    signIn: 'התחברו מחדש לפני שמירת הפרופיל.',
    taxIdRows: (n: number) => `${n} מספרי מס`,
  },
} as const;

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
  const workspace = useAuthStore(state => state.getCurrentWorkspace()), uid = useAuthStore(state => state.user?.uid);
  const language = useUIStore(state => state.language);
  const copy = TEXT[language === 'he' ? 'he' : 'en'];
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
    const problem = entityProfilesProblem(submitted.target === 'books' ? { books: submitted.draft } : { labels: { [submitted.target]: submitted.draft } });
    if (problem) throw new Error(problem);
    // Refresh and preserve unrelated profiles instead of submitting an old whole-workspace cache.
    const fresh = await getDoc(doc(db, 'workspaces', workspace.id));
    if (!current()) return false;
    if (!fresh.exists()) throw new Error(copy.gone);
    const data = fresh.data(), latest = (data.entityProfiles || {}) as EntityProfiles;
    const currentRole = data.uid === uid ? 'owner' : data.roles?.[uid];
    if (currentRole !== 'owner' && currentRole !== 'accountant') throw new Error(copy.onlyWriters);
    if (entityProfilesProblem(latest)) throw new Error(copy.staleProfiles);
    if (JSON.stringify(own(submitted.target, latest)) !== JSON.stringify(submitted.original)) throw new Error(copy.conflict);
    const next: EntityProfiles = submitted.target === 'books'
      ? { ...latest, books: submitted.draft }
      : { ...latest, labels: { ...latest.labels, [submitted.target]: submitted.draft } };
    if (!current()) return false;
    const active = useAuthStore.getState(), activeWorkspace = active.getCurrentWorkspace();
    const activeRole = activeWorkspace?.uid === uid ? 'owner' : activeWorkspace?.roles?.[uid];
    if (active.isGuest || (activeRole !== 'owner' && activeRole !== 'accountant')) throw new Error(copy.permissionsChanged);
    const token = await getIdToken();
    if (!current()) return false;
    if (!token) throw new Error(copy.signIn);
    const again = useAuthStore.getState(), againWorkspace = again.getCurrentWorkspace();
    const againRole = againWorkspace?.uid === uid ? 'owner' : againWorkspace?.roles?.[uid];
    if (again.isGuest || (againRole !== 'owner' && againRole !== 'accountant')) throw new Error(copy.permissionsChanged);
    const result = await runCommand<{ status?: string; profiles?: EntityProfiles }>({
      path: `/api/v1/workspaces/${encodeURIComponent(workspace.id)}/entity-profiles`,
      method: 'PUT',
      body: { profiles: next },
      token,
    });
    if (!current()) return false;
    if (result.status !== 'success' || entityProfilesProblem(result.profiles)) throw new Error(copy.serverUnreadable);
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
  const unreadable = entityProfilesProblem(profiles);
  if (unreadable) return <section aria-label={copy.title} data-testid="entity-profiles" className="p-4"><h2>{copy.title}</h2><p role="alert">{copy.notReadable(unreadable)}</p></section>;
  const selected = own(target) || {};
  const addressText = selected.address ? [selected.address.line1, selected.address.line2, selected.address.city, selected.address.region, selected.address.postalCode, selected.address.country].filter(Boolean).join(', ') : '';
  const taxIdsText = (selected.taxIds || []).map(id => `${TAX_ID_KIND_LABELS[id.kind][language === 'he' ? 'he' : 'en']} (${id.country}): ${id.value}`).join('; ');
  return <section aria-label={copy.title} data-testid="entity-profiles" className="space-y-4 p-4 min-w-0"><h2>{copy.title}</h2>
    <p>{copy.short}</p>
    {truncated && <p role="status">{copy.truncated}</p>}
    <label className="block">{copy.entity}<select className={field} data-testid="entity-profile-select" value={target} disabled={Boolean(editing)} onChange={event => setTarget(event.target.value)}>{targets.map(key => <option key={key} value={key}>{key === 'books' ? copy.theBooks : `${names.get(key) || key} (${key})`}</option>)}</select></label>
    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-2" data-testid="entity-profile-view">
      <div><dt className="font-semibold">{copy.legalName}</dt><dd data-testid="entity-legal-name"><bdi dir="auto">{selected.legalName || copy.notSet}</bdi></dd></div>
      <div><dt className="font-semibold">{copy.taxIds}</dt><dd data-testid="entity-tax-ids"><bdi dir="auto">{taxIdsText || copy.notSet}</bdi></dd></div>
      <div><dt className="font-semibold">{copy.address}</dt><dd data-testid="entity-address"><bdi dir="auto">{addressText || copy.notSet}</bdi></dd></div>
      <div><dt className="font-semibold">{copy.logo}</dt><dd data-testid="entity-logo">{selected.logoDataUrl ? <img src={selected.logoDataUrl} alt={copy.logo} className="max-h-10 max-w-[140px] border border-[var(--line)] rounded bg-white p-1" /> : copy.notSet}</dd></div>
    </dl>
    {!editing && canEdit && <button type="button" onClick={() => edit(target)} data-testid="entity-profile-edit" className="min-h-11 border rounded px-3">{copy.edit}</button>}
    {editing && <form onSubmit={event => { event.preventDefault(); void save(); }} aria-label={copy.edit} data-testid="entity-profile-form" className="rounded border p-3 space-y-3">
      <p><bdi>{editing.target}</bdi> — {copy.formHint}</p>
      <fieldset disabled={busy || !canEdit} className="space-y-3"><legend className="sr-only">{copy.title}</legend>
        <label className="block">{copy.legalNameLabel}<input className={field} data-testid="entity-legal-name-input" value={editing.draft.legalName || ''} maxLength={200} placeholder={copy.legalNameHint} onChange={event => change({ ...editing.draft, legalName: event.target.value || undefined })} /></label>
        <fieldset className="rounded border p-2 space-y-2"><legend className="text-xs font-semibold">{copy.taxIds} ({copy.taxIdRows((editing.draft.taxIds || []).length)})</legend>
          {(editing.draft.taxIds || []).map((taxId, rowIndex) => <div key={editing.rowKeys[rowIndex]} className="grid grid-cols-1 sm:grid-cols-[100px_150px_1fr_auto] gap-2" data-testid={`entity-tax-id-row-${rowIndex}`}>
            <label className="block text-xs">{copy.country}<input className={field} data-testid={`entity-tax-id-country-${rowIndex}`} value={taxId.country} maxLength={2} placeholder="IL" onChange={event => change({ ...editing.draft, taxIds: (editing.draft.taxIds || []).map((row, i) => i === rowIndex ? { ...row, country: event.target.value.toUpperCase() } : row) })} /></label>
            <label className="block text-xs">{copy.kind}<select className={field} data-testid={`entity-tax-id-kind-${rowIndex}`} value={taxId.kind} onChange={event => change({ ...editing.draft, taxIds: (editing.draft.taxIds || []).map((row, i) => i === rowIndex ? { ...row, kind: event.target.value as TaxIdKind } : row) })}>{TAX_ID_KINDS.map(kind => <option key={kind} value={kind}>{TAX_ID_KIND_LABELS[kind][language === 'he' ? 'he' : 'en']}</option>)}</select></label>
            <label className="block text-xs">{copy.value}<input className={field} data-testid={`entity-tax-id-value-${rowIndex}`} value={taxId.value} maxLength={64} onChange={event => change({ ...editing.draft, taxIds: (editing.draft.taxIds || []).map((row, i) => i === rowIndex ? { ...row, value: event.target.value } : row) })} /></label>
            <button type="button" onClick={() => setEditing({ ...editing, draft: { ...editing.draft, taxIds: (editing.draft.taxIds || []).filter((_, i) => i !== rowIndex) }, rowKeys: editing.rowKeys.filter((_, i) => i !== rowIndex) })} data-testid={`entity-tax-id-remove-${rowIndex}`} className="min-h-11 border rounded px-3 text-xs">{copy.remove}</button>
          </div>)}
          <button type="button" disabled={(editing.draft.taxIds || []).length >= 10} onClick={() => setEditing({ ...editing, draft: { ...editing.draft, taxIds: [...(editing.draft.taxIds || []), { country: '', kind: 'vat', value: '' }] }, rowKeys: [...editing.rowKeys, crypto.randomUUID()] })} data-testid="entity-tax-id-add" className="min-h-11 border rounded px-3 text-xs">{copy.addTaxId}</button>
        </fieldset>
        <fieldset className="rounded border p-2 space-y-2"><legend className="text-xs font-semibold">{copy.addressLegend}</legend>
          <label className="block text-xs">{copy.line1}<input className={field} data-testid="entity-address-line1" value={editing.draft.address?.line1 || ''} maxLength={200} onChange={event => changeAddress({ line1: event.target.value })} /></label>
          <label className="block text-xs">{copy.line2}<input className={field} data-testid="entity-address-line2" value={editing.draft.address?.line2 || ''} maxLength={200} onChange={event => changeAddress({ line2: event.target.value || undefined })} /></label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="block text-xs">{copy.city}<input className={field} data-testid="entity-address-city" value={editing.draft.address?.city || ''} maxLength={100} onChange={event => changeAddress({ city: event.target.value || undefined })} /></label>
            <label className="block text-xs">{copy.region}<input className={field} data-testid="entity-address-region" value={editing.draft.address?.region || ''} maxLength={100} onChange={event => changeAddress({ region: event.target.value || undefined })} /></label>
            <label className="block text-xs">{copy.postal}<input className={field} data-testid="entity-address-postal" value={editing.draft.address?.postalCode || ''} maxLength={40} onChange={event => changeAddress({ postalCode: event.target.value || undefined })} /></label>
          </div>
          <label className="block text-xs">{copy.countryAddress}<input className={field} data-testid="entity-address-country" value={editing.draft.address?.country || ''} maxLength={100} onChange={event => changeAddress({ country: event.target.value || undefined })} /></label>
        </fieldset>
        <fieldset className="rounded border p-2 space-y-2"><legend className="text-xs font-semibold">{copy.logoLegend}</legend>
          <input type="file" accept="image/png,image/jpeg" data-testid="entity-logo-input" className="text-xs" onChange={event => pickLogo(event.target.files?.[0])} />
          {editing.draft.logoDataUrl && <div className="flex items-center gap-2"><img src={editing.draft.logoDataUrl} alt={`${copy.logo} preview`} data-testid="entity-logo-preview" className="max-h-10 max-w-[140px] border border-[var(--line)] rounded bg-white p-1" /><button type="button" onClick={() => change({ ...editing.draft, logoDataUrl: undefined })} data-testid="entity-logo-remove" className="min-h-11 border rounded px-3 text-xs">{copy.removeLogo}</button></div>}
        </fieldset>
        <button type="submit" data-testid="entity-profile-save" className="min-h-11 border rounded px-3">{busy ? copy.saving : copy.save}</button>
      </fieldset>
      <button type="button" disabled={busy} onClick={() => { setEditing(null); setError(''); }} data-testid="entity-profile-cancel" className="min-h-11 border rounded px-3">{copy.cancel}</button>
    </form>}
    {error && <p role="alert" data-testid="entity-profile-error">{error}</p>}
    <p role="status" data-testid="entity-profile-notice">{notice}</p>
  </section>;
}
