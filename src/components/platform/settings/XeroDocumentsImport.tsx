/**
 * E-28: Settings → Import data → **Xero invoices and bills**.
 *
 * Reads a Xero "Sales invoices" or "Bills" CSV in the browser, matches every contact to an existing
 * customer/vendor and every account code to the chart of accounts, shows what will be created, and
 * saves the documents as **drafts** (`status: 'draft'`, `posted: false`). A draft posts no ledger
 * entries — see src/services/ledgerPost/invoicePosting.ts, which returns before building any line for
 * a draft. Sending, approving and paying stay deliberate steps in Sales / Bills.
 *
 * Xero tracking categories become labels on each line (AI #5 batch, 7 Dec; src/lib/importLineLabels.ts): an
 * invoice line's `dimensions`, a bill split's `dimensions`. A bill's lines are saved as `splits`, the field
 * bills are read and posted from (src/services/ledgerPost/billPosting.ts).
 */
import React, { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AlertCircle, CheckCircle2, FileSpreadsheet, Loader2, Upload } from 'lucide-react';
import { useAuthStore } from '../../../stores/useAuthStore';
import { hasRoleAtLeast, useCurrentRole } from '../../../hooks/useCurrentRole';
import { lineLabelRows, lineLabels, prepareImportLabels, type ImportLabelsOptions } from '../../../lib/importLineLabels';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useEntityOperations } from '../../../hooks/useEntityOperations';
import { formatDate, cn, formatCurrency } from '../../../lib/utils';
import { readXeroDocumentsCsv, type XeroDateOrder, type XeroDocumentKind, type XeroDraftDocument } from '../../../lib/xeroDocumentsImport';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { allSettledWrites } from '../../../lib/serverAction';
import { RowTable } from '../../ui/RowTable';
import { settingsImportWords } from '../../../locales/areas/settings-import';
import { useArea } from '../../../locales/useArea';
import { serverAnswer } from '../../../locales/serverAnswer';
import { fillNodes } from '../../../locales/fillNodes';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';

const KIND_LABEL: Record<XeroDocumentKind, string> = { get invoices() { return settingsImportWords.t('xeroDocumentsImport.salesInvoices'); }, get bills() { return settingsImportWords.t('xeroDocumentsImport.bills'); } };

class PartialSaveError extends Error {
  readonly savedNumbers: string[];
  constructor(message: string, savedNumbers: string[]) {
    super(message);
    this.name = 'PartialSaveError';
    this.savedNumbers = savedNumbers;
  }
}

/** What one draft is saved as. Kept structural so a test can assert the exact record. */
export interface XeroDraftPayload {
  number: string;
  customerId?: string;
  customerName?: string;
  vendorId?: string;
  vendorName?: string;
  date: string;
  dueDate: string;
  reference?: string;
  amountCents: number;
  amountPaidCents: number;
  taxAmountCents: number;
  taxVersion: 2;
  lineSumCents: number;
  pricesIncludeTax: false;
  currency: string;
  /** an invoice's lines */
  items?: Array<XeroItem & { dimensions?: Record<string, string> }>;
  /** a bill's lines: bills keep them as splits */
  splits?: Array<{ description: string; amountCents: number; accountId: string; dimensions?: Record<string, string> }>;
  status: 'draft';
  posted: false;
  metadata: { source: string; importedAt: string };
}

type XeroItem = { id: string; description: string; quantity: number; rateCents: number; amountCents: number; accountId: string };
interface Ready extends XeroDraftDocument {
  contactId: string;
  items: XeroItem[];
}

export interface XeroDocumentsImportProps {
  /** Injected by tests; the screen uses the app's own save path. Returns how many were saved. */
  onSave?: (documents: XeroDraftPayload[]) => Promise<number>;
  /** Injected by tests: where the line labels are read from and written to. */
  labelsIo?: Pick<ImportLabelsOptions, 'readSaved' | 'writes'>;
}

export default function XeroDocumentsImport({ onSave, labelsIo }: XeroDocumentsImportProps) {
  const t = useArea(settingsImportWords);
  const role = useCurrentRole();
  const canImport = role !== 'viewer';
  const canAddLabelType = hasRoleAtLeast(role, 'accountant');
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const currency = workspace?.currency || openBooksCurrency();
  const { addEntity } = useEntityOperations();
  const { loading } = useLedgerCollections('customers', 'vendors', 'invoices', 'bills', 'accounts');

  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const accounts = useLedgerStore(s => s.accounts);

  const [kind, setKind] = useState<XeroDocumentKind>('invoices');
  const [dateOrder, setDateOrder] = useState<XeroDateOrder | ''>('');
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ReturnType<typeof readXeroDocumentsCsv> | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedCount, setSavedCount] = useState<number | null>(null);
  const [labelsAdded, setLabelsAdded] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const readSeq = useRef(0);
  const savingRef = useRef(false);

  const accountByCode = useMemo(() => {
    const map = new Map<string, { id: string }>();
    for (const account of accounts || []) {
      if (account.code) map.set(String(account.code).trim(), { id: account.id });
    }
    return map;
  }, [accounts]);

  const contacts = kind === 'invoices' ? customers : vendors;
  const contactByName = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>();
    for (const contact of contacts || []) {
      const key = String(contact.name || '').trim().toLowerCase();
      if (key && !map.has(key)) map.set(key, { id: contact.id, name: contact.name });
    }
    return map;
  }, [contacts]);

  const existingNumbers = useMemo(
    () => (kind === 'invoices' ? invoices : bills)?.map(doc => String(doc.number || '')).filter(Boolean) || [],
    [kind, invoices, bills],
  );

  /** What would be created, and what stops a document: computed during render, never stored. */
  const preview = useMemo(() => {
    if (!parsed) return { ready: [] as Ready[], payloads: [] as XeroDraftPayload[], blocked: [] as Array<{ number: string; reason: string }>, labelUse: new Map<string, Set<string>>() };
    const ready: Ready[] = [];
    const blocked: Array<{ number: string; reason: string }> = [];
    for (const doc of parsed.documents) {
      const contact = contactByName.get(doc.contactName.trim().toLowerCase());
      if (!contact) {
        blocked.push({ number: doc.number, reason: kind === 'invoices' ? t('xeroDocumentsImport.notCustomersImportCustomerList', { contactName: doc.contactName }) : t('xeroDocumentsImport.notVendorsImportVendorList', { contactName: doc.contactName }) });
        continue;
      }
      const missing = doc.lines.map(line => line.accountCode).filter(code => !accountByCode.has(code));
      if (missing.length) {
        blocked.push({ number: doc.number, reason: t('xeroDocumentsImport.accountCodeNotChartAccounts', { value: [...new Set(missing)].join(', ') }) });
        continue;
      }
      ready.push({
        ...doc,
        contactId: contact.id,
        items: doc.lines.map((line, index) => ({
          id: `${doc.number}-${index + 1}`,
          description: line.description,
          quantity: line.quantity,
          rateCents: line.unitAmountCents,
          amountCents: line.netCents,
          accountId: accountByCode.get(line.accountCode)!.id,
        })),
      });
    }
    // The exact record each draft is saved as. `status: 'draft'` and `posted: false` are what keep
    // the ledger untouched: the posting service returns before building a line for a draft.
    const payloads: XeroDraftPayload[] = ready.map(doc => ({
      number: doc.number,
      ...(kind === 'invoices' ? { customerId: doc.contactId, customerName: doc.contactName } : { vendorId: doc.contactId, vendorName: doc.contactName }),
      date: doc.date,
      dueDate: doc.dueDate,
      ...(doc.reference ? { reference: doc.reference } : {}),
      amountCents: doc.totalCents,
      amountPaidCents: 0,
      taxAmountCents: doc.taxCents,
      taxVersion: 2 as const,
      lineSumCents: doc.netCents,
      pricesIncludeTax: false,
      currency,
      ...(kind === 'invoices' ? { items: doc.items } : { splits: doc.items.map(({ description, amountCents, accountId }) => ({ description, amountCents, accountId })) }),
      status: 'draft' as const,
      posted: false,
      metadata: { source: 'xero-csv', importedAt: new Date().toISOString() },
    }));
    // the tracking categories the lines name, for the check ("Region: North, South")
    // (case-blind, as the labels are matched: "North" and "north" are one value)
    const labelUse = new Map<string, Set<string>>();
    for (const line of ready.flatMap(doc => doc.lines)) {
      for (const pick of line.tracking?.picks ?? []) {
        const label = [...labelUse.keys()].find(known => known.toLowerCase() === pick.label.toLowerCase()) ?? pick.label;
        const values = labelUse.get(label) ?? new Set<string>();
        if (![...values].some(known => known.toLowerCase() === pick.value.toLowerCase())) values.add(pick.value);
        labelUse.set(label, values);
      }
    }
    return { ready, payloads, blocked, labelUse };
  }, [parsed, contactByName, accountByCode, kind, currency, t]);

  /** Each draft's lines with their own labels, once the books have them. */
  const withLineLabels = (payloads: XeroDraftPayload[], plan: Parameters<typeof lineLabels>[0]): XeroDraftPayload[] => payloads.map((payload, d) => {
    const labelsOf = (i: number) => {
      const labels = lineLabels(plan, preview.ready[d]?.lines[i]?.tracking?.picks ?? []);
      return labels ? { dimensions: labels } : {};
    };
    return payload.items ? { ...payload, items: payload.items.map((item, i) => ({ ...item, ...labelsOf(i) })) }
      : { ...payload, splits: (payload.splits ?? []).map((split, i) => ({ ...split, ...labelsOf(i) })) };
  });

  const read = async (file: File) => {
    const mine = ++readSeq.current;
    setError('');
    setSavedCount(null);
    setParsed(null);
    if (!dateOrder) { setError(t('xeroDocumentsImport.chooseDateOrderFileBefore')); return; }
    try {
      const content = await file.text();
      if (mine !== readSeq.current) return;
      const result = readXeroDocumentsCsv(content, {
        kind, dateOrder, currency,
        existingNumbers,
      });
      setFileName(file.name);
      setParsed(result);
      if (!result.documents.length) setError(t('xeroDocumentsImport.noDocumentFileCanBe'));
    } catch (err) {
      if (mine !== readSeq.current) return;
      setFileName(file.name);
      setError(serverAnswer(err instanceof Error ? err.message : String(err)));
    }
  };

  const save = async () => {
    if (!preview.payloads.length || !canImport || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    setLabelsAdded('');
    try {
      // the labels first: a draft line may only name a label value the books have
      const rows = lineLabelRows(preview.ready.flatMap(doc => doc.lines.flatMap(line => (line.tracking ? [line.tracking] : []))));
      const labels = await prepareImportLabels(workspace?.id || '', rows, { canAddLabelType, ...labelsIo });
      const payloads = withLineLabels(preview.payloads, labels.plan);
      const saved = onSave ? await onSave(payloads) : await saveDrafts(payloads);
      setLabelsAdded(labels.summary);
      setSavedCount(saved);
      setParsed(null);
      toast.success(t('xeroDocumentsImport.draftSavedReviewNothingWas', { saved, kindLabel: saved === 1 ? KIND_LABEL[kind].slice(0, -1).toLowerCase() : KIND_LABEL[kind].toLowerCase() }));
    } catch (err) {
      if (err instanceof PartialSaveError) {
        const saved = new Set(err.savedNumbers);
        if (saved.size > 0) {
          setSavedCount(saved.size);
          setParsed(prev => prev ? { ...prev, documents: prev.documents.filter(doc => !saved.has(doc.number)) } : prev);
        }
      }
      setError(serverAnswer(err instanceof Error ? err.message : String(err)));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  /**
   * Writes every draft, then reports exactly which ones failed (src/lib/serverAction.ts,
   * allSettledWrites). A loop that awaited one write at a time could report "done" for half a
   * batch — and the repo's bug-pattern guard rightly refuses it.
   */
  async function saveDrafts(documents: XeroDraftPayload[]): Promise<number> {
    const { done, failures } = await allSettledWrites(documents, async payload => {
      const ref = await addEntity(kind === 'invoices' ? 'invoices' : 'bills', payload);
      if (!ref) throw new Error(t('xeroDocumentsImport.wasNotSaved', { number: payload.number }));
      return ref;
    });
    if (failures.length) {
      const numbers = failures.slice(0, 3).map(failure => failure.item.number).join(', ');
      throw new PartialSaveError(
        t('xeroDocumentsImport.draftsPartlySaved', {
          saved: done.length, total: documents.length, failed: failures.length, numbers: failures.length > 3 ? `${numbers}, …` : numbers,
        }),
        done.map(entry => entry.item.number),
      );
    }
    return done.length;
  }

  const money = (cents: number) => formatCurrency(cents, currency);
  const totals = preview.ready.reduce((sum, doc) => ({ net: sum.net + doc.netCents, tax: sum.tax + doc.taxCents, total: sum.total + doc.totalCents }), { net: 0, tax: 0, total: 0 });

  return (
    <section className="ledger-card p-6 bg-[var(--surface)] border border-[var(--line)] rounded-2xl space-y-4" aria-labelledby="xero-documents-title">
      <div className="flex items-start gap-3">
        <FileSpreadsheet size={18} aria-hidden="true" className="text-[var(--brass-text)] mt-0.5" />
        <div>
          <h2 id="xero-documents-title" className="text-sm font-bold text-[var(--text)]">{t('xeroDocumentsImport.xeroInvoicesBills')}</h2>
          <p className="text-xs text-[var(--muted)]">
            {fillNodes(t('xeroDocumentsImport.readXeroCsvIntoReview'), { salesInvoices: <em>{t('xeroDocumentsImport.salesInvoices')}</em>, bills: <em>{t('xeroDocumentsImport.bills')}</em>, drafts: <strong>{t('xeroDocumentsImport.drafts')}</strong> })}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label className="text-xs font-semibold text-[var(--muted)]">{t('xeroDocumentsImport.documentType')}
          <select aria-label={t('xeroDocumentsImport.xeroDocumentType')} value={kind} onChange={e => { readSeq.current++; setKind(e.target.value as XeroDocumentKind); setFileName(''); setParsed(null); setError(''); setSavedCount(null); }} disabled={saving} className="input-field mt-1 w-full min-h-11 px-3 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-sm text-[var(--text)]">
            <option value="invoices">{t('xeroDocumentsImport.salesInvoices')}</option>
            <option value="bills">{t('xeroDocumentsImport.bills')}</option>
          </select>
        </label>
        <label className="text-xs font-semibold text-[var(--muted)]">{t('xeroDocumentsImport.dateOrderFile')}
          <select aria-label={t('xeroDocumentsImport.xeroDateOrder')} value={dateOrder} onChange={e => { readSeq.current++; setDateOrder(e.target.value as XeroDateOrder | ''); setFileName(''); setParsed(null); setError(''); }} disabled={saving} className="input-field mt-1 w-full min-h-11 px-3 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-sm text-[var(--text)]">
            <option value="">{t('xeroDocumentsImport.chooseBeforeUploading')}</option>
            <option value="dmy">{t('xeroDocumentsImport.dayMonthYear3112')}</option>
            <option value="mdy">{t('xeroDocumentsImport.monthDayYear1231')}</option>
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={inputRef}
          type="file"
          accept=".csv,text/csv"
          aria-label={t('xeroDocumentsImport.xeroCsvFile')}
          className="hidden"
          disabled={saving || !canImport}
          onChange={e => { const file = e.target.files?.[0]; if (file) void read(file); e.target.value = ''; }}
        />
        <button type="button" onClick={() => inputRef.current?.click()} disabled={saving || !canImport || loading} aria-busy={saving || loading || undefined} className="inline-flex items-center gap-2 px-4 py-2 bg-[var(--surface)] text-[var(--text)] rounded-xl text-xs font-semibold uppercase tracking-wider hover:bg-[var(--elevated)] disabled:opacity-50">
          <Upload size={14} aria-hidden="true" /> {t('xeroDocumentsImport.uploadXeroCsv')}
        </button>
        {loading && <span className="text-xs text-[var(--muted)] inline-flex items-center gap-1"><Loader2 size={12} className="animate-spin" aria-hidden="true" /> {t('xeroDocumentsImport.loadingYourLists')}</span>}
        {!canImport && <span className="text-xs text-[var(--neg)]">{t('xeroDocumentsImport.viewerCannotImportDocuments')}</span>}
        {fileName && <span className="text-xs text-[var(--muted)]">{fileName}</span>}
      </div>

      {error && <p role="alert" className="text-sm text-[var(--neg)] inline-flex items-start gap-2"><AlertCircle size={15} aria-hidden="true" className="mt-0.5" />{error}</p>}

      {parsed && (
        <div className="space-y-3">
          <div className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3" aria-live="polite">
            <p className="text-xs text-[var(--text)]">
              {preview.ready.length === 1 ? t('xeroDocumentsImport.1DraftDocumentReady') : fillNodes(t('xeroDocumentsImport.draftDocumentsReady'), { count: <strong>{preview.ready.length}</strong> })}
              {preview.blocked.length > 0 && <> {fillNodes(t('xeroDocumentsImport.blocked'), { count: <strong>{preview.blocked.length}</strong> })}</>}
              {parsed.skipped.length > 0 && <> {fillNodes(t('xeroDocumentsImport.skipped'), { count: <strong>{parsed.skipped.length}</strong> })}</>}
              {' '}{t('xeroDocumentsImport.netTaxTotal', { amount: money(totals.net), amount2: money(totals.tax), amount3: money(totals.total) })}
            </p>
            {preview.labelUse.size > 0 && (
              <p className="text-xs text-[var(--text)] mt-1" data-testid="xero-line-labels">
                {t(canAddLabelType ? 'xeroDocumentsImport.lineLabelsFromXeroTracking' : 'xeroDocumentsImport.lineLabelsFromXeroTracking2', { value: [...preview.labelUse].map(([label, values]) => `${label}: ${[...values].join(', ')}`).join('; ') })}
              </p>
            )}
          </div>

          {preview.ready.length > 0 && (
            <div className="overflow-x-auto">
              <RowTable
                rowHeaderColumn={false}
                rowClassName="border-t border-[var(--line)]"
                caption={(<>{t('xeroDocumentsImport.draftsWillBeCreated')}</>)}
                rows={preview.ready}
                rowKey={doc => doc.number}
                headRowClassName="text-left text-[var(--muted)]"
                bodyClassName=""
                columns={[
                  { header: t('xeroDocumentsImport.number'), className: "py-1 pr-3 font-semibold text-[var(--text)]", headClassName: "py-1 pr-3", cell: (doc) => doc.number },
                  { header: kind === 'invoices' ? t('xeroDocumentsImport.customer') : t('xeroDocumentsImport.vendor'), className: "py-1 pr-3 text-[var(--text)]", headClassName: "py-1 pr-3", cell: (doc) => doc.contactName },
                  { header: t('importIifTransactions.date'), className: "py-1 pr-3", headClassName: "py-1 pr-3", cell: (doc) => formatDate(doc.date) },
                  { header: t('xeroDocumentsImport.due'), className: "py-1 pr-3", headClassName: "py-1 pr-3", cell: (doc) => formatDate(doc.dueDate) },
                  { header: t('xeroDocumentsImport.lines'), align: 'right', className: "py-1 pr-3", headClassName: "py-1 pr-3", cell: (doc) => doc.lines.length },
                  { header: t('xeroDocumentsImport.net'), align: 'right', className: "py-1 pr-3", headClassName: "py-1 pr-3", cell: (doc) => money(doc.netCents) },
                  { header: t('xeroDocumentsImport.tax'), align: 'right', className: "py-1 pr-3", headClassName: "py-1 pr-3", cell: (doc) => money(doc.taxCents) },
                  { header: t('xeroDocumentsImport.total'), align: 'right', className: "py-1 font-semibold text-[var(--text)]", headClassName: "py-1", cell: (doc) => money(doc.totalCents) },
                ]}
              />
            </div>
          )}

          {(preview.blocked.length > 0 || parsed.skipped.length > 0) && (
            <ul className="text-xs space-y-1" aria-label={t('xeroDocumentsImport.documentsWillNotBeImported')}>
              {preview.blocked.map(entry => (
                <li key={`blocked-${entry.number}`} className="text-[var(--neg)]"><strong>{entry.number}</strong>: {serverAnswer(entry.reason)}</li>
              ))}
              {parsed.skipped.map(entry => (
                <li key={`skipped-${entry.number}-${entry.row}`} className="text-[var(--muted)]">{fillNodes(t('xeroDocumentsImport.row'), { number: <strong>{entry.number}</strong>, row: entry.row, reason: entry.reason })}</li>
              ))}
            </ul>
          )}

          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || !canImport || preview.ready.length === 0}
            aria-busy={saving || undefined}
            className={cn('inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold uppercase tracking-wider',
              'bg-[var(--brass)] text-[var(--on-brass)] hover:opacity-90 disabled:opacity-50')}
          >
            {saving ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <CheckCircle2 size={14} aria-hidden="true" />}
            {saving ? t('xeroDocumentsImport.savingDrafts') : preview.ready.length === 1 ? t('xeroDocumentsImport.save1DraftDocument') : t('xeroDocumentsImport.saveDraftDocuments', { count: preview.ready.length })}
          </button>
        </div>
      )}

      {savedCount !== null && (
        <p role="status" className="text-sm text-[var(--pos)]">
          {savedCount === 1 ? t('xeroDocumentsImport.1DraftDocumentSaved') : t('xeroDocumentsImport.draftDocumentsSaved', { savedCount })}{labelsAdded ? ` ${t('xeroDocumentsImport.labelsAdded', { labelsAdded })}` : ''}{kind === 'invoices' ? ` ${t('xeroDocumentsImport.reviewThemSalesThenSend')}` : ` ${t('xeroDocumentsImport.reviewThemBillsThenSend')}`}
        </p>
      )}
    </section>
  );
}
