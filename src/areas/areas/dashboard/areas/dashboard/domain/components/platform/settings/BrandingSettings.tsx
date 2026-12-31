import { BRAND_NAME } from '../../../config/brand';
import React, { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Palette, FileText, Trash2 } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { getIdToken } from '../../../firebase';
import { BRANDED_DOCUMENTS, BRANDED_DOCUMENT_LABELS, DEFAULT_BRAND_COLOR, DOCUMENT_STYLES, MAX_LOGO_BYTES } from '../../../lib/brandingConstants';
import type { WorkspaceBranding } from '../../../lib/brandingConstants';
import { DOCUMENT_LANGUAGE_CHOICES } from '../../../lib/documentLanguage';
import { clearDirtyTracking, registerUnsavedWorkGuard } from '../../../lib/pwaUpdateManager';
import { runCommand } from '../../../lib/runCommand';
import FileField from '../../ui/FileField';
import { HowToPayFields } from '../../../areas/sales/ui/HowToPayFields';
import { settingsWords } from '../../../locales/areas/settings';
import { useArea } from '../../../locales/useArea';
import { serverAnswer } from '../../../locales/serverAnswer';

/**
 * Settings → Branding (Y-11…Y-14, Y-33, Y-34): logo, colour, address, footer and default terms for
 * each document type, and the payment QR code on invoices. "Preview PDF" shows a sample invoice
 * with the choices on screen; "Save" stores them (owners and accountants; the server checks the
 * logo). Every PDF the app makes uses them (src/server/services/pdfService.ts).
 */

const inputClass = 'w-full px-3 py-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]';

/** Saves the branding; the answer is the branding as stored, which is what the editor then shows. */
function saveBranding(workspaceId: string, branding: WorkspaceBranding) {
  return runCommand<{ branding: WorkspaceBranding }>({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/branding`,
    method: 'PUT',
    body: { branding },
  });
}

/**
 * The preview is a **PDF**, not JSON, so it stays a plain fetch: `runCommand` reads an answer as JSON, and the
 * blob is the point of this call. `brandingPdfFailure` is the same "what do I tell the person" question for it.
 */
async function previewBranding(workspaceId: string, branding: WorkspaceBranding) {
  return fetch(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/branding/preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await getIdToken()}` },
    body: JSON.stringify({ branding }),
  });
}

async function brandingPdfFailure(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => ({}));
  return serverAnswer(body.message) || fallback;
}

/** Workspace document branding settings editor (logo, color, address, footer, terms, and PDF preview). */
export default function BrandingSettings() {
  // a new workspace starts a new editor: its draft is never the previous workspace's
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  return <BrandingSettingsContent key={workspaceId || 'none'} />;
}

function BrandingSettingsContent() {
  const t = useArea(settingsWords);
  const formId = useId();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const workspaces = useAuthStore(s => s.workspaces);
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const role = useCurrentRole();
  const canEdit = role === 'owner' || role === 'accountant';
  const [draft, setDraft] = useState<WorkspaceBranding>(() => workspace?.branding || {});
  const [busy, setBusy] = useState<'save' | 'preview' | null>(null);
  const panelRef = useRef<HTMLElement>(null);
  const dirty = Boolean(workspace) && JSON.stringify(draft) !== JSON.stringify(workspace?.branding || {});
  useEffect(() => (dirty ? registerUnsavedWorkGuard(() => true) : undefined), [dirty]);

  const set = (fields: Partial<WorkspaceBranding>) => setDraft(d => ({ ...d, ...fields }));
  const setTerms = (type: typeof BRANDED_DOCUMENTS[number], text: string) => setDraft(d => ({ ...d, terms: { ...(d.terms || {}), [type]: text } }));

  const pickLogo = (file: File | undefined) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg'].includes(file.type)) { toast.error(t('brandingProfilesSettings.usePngJpegImageLogo')); return; }
    if (file.size > MAX_LOGO_BYTES) { toast.error(t('brandingProfilesSettings.logoKbUseOneUnder', { count: Math.round(file.size / 1000), maxLogoBytes: MAX_LOGO_BYTES / 1000 })); return; }
    const reader = new FileReader();
    reader.onload = () => set({ logoDataUrl: String(reader.result) });
    reader.onerror = () => toast.error(t('brandingProfilesSettings.imageCouldNotBeRead'));
    reader.readAsDataURL(file);
  };

  const save = async () => {
    if (!workspace?.id) return;
    setBusy('save');
    try {
      const { branding } = await saveBranding(workspace.id, draft);
      setWorkspaces(workspaces.map(w => (w.id === workspace.id ? { ...w, branding } : w)));
      setDraft(branding);
      clearDirtyTracking(panelRef.current);
      toast.success(t('brandingSettings.brandingSavedNewPdfsUse'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('brandingSettings.brandingCouldNotBeSaved'));
    } finally {
      setBusy(null);
    }
  };

  const preview = async () => {
    if (!workspace?.id) return;
    // opened before the request so the browser doesn't block it as a pop-up
    const tab = window.open('', '_blank');
    setBusy('preview');
    try {
      const res = await previewBranding(workspace.id, draft);
      if (!res.ok) throw new Error(await brandingPdfFailure(res, t('brandingSettings.previewCouldNotBeMade')));
      const url = URL.createObjectURL(await res.blob());
      if (tab) tab.location.href = url; else window.location.assign(url);
    } catch (err) {
      tab?.close();
      toast.error(err instanceof Error ? err.message : t('brandingSettings.previewCouldNotBeMade'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section ref={panelRef} className="ledger-card p-6 md:p-8 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-6" aria-labelledby={`${formId}-title`}>
      <div className="flex items-start gap-3">
        <Palette aria-hidden="true" className="w-5 h-5 text-[var(--brass-text)] mt-1" />
        <div>
          <h2 id={`${formId}-title`} className="text-lg font-bold text-[var(--text)]">{t('brandingSettings.brandingDocuments')}</h2>
          <p className="text-xs text-[var(--muted)]">{t('brandingSettings.logoColourAddressFooterTerms')}</p>
        </div>
      </div>
      {!canEdit && <p role="status" className="text-xs text-[var(--muted)]">{t('brandingSettings.onlyOwnersAccountantsCanChange')}</p>}

      <fieldset disabled={!canEdit} className="space-y-5">
        <div className="grid gap-4 md:grid-cols-2">
          <div className="space-y-2">
            <label htmlFor={`${formId}-logo`} className="block text-xs font-semibold text-[var(--text)]">{t('brandingProfilesSettings.logoPngJpegUpKb', { maxLogoBytes: MAX_LOGO_BYTES / 1000 })}</label>
            <FileField id={`${formId}-logo`} accept="image/png,image/jpeg" onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; pickLogo(file); }} className="text-xs" />
            {draft.logoDataUrl && (
              <div className="flex items-center gap-3">
                <img src={draft.logoDataUrl} alt={t('brandingProfilesSettings.logoPreview')} className="max-h-14 max-w-[160px] border border-[var(--line)] rounded bg-white p-1" />
                <button type="button" onClick={() => set({ logoDataUrl: '' })} className="inline-flex items-center gap-1 text-xs text-[var(--neg)]">
                  <Trash2 aria-hidden="true" className="w-3.5 h-3.5" /> {t('brandingProfilesSettings.removeLogo')}
                </button>
              </div>
            )}
          </div>
          <div className="space-y-2">
            <label htmlFor={`${formId}-color`} className="block text-xs font-semibold text-[var(--text)]">{t('brandingProfilesSettings.brandColour')}</label>
            <div className="flex items-center gap-2">
              <input id={`${formId}-color`} type="color" value={draft.color || DEFAULT_BRAND_COLOR} onChange={e => set({ color: e.target.value.toUpperCase() })} className="h-9 w-14 rounded border border-[var(--line)]" />
              <span className="font-mono text-xs text-[var(--muted)]">{(draft.color || DEFAULT_BRAND_COLOR).toUpperCase()}</span>
            </div>
          </div>
        </div>

        <div>
          <label htmlFor={`${formId}-company`} className="block text-xs font-semibold mb-1 text-[var(--text)]">{t('brandingProfilesSettings.companyName')}</label>
          <input id={`${formId}-company`} type="text" dir="auto" maxLength={120} value={draft.companyName || ''} placeholder={workspace?.name || ''} onChange={e => set({ companyName: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')} />
          <p className="mt-1 text-xs text-[var(--muted)]">{t('brandingProfilesSettings.companyNameWhere')}</p>
        </div>
        <div>
          <label htmlFor={`${formId}-reply-to`} className="block text-xs font-semibold mb-1 text-[var(--text)]">{t('brandingSettings.replyToEmail')}</label>
          <input id={`${formId}-reply-to`} type="email" dir="ltr" maxLength={254} value={draft.replyToEmail || ''} placeholder={t('brandingSettings.replyToEmailPlaceholder')} onChange={e => set({ replyToEmail: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')} />
          <p className="mt-1 text-xs text-[var(--muted)]">{t('brandingSettings.repliesGoHere')}</p>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor={`${formId}-address`} className="block text-xs font-semibold mb-1 text-[var(--text)]">{t('brandingProfilesSettings.addressUnderCompanyName')}</label>
            <textarea id={`${formId}-address`} rows={3} maxLength={300} value={draft.address || ''} onChange={e => set({ address: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')} placeholder={t('brandingSettings.12HighStreetLondonEc1a')} />
          </div>
          <div>
            <label htmlFor={`${formId}-footer`} className="block text-xs font-semibold mb-1 text-[var(--text)]">{t('brandingProfilesSettings.footerEveryPage')}</label>
            <textarea id={`${formId}-footer`} rows={3} maxLength={300} value={draft.footer || ''} onChange={e => set({ footer: e.target.value })} className={['input-field', inputClass].filter(Boolean).join(' ')} placeholder={t('brandingSettings.bankDetailsRegistrationNumberThank')} />
          </div>
        </div>

        <HowToPayFields value={draft.howToPay} onChange={howToPay => set({ howToPay })} />

        <div className="space-y-3">
          <h3 className="text-sm font-bold text-[var(--text)] flex items-center gap-2"><FileText aria-hidden="true" className="w-4 h-4" /> {t('brandingSettings.termsPrintedEnd')}</h3>
          {BRANDED_DOCUMENTS.map(type => (
            <div key={type}>
              <label htmlFor={`${formId}-terms-${type}`} className="block text-xs font-semibold mb-1 text-[var(--text)]">{BRANDED_DOCUMENT_LABELS[type]}</label>
              <textarea id={`${formId}-terms-${type}`} rows={2} maxLength={2000} value={draft.terms?.[type] || ''} onChange={e => setTerms(type, e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')} />
            </div>
          ))}
        </div>

        <label className="flex items-center gap-2 text-sm text-[var(--text)]">
          <input type="checkbox" checked={draft.showPaymentQr !== false} onChange={e => set({ showPaymentQr: e.target.checked })} />
          {t('brandingSettings.printQrCodePaymentPage')}
        </label>
        <div>
          <label htmlFor={`${formId}-style`} className="block text-xs font-semibold mb-1 text-[var(--text)]">{t('brandingSettings.pageStyle')}</label>
          <select id={`${formId}-style`} value={draft.style || 'classic'} onChange={e => set({ style: e.target.value as WorkspaceBranding['style'] })} className={['input-field', inputClass].filter(Boolean).join(' ')}>
            {DOCUMENT_STYLES.map(st => <option key={st.value} value={st.value}>{st.label}</option>)}
          </select>
        </div>
        <label className="flex items-center gap-2 text-sm text-[var(--text)]">
          <input type="checkbox" checked={draft.hideQuantity === true} onChange={e => set({ hideQuantity: e.target.checked })} />
          {t('brandingSettings.leaveOutQuantityColumnAmounts')}
        </label>
        <label className="flex items-center gap-2 text-sm text-[var(--text)]">
          <input type="checkbox" checked={draft.hidePoweredBy !== true} onChange={e => set({ hidePoweredBy: !e.target.checked })} />
          {t('brandingSettings.showSmallSentLineCustomer', { product: BRAND_NAME })}
        </label>
        <div>
          <label htmlFor={`${formId}-language`} className="block text-xs font-semibold mb-1 text-[var(--text)]">{t('brandingSettings.languagePrintedWordsTitlesLabels')}</label>
          <select id={`${formId}-language`} value={draft.language || 'en'} onChange={e => set({ language: e.target.value as WorkspaceBranding['language'] })} className={['input-field', inputClass].filter(Boolean).join(' ')}>
            {DOCUMENT_LANGUAGE_CHOICES.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
          </select>
          <p className="mt-1 text-xs text-[var(--muted)]">{t('brandingSettings.customerCanHaveTheirOwn')}</p>
        </div>
      </fieldset>

      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={preview} disabled={busy !== null || !workspace?.id} className="px-4 py-2 rounded-lg border border-[var(--line)] text-sm font-semibold disabled:opacity-50">
          {busy === 'preview' ? t('brandingSettings.preparing') : t('brandingSettings.previewPdf')}
        </button>
        {canEdit && (
          <button type="button" onClick={save} disabled={busy !== null || !workspace?.id} className="px-4 py-2 rounded-lg bg-[var(--brass)] text-[var(--ink)] text-sm font-bold disabled:opacity-50">
            {busy === 'save' ? t('alertsSettings.saving') : t('brandingProfilesSettings.saveBranding')}
          </button>
        )}
      </div>
    </section>
  );
}
