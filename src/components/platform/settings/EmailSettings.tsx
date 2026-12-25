import React, { useEffect, useMemo, useRef, useState, useId } from 'react';
import ApprovalDelegatePanel from './ApprovalDelegatePanel';
import { toast } from 'sonner';
import { Mail, RotateCcw } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { saveWorkspaceSettings } from '../../../lib/workspaceSettingsSave';
import { clearDirtyTracking, registerUnsavedWorkGuard } from '../../../lib/pwaUpdateManager';
import {
  EMAIL_TEMPLATE_KEYS, MAX_BODY, MAX_SUBJECT, PLACEHOLDERS, TEMPLATE_LABELS,
  TEMPLATE_LANGUAGE_CHOICES, TEMPLATE_LANGUAGE_LABELS, defaultTemplateForLanguage,
  renderEmail, resolveTemplate, unknownPlaceholders } from '../../../lib/emailTemplates';
import type { EmailTemplateKey, EmailTemplates, TemplateLanguage } from '../../../lib/emailTemplates';
import { normalizeReminderSettings } from '../../../lib/reminders';
import { approvalLimitUnits, normalizeInvoiceApproval, normalizePoApproval, parseApprovalLimit } from '../../../lib/invoiceApproval';
import { DEFAULT_BILL_LIMIT_CENTS, raisedClaimsWait } from '../../../lib/billApproval';
import { getCurrencyDivisor, parseAmountToCents } from '../../../lib/moneyFormat';
import { formatCurrency } from '../../../lib/utils';
import { settingsWords } from '../../../locales/areas/settings';
import { BASE_LANGUAGE } from '../../../locales/config';
import { directionOf } from '../../../lib/i18n/uiLanguage';
import { useArea } from '../../../locales/useArea';

/**
 * Settings → Emails & Reminders: the texts of the emails sent to customers (K-08, A-132 per-language
 * variants), with a live preview, the automatic payment reminder schedule (BE-01, K-26), the invoice
 * approval limit (BE-04) and the purchase-order approval threshold (A-120). Owners and accountants edit.
 */

const SAMPLE = {
  company: 'Your Company', customer: 'Acme Ltd', vendor: 'Paper Co', number: 'INV-1042',
  amount: '$1,250.00', amount_due: '$750.00', due_date: '2026-10-15', days_overdue: '14',
  payment_date: '2026-10-23', paid_bills: 'BILL-204 ($1,250.00)', link: 'https://example.com/i/sample' };

const inputClass = 'min-h-11 w-full px-3 py-2 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]';

/** N-11: the bill limit stored on `invoiceApproval` in minor units; 0 when none is stored (the default applies). */
function storedBillCents(invoiceApproval: unknown): number {
  const raw = (invoiceApproval && typeof invoiceApproval === 'object'
    ? invoiceApproval as { billThresholdCents?: unknown }
    : {}).billThresholdCents;
  const cents = Number(raw);
  return Number.isFinite(cents) && cents > 0 ? Math.round(cents) : 0;
}

/**
 * N-11 (Codex P1 on #1160): the bill limit is read and typed in the units of the books' currency —
 * yen has no decimals and the dinar has three, so a fixed ×100/÷100 would store ¥500,000 for "5000".
 */
function billLimitUnits(cents: number, currency?: string): string {
  return cents > 0 ? String(cents / getCurrencyDivisor(currency)) : '';
}

/** The text a person typed as minor units of the books' currency (blank or nonsense is 0, the default). */
function parseBillLimit(text: unknown, currency?: string): number {
  const cleaned = String(text ?? '').replace(/[^0-9.,-]/g, '').replace(/,/g, '');
  const units = Number.parseFloat(cleaned);
  return Number.isFinite(units) && units > 0 ? parseAmountToCents(String(units), { currency }) : 0;
}

/** Never carry settings drafts or late save effects across identities or workspaces. */
export default function EmailSettings() {
  const uid = useAuthStore(s => s.user?.uid);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const scopeVersion = useRef(0);
  const [version, setVersion] = useState(0);
  useEffect(() => useAuthStore.subscribe((next, previous) => {
    if (next.user?.uid !== previous.user?.uid || next.currentWorkspaceId !== previous.currentWorkspaceId || next.isGuest !== previous.isGuest) {
      scopeVersion.current += 1;
      setVersion(scopeVersion.current);
    }
  }), []);
  return <EmailSettingsContent key={JSON.stringify([uid, workspaceId, guest, version])} scopeVersion={scopeVersion} />;
}

/** Workspace email templates, automatic payment reminders, and invoice/PO approval rules editor. */
function EmailSettingsContent({ scopeVersion }: { scopeVersion: React.RefObject<number> }) {
  const t = useArea(settingsWords);
  const formId = useId();
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const setWorkspaces = useAuthStore(s => s.setWorkspaces);
  const role = useCurrentRole();
  const canEdit = role === 'owner' || role === 'accountant';
  const templatesSectionRef = useRef<HTMLElement>(null);
  const remindersSectionRef = useRef<HTMLElement>(null);
  const approvalRulesRef = useRef<HTMLDivElement>(null);

  const [key, setKey] = useState<EmailTemplateKey>('invoice');
  const [lang, setLang] = useState<TemplateLanguage>('en');
  const [drafts, setDrafts] = useState<EmailTemplates>(() => workspace?.emailTemplates || {});
  const [reminders, setReminders] = useState(() => normalizeReminderSettings(workspace?.reminderSettings));
  const [approval, setApproval] = useState(() => normalizeInvoiceApproval(workspace?.invoiceApproval));
  const [limitText, setLimitText] = useState(() => approvalLimitUnits(normalizeInvoiceApproval(workspace?.invoiceApproval).thresholdCents, workspace?.currency));
  const [poApproval, setPoApproval] = useState(() => normalizePoApproval(workspace?.invoiceApproval));
  const [poLimitText, setPoLimitText] = useState(() => approvalLimitUnits(normalizePoApproval(workspace?.invoiceApproval).thresholdCents, workspace?.currency));
  // N-11: the bill limit's *stored* value (0 = none stored): an empty box means the default,
  // so a save that never touched bills does not write a billThresholdCents that was not there.
  const [billLimitText, setBillLimitText] = useState(() => billLimitUnits(storedBillCents(workspace?.invoiceApproval), workspace?.currency));
  const [claimsWait, setClaimsWait] = useState(() => raisedClaimsWait(workspace?.invoiceApproval));
  const [daysText, setDaysText] = useState(() => normalizeReminderSettings(workspace?.reminderSettings).daysAfterDue.join(', '));
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const captureSession = () => {
    const { user, currentWorkspaceId, isGuest } = useAuthStore.getState();
    const version = scopeVersion.current;
    return () => mounted.current && scopeVersion.current === version && useAuthStore.getState().user?.uid === user?.uid
      && useAuthStore.getState().currentWorkspaceId === currentWorkspaceId && useAuthStore.getState().isGuest === isGuest;
  };

  const savedTemplatesJson = JSON.stringify(workspace?.emailTemplates || {});
  const savedReminders = normalizeReminderSettings(workspace?.reminderSettings);
  const savedApproval = normalizeInvoiceApproval(workspace?.invoiceApproval);
  const savedPoApproval = normalizePoApproval(workspace?.invoiceApproval);
  const savedBillCents = storedBillCents(workspace?.invoiceApproval);
  const hasUnsavedEmailEdits = Boolean(workspace?.id) && (
    JSON.stringify(drafts) !== savedTemplatesJson ||
    reminders.enabled !== savedReminders.enabled ||
    Boolean(reminders.thankYou) !== Boolean(savedReminders.thankYou) ||
    Boolean(reminders.monthlyStatements) !== Boolean(savedReminders.monthlyStatements) ||
    daysText !== savedReminders.daysAfterDue.join(', ') ||
    approval.enabled !== savedApproval.enabled ||
    limitText !== approvalLimitUnits(savedApproval.thresholdCents, workspace?.currency) ||
    poApproval.enabled !== savedPoApproval.enabled ||
    poLimitText !== approvalLimitUnits(savedPoApproval.thresholdCents, workspace?.currency) ||
    billLimitText !== billLimitUnits(savedBillCents, workspace?.currency) ||
    claimsWait !== raisedClaimsWait(workspace?.invoiceApproval)
  );

  useEffect(() => (hasUnsavedEmailEdits ? registerUnsavedWorkGuard(() => true) : undefined), [hasUnsavedEmailEdits]);

  const current = resolveTemplate(key, drafts, lang, { useMainWording: false });
  const preview = useMemo(() => renderEmail(current, SAMPLE, { language: lang }), [current, lang]);
  const unknown = unknownPlaceholders(`${current.subject} ${current.body}`);

  const save = async (fields: Record<string, unknown>, message: string, sectionContainer?: HTMLElement | null) => {
    if (!workspace?.id || !canEdit || busy.current) return;
    const sameSession = captureSession();
    busy.current = true;
    setSaving(true);
    try {
      await saveWorkspaceSettings(workspace.id, fields);
      if (!sameSession()) return;
      setWorkspaces(useAuthStore.getState().workspaces.map(w => (w.id === workspace.id ? { ...w, ...fields } : w)));
      clearDirtyTracking(sectionContainer ?? null);
      toast.success(message);
    } catch {
      if (sameSession()) toast.error(t('emailSettings.couldNotSaveOwnersAccountants'));
    } finally {
      busy.current = false;
      if (sameSession()) setSaving(false);
    }
  };

  const editTemplate = (field: 'subject' | 'body', value: string) => setDrafts(d => {
    if (lang === BASE_LANGUAGE) {
      return { ...d, [key]: { ...(d[key] || {}), [field]: value } };
    }
    const existingLang = d.byLanguage?.[lang] || {};
    return {
      ...d,
      byLanguage: {
        ...(d.byLanguage || {}),
        [lang]: {
          ...existingLang,
          [key]: { ...(existingLang[key] || {}), [field]: value } } } };
  });

  const resetTemplate = () => setDrafts(d => {
    if (lang === BASE_LANGUAGE) {
      const next: EmailTemplates = { ...d };
      delete next[key];
      if (next.byLanguage?.en?.[key]) {
        const nextEn = { ...next.byLanguage.en };
        delete nextEn[key];
        next.byLanguage = { ...next.byLanguage, en: nextEn };
      }
      return next;
    }
    const nextLang = { ...(d.byLanguage?.[lang] || {}) };
    delete nextLang[key];
    return { ...d, byLanguage: { ...(d.byLanguage || {}), [lang]: nextLang } };
  });

  const hasCustomVariant = (k: EmailTemplateKey) => Boolean(drafts[k] || drafts.byLanguage?.en?.[k] || drafts.byLanguage?.he?.[k]);

  /**
   * BE-04 + A-120 + N-11: invoice, purchase-order and bill approval thresholds stored together on
   * `invoiceApproval`. A limit that is not a positive number keeps the rule off — no threshold is
   * ever guessed. The bill box is saved with them: clearing it writes 0 (back to the default),
   * and a save that never had a bill limit does not invent one.
   */
  const saveApproval = () => {
    const poNext = normalizePoApproval({ poEnabled: poApproval.enabled, poThresholdCents: parseApprovalLimit(poLimitText, workspace?.currency) });
    // the bill box parses in the books' currency (Codex P1 on #1160): "5000" in yen books is ¥5,000
    const billTyped = parseBillLimit(billLimitText, workspace?.currency);
    const includeBill = savedBillCents > 0 || billTyped > 0 || billLimitText.trim() !== '';
    const settings = normalizeInvoiceApproval({
      enabled: approval.enabled,
      thresholdCents: parseApprovalLimit(limitText, workspace?.currency),
      poEnabled: poNext.enabled,
      poThresholdCents: poNext.thresholdCents });
    if (includeBill) settings.billThresholdCents = billTyped;
    // said either way once it was ever chosen: a save that leaves it out keeps what is stored
    if (!claimsWait || !raisedClaimsWait(workspace?.invoiceApproval)) settings.raisedClaimsWait = claimsWait;
    setApproval(settings);
    setLimitText(approvalLimitUnits(settings.thresholdCents, workspace?.currency));
    setPoApproval(poNext);
    setPoLimitText(approvalLimitUnits(poNext.thresholdCents, workspace?.currency));
    setBillLimitText(billLimitUnits(settings.billThresholdCents ?? 0, workspace?.currency));
    const billSentence = settings.billThresholdCents
      ? ` ${t('emailSettings.billsOverWaitOwnerAccountant', { amount: formatCurrency(settings.billThresholdCents, workspace?.currency) })}`
      : includeBill ? ` ${t('emailSettings.billsOverDefaultWaitOwner', { amount: formatCurrency(DEFAULT_BILL_LIMIT_CENTS, workspace?.currency) })}` : '';
    void save({ invoiceApproval: settings }, t(settings.enabled ? 'emailSettings.invoicesOverNowWaitOwners' : 'emailSettings.approvalRulesSaved', { amount: formatCurrency(settings.thresholdCents, workspace?.currency), billSentence }), approvalRulesRef.current);
  };

  const saveReminders = () => {
    const days = daysText.split(/[,\s]+/).filter(Boolean).map(Number);
    const settings = normalizeReminderSettings({ enabled: reminders.enabled, daysAfterDue: days, thankYou: reminders.thankYou, monthlyStatements: reminders.monthlyStatements });
    setReminders(settings);
    setDaysText(settings.daysAfterDue.join(', '));
    void save({ reminderSettings: settings }, `${settings.enabled ? t('emailSettings.remindersDaysAfterDueDate', { daysAfterDue: settings.daysAfterDue.join(', ') }) : t('emailSettings.automaticRemindersOff')} ${settings.thankYou ? t('emailSettings.thankYouEmails') : t('emailSettings.noThankYouEmails')} ${settings.monthlyStatements ? t('emailSettings.monthlyStatements') : ''}`.trim(), remindersSectionRef.current);
  };

  const langDefault = defaultTemplateForLanguage(key, lang);
  const rawDraftValue = lang === BASE_LANGUAGE ? drafts[key] : drafts.byLanguage?.[lang]?.[key];

  return (
    <div className="space-y-8">
      <section ref={templatesSectionRef} className="ledger-card p-6 md:p-8 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-5" aria-labelledby={`${formId}-email-templates`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Mail className="w-5 h-5 text-[var(--brass-text)]" aria-hidden="true" />
            <div>
              <h2 id={`${formId}-email-templates`} className="text-lg font-bold text-[var(--text)]">{t('emailSettings.emailTemplates')}</h2>
              <p className="text-xs text-[var(--muted)]">{t('emailSettings.textEmailsYourCustomersReceive')}</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5" role="group" aria-label={t('emailSettings.templateLanguage')}>
            {TEMPLATE_LANGUAGE_CHOICES.map(code => (
              <button
                key={code}
                type="button"
                aria-pressed={lang === code}
                onClick={() => setLang(code)}
                className={`option-state min-h-11 px-3 py-1.5 rounded-lg text-xs font-semibold border ${lang === code ? '' : 'border-[var(--line)] text-[var(--muted)]'}`}
              >
                {TEMPLATE_LANGUAGE_LABELS[code]}
              </button>
            ))}
          </div>
        </div>

        <div className="flex gap-2 flex-wrap" role="tablist" aria-label={t('emailSettings.emailTemplates')}>
          {EMAIL_TEMPLATE_KEYS.map(k => (
            <button key={k} type="button" role="tab" aria-selected={key === k} onClick={() => setKey(k)}
              className={`option-state min-h-11 px-3 py-1.5 rounded-lg text-xs font-semibold border ${key === k ? '' : 'border-[var(--line)] text-[var(--muted)]'}`}>
              {TEMPLATE_LABELS[k]}{hasCustomVariant(k) ? ' ·' : ''}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-3">
            <div>
              <label htmlFor={`${formId}-tpl-subject`} className="block text-xs font-semibold text-[var(--text)] mb-1">{t('emailSettings.subject', { templateLanguageLabels: TEMPLATE_LANGUAGE_LABELS[lang] })}</label>
              <input id={`${formId}-tpl-subject`} dir={directionOf(lang)} maxLength={MAX_SUBJECT} disabled={!canEdit}
                value={rawDraftValue?.subject ?? langDefault.subject}
                onChange={e => editTemplate('subject', e.target.value)} className={['input-field', inputClass].filter(Boolean).join(' ')} />
            </div>
            <div>
              <label htmlFor={`${formId}-tpl-body`} className="block text-xs font-semibold text-[var(--text)] mb-1">{t('emailSettings.text', { templateLanguageLabels: TEMPLATE_LANGUAGE_LABELS[lang] })}</label>
              <textarea id={`${formId}-tpl-body`} dir={directionOf(lang)} rows={12} maxLength={MAX_BODY} disabled={!canEdit}
                value={rawDraftValue?.body ?? langDefault.body}
                onChange={e => editTemplate('body', e.target.value)} className={`input-field ${inputClass} font-mono text-xs`} />
            </div>
            <p className="text-xs text-[var(--muted)]">{t('emailSettings.youCanUse', { placeholders: PLACEHOLDERS.map(p => `{{${p}}}`).join(' ') })}</p>
            {unknown.length > 0 && <p className="text-xs text-[var(--neg)]" role="alert">{t('emailSettings.unknownWillBeSentAs', { unknown: unknown.map(p => `{{${p}}}`).join(', ') })}</p>}
            {canEdit && (
              <div className="flex gap-2">
                <button type="button" disabled={saving} onClick={() => void save({ emailTemplates: drafts }, t('emailSettings.emailTemplatesSaved'), templatesSectionRef.current)}
                  className="px-4 py-2 rounded-lg bg-[var(--brass)] text-[var(--ink)] text-sm font-bold disabled:opacity-50">{t('emailSettings.saveTemplates')}</button>
                <button type="button" onClick={resetTemplate} className="px-3 py-2 rounded-lg border border-[var(--line)] text-sm text-[var(--text)] inline-flex items-center gap-1.5">
                  <RotateCcw className="w-4 h-4" aria-hidden="true" /> {t('emailSettings.useDefault')}
                </button>
              </div>
            )}
          </div>
          <div className="space-y-2">
            <p className="text-xs font-semibold text-[var(--muted)]">{t('emailSettings.preview', { templateLanguageLabels: TEMPLATE_LANGUAGE_LABELS[lang] })}</p>
            <div dir={preview.dir} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] overflow-hidden">
              <div className="px-4 py-2 border-b border-[var(--line)] text-xs"><strong>{t('emailSettings.subject2')}</strong> {preview.subject}</div>
              {/* The preview HTML is built from escaped text by renderEmail */}
              <div className="text-sm" dangerouslySetInnerHTML={{ __html: preview.html }} />
            </div>
          </div>
        </div>
      </section>

      <section ref={remindersSectionRef} className="ledger-card p-6 md:p-8 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-4" aria-labelledby={`${formId}-reminders`}>
        <div>
          <h2 id={`${formId}-reminders`} className="text-lg font-bold text-[var(--text)]">{t('emailSettings.automaticPaymentReminders')}</h2>
          <p className="text-xs text-[var(--muted)]">{t('emailSettings.customersOverdueInvoiceGetPayment')}</p>
        </div>
        <label htmlFor={`${formId}-enabled`} className="flex items-center gap-2 text-sm text-[var(--text)]">
          <input id={`${formId}-enabled`} type="checkbox" disabled={!canEdit} checked={reminders.enabled} onChange={e => setReminders({ ...reminders, enabled: e.target.checked })} />
          {t('emailSettings.sendRemindersAutomatically')}
        </label>
        <div className="max-w-sm">
          <label htmlFor={`${formId}-reminder-days`} className="block text-xs font-semibold text-[var(--text)] mb-1">{t('emailSettings.daysAfterDueDate')}</label>
          <input id={`${formId}-reminder-days`} disabled={!canEdit} value={daysText} onChange={e => setDaysText(e.target.value)} placeholder="3, 14, 30" className={['input-field', inputClass].filter(Boolean).join(' ')} />
        </div>
        <label htmlFor={`${formId}-thanks`} className="flex items-start gap-2 text-sm text-[var(--text)] pt-2 border-t border-[var(--line)]">
          <input id={`${formId}-thanks`} type="checkbox" className="mt-1" disabled={!canEdit} checked={Boolean(reminders.thankYou)} onChange={e => setReminders({ ...reminders, thankYou: e.target.checked })} />
          <span>
            {t('emailSettings.emailThankYouWhenCustomer')}
            <span className="block text-xs text-[var(--muted)]">{t('emailSettings.usesPaymentReceivedThankYou')}</span>
          </span>
        </label>
        <label htmlFor={`${formId}-statements`} className="flex items-start gap-2 text-sm text-[var(--text)]">
          <input id={`${formId}-statements`} type="checkbox" className="mt-1" disabled={!canEdit} checked={Boolean(reminders.monthlyStatements)} onChange={e => setReminders({ ...reminders, monthlyStatements: e.target.checked })} />
          <span>
            {t('emailSettings.emailEachCustomerTheirStatement')}
            <span className="block text-xs text-[var(--muted)]">{t('emailSettings.customersSomethingOpenUsingCustomer')}</span>
          </span>
        </label>
        {canEdit && (
          <button type="button" disabled={saving} onClick={saveReminders} className="px-4 py-2 rounded-lg bg-[var(--brass)] text-[var(--ink)] text-sm font-bold disabled:opacity-50">{t('emailSettings.saveAutomaticEmails')}</button>
        )}
        {!canEdit && <p className="text-xs text-[var(--muted)]">{t('emailSettings.ownersAccountantsChangeTheseSettings')}</p>}
      </section>

      <section className="ledger-card p-6 md:p-8 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-4" aria-labelledby={`${formId}-approval`}>
        <div ref={approvalRulesRef} className="space-y-4">
          <div>
            <h2 id={`${formId}-approval`} className="text-lg font-bold text-[var(--text)]">{t('emailSettings.approvalBeforeInvoiceGoesOut')}</h2>
            <p className="text-xs text-[var(--muted)]">
              {t('emailSettings.largerInvoiceNotEmailedUntil')}
            </p>
          </div>
          <label htmlFor={`${formId}-approval-on`} className="flex min-h-11 items-center gap-2 text-sm text-[var(--text)]">
            <input id={`${formId}-approval-on`} type="checkbox" disabled={!canEdit} checked={approval.enabled}
              onChange={e => setApproval({ ...approval, enabled: e.target.checked })} />
            {t('emailSettings.requireApprovalInvoicesOverSet')}
          </label>
          <div className="max-w-xs">
            <label htmlFor={`${formId}-approval-limit`} className="block text-xs font-semibold text-[var(--text)] mb-1">
              {t('emailSettings.amount', { currency: workspace?.currency || t('emailSettings.workspaceCurrency') })}
            </label>
            <input id={`${formId}-approval-limit`} inputMode="decimal" disabled={!canEdit || !approval.enabled}
              value={limitText} onChange={e => setLimitText(e.target.value)} placeholder="2000" className={['input-field', inputClass].filter(Boolean).join(' ')} />
          </div>
          <p className="text-xs text-[var(--muted)]">
            {approval.enabled && approval.thresholdCents > 0 ? t('emailSettings.invoicesAboveWaitSignatureTheir', { amount: formatCurrency(approval.thresholdCents, workspace?.currency) }) : t('emailSettings.turnNameAmountHoldBig')}
          </p>

          <div className="pt-4 border-t border-[var(--line)] space-y-3">
            <h3 className="text-sm font-bold text-[var(--text)]">{t('emailSettings.purchaseOrderApprovalThreshold')}</h3>
            <label htmlFor={`${formId}-po-approval-on`} className="flex min-h-11 items-center gap-2 text-sm text-[var(--text)]">
              <input id={`${formId}-po-approval-on`} type="checkbox" disabled={!canEdit} checked={poApproval.enabled}
                onChange={e => setPoApproval({ ...poApproval, enabled: e.target.checked })} />
              {t('emailSettings.requireApprovalPurchaseOrdersOver')}
            </label>
            <div className="max-w-xs">
              <label htmlFor={`${formId}-po-approval-limit`} className="block text-xs font-semibold text-[var(--text)] mb-1">
                {t('emailSettings.purchaseOrderLimit', { currency: workspace?.currency || t('emailSettings.workspaceCurrency') })}
              </label>
              <input id={`${formId}-po-approval-limit`} inputMode="decimal" disabled={!canEdit || !poApproval.enabled}
                value={poLimitText} onChange={e => setPoLimitText(e.target.value)} placeholder="1500" className={['input-field', inputClass].filter(Boolean).join(' ')} />
            </div>
            <p className="text-xs text-[var(--muted)]">
              {poApproval.enabled && poApproval.thresholdCents > 0 ? t('emailSettings.purchaseOrdersAboveWaitApproval', { amount: formatCurrency(poApproval.thresholdCents, workspace?.currency) }) : t('emailSettings.offEveryBookkeeperOrderWaits')}
            </p>
          </div>

          {/* N-11: the bill limit beside the invoice and purchase-order limits */}
          <div className="pt-4 border-t border-[var(--line)] space-y-3">
            <h3 className="text-sm font-bold text-[var(--text)]">
              {t('emailSettings.billsOverAmountWait')}
            </h3>
            <div className="max-w-xs">
              <label htmlFor={`${formId}-bill-limit`} className="block text-xs font-semibold text-[var(--text)] mb-1">
                {workspace?.currency ? t('emailSettings.billsOverIn', { currency: workspace.currency }) : t('emailSettings.billsOverWorkspaceCurrency')}
              </label>
              <input id={`${formId}-bill-limit`} inputMode="decimal" disabled={!canEdit}
                value={billLimitText} onChange={e => setBillLimitText(e.target.value)} placeholder="5000" className={['input-field', inputClass].filter(Boolean).join(' ')} />
            </div>
            <p className="text-xs text-[var(--muted)]">
              {(() => {
                const typed = parseBillLimit(billLimitText, workspace?.currency);
                const amount = formatCurrency(typed > 0 ? typed : DEFAULT_BILL_LIMIT_CENTS, workspace?.currency);
                return t('emailSettings.billAboveCannotBePaid', { amount, defaultAmount: formatCurrency(DEFAULT_BILL_LIMIT_CENTS, workspace?.currency) });
              })()}
            </p>
            <label htmlFor={`${formId}-raised-claims`} className="flex min-h-11 items-center gap-2 text-sm text-[var(--text)]">
              <input id={`${formId}-raised-claims`} type="checkbox" disabled={!canEdit} checked={claimsWait} onChange={e => setClaimsWait(e.target.checked)} />
              {t('emailSettings.raisedClaimsWait')}
            </label>
            <p className="text-xs text-[var(--muted)]">{t('emailSettings.raisedClaimsWaitHint')}</p>
            {!canEdit && <p className="text-xs text-[var(--muted)]">{t('emailSettings.onlyOwnerChangesLimits')}</p>}
          </div>

          {canEdit && (
            <button type="button" disabled={saving} onClick={saveApproval} className="min-h-11 px-4 py-2 rounded-lg bg-[var(--brass)] text-[var(--ink)] text-sm font-bold disabled:opacity-50">{t('emailSettings.saveApprovalRule')}</button>
          )}
          {!canEdit && <p className="text-xs text-[var(--muted)]">{t('emailSettings.ownersAccountantsChangeTheseSettings')}</p>}
        </div>
        {approval.enabled && <ApprovalDelegatePanel captureSession={captureSession} />}
      </section>
    </div>
  );
}
