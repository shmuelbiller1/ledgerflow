import { LinkedRecordBoundary } from '../common/LinkedRecordPage';
import { useKeptState } from '../../hooks/useKeptState';
import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useId } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { FileText, Upload, Search, Trash2, Download, ExternalLink, Paperclip, CheckCircle2, Clock, X, File, Brain, Sparkles, AlertTriangle } from 'lucide-react';
import { safeConfirm, formatCurrency, getLocalDateISO, formatDate } from '../../lib/utils';
import { safeDownloadDocumentUrl, safeEmbeddedDocumentUrl } from '../../lib/documentUrl';
import AsyncButton from '../ui/AsyncButton';
import { collection, query, where, onSnapshot } from '../../lib/db/firestore';
import { mergeUploads } from '../../lib/vaultUploads';
import { saveDocument } from '../../lib/recordWrites';
import { db } from '../../firebase';
import { CloudDocument, Transaction } from '../../types';
import { formatDocDate } from './vaultDate';
import { toast } from 'sonner';
import { aiService } from '../../services/aiService';
import { useTimeout } from '../../hooks/useTimeout';
import {
  applyDocumentFilters, buildScannedOcrText, documentCounts, documentMonths, documentOcrMatchSnippet,
  documentOwnerLabel, documentFileType, DOCUMENT_LINK_KINDS, type DocumentFileType, type DocumentLinkKind,
} from '../../lib/documentLibrary';
import { purchaseTaxClaimable } from '../../lib/tax/purchaseTax';
import { buildBalancedReceiptTransaction, receiptInOtherCurrency, receiptInOwnUnits, receiptToRecord, validateReceiptPayload } from '../../lib/receiptIngestion';

import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { inBackground } from '../../lib/inBackground';
import { runWrite } from '../../lib/runCommand';
import { downloadCleanedCopy, removeAttachment, storedCopy } from '../../services/attachmentActions';
import EvidenceIntakePanel from './EvidenceIntakePanel';
import PdfCleanedNotice from '../../areas/platform/ui/PdfCleanedNotice';
import { commonWords } from '../../locales/areas/common';
import { forensicsWords } from '../../locales/areas/forensics';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';


function Vault() {
  const words = useArea(forensicsWords);
  const bookCurrency = useBookCurrency();
  const uploadId = useId();
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const uid = useAuthStore(s => s.user?.uid);
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const [documents, setDocuments] = useState<Array<CloudDocument & { uploadKey?: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useKeptState('documents.search', '');
  const [filterTag, setFilterTag] = useKeptState<string | null>('documents.tag', null);
  // J-7: filter by file type, by the record it belongs to, and by month (a tag filter still works).
  const [fileType, setFileType] = useState<DocumentFileType | 'all'>('all');
  const [linkedTo, setLinkedTo] = useKeptState<DocumentLinkKind | 'unlinked' | 'all'>('documents.linked', 'all');
  const [month, setMonth] = useState<string | 'all'>('all');
  const [loadError, setLoadError] = useState('');
  const [loadVersion, setLoadVersion] = useState(0);
  const [selectedDoc, setSelectedDoc] = useState<CloudDocument | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [unsavedOcr, setUnsavedOcr] = useState<{ docId: string; text: string } | null>(null);
  const [extractedData, setExtractedData] = useState<(Omit<import("../../lib/receiptIngestion").ParsedReceiptData, 'totalAmountCents'> & { totalAmountCents?: number; merchant?: string; description?: string; category?: string; confidence: number; needsReview?: string[] }) | null>(null);
  // stale-async: the open document and its scanned draft belong to the books they were opened in, so
  // changing books closes them (reset while rendering, React's pattern for state that follows a value)
  const [docBooks, setDocBooks] = useState(workspaceId);
  if (docBooks !== workspaceId) {
    setDocBooks(workspaceId);
    setSelectedDoc(null);
    setExtractedData(null);
    setUnsavedOcr(null);
  }
  const selectDoc = (doc: CloudDocument | null) => {
    setSelectedDoc(doc);
    setExtractedData(null);
    setUnsavedOcr(null);
  };
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(() => selectDoc(null), !!selectedDoc);
  const { setSafeTimeout } = useTimeout();

  useEffect(() => {
    if (!workspaceId || !uid) {
      setSafeTimeout(() => setLoading(false), 0);
      return;
    }
    const q = query(collection(db, 'documents'), where('workspaceId', '==', workspaceId));

    return onSnapshot(q, (snapshot) => {
      // the same collection also holds records that are not files (stages, time entries, watches): only stored files are listed
      const data = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as CloudDocument))
        .filter(row => typeof row.fileUrl === 'string' && row.fileUrl !== '');
      setDocuments(prev => mergeUploads(prev, data));
      setLoadError('');
      setLoading(false);
    }, (failure?: { message?: string }) => {
      // a failed read is not "no documents": say so and offer the retry
      setLoadError(failure?.message || forensicsWords.t('vault.documentsCouldNotBeLoaded'));
      setLoading(false);
    });
  }, [workspaceId, uid, setSafeTimeout, loadVersion]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.size > 700000) {
      toast.error(words('vault.fileTooLargeMaximumSize'));
      return;
    }

    const toastId = toast.loading(words('vault.uploadingDocument'));
    
    try {
      const reader = new FileReader();
      reader.onloadend = async () => {
        try {
          const base64DataUri = reader.result as string;
          const generatedId = `doc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
          const newDoc: CloudDocument & { uploadKey: string } = {
            id: generatedId, uploadKey: generatedId,
            uid: uid || "guest",
            workspaceId: workspaceId || "guest-workspace",
            name: file.name,
            fileUrl: base64DataUri, // Persistent Data URI
            mimeType: file.type,
            sizeBytes: file.size,
            tags: ['General'],
            createdAt: new Date().toISOString()
          };

          // Optimistically update local state so guest mode or immediate scans work reliably
          setDocuments(prev => [newDoc, ...prev.filter(d => d.id !== newDoc.id)]);

          if (!workspaceId || !uid) {
            // guest mode: nothing is saved anywhere, and the message says so
            toast.success(words('vault.keptScreenOnlySignSave'), { id: toastId });
            return;
          }
          try {
            // `document.save` writes the owner, the workspace and the date from the session: the row cannot name
            // another book and cannot be dated by the device's clock
            const docRef = await saveDocument(workspaceId, {
              name: newDoc.name,
              fileUrl: newDoc.fileUrl,
              mimeType: newDoc.mimeType,
              sizeBytes: newDoc.sizeBytes,
              tags: newDoc.tags,
              source: 'vault',
            });
            const stored = await storedCopy({ ...newDoc, id: docRef.id });
            setDocuments(prev => prev.filter(d => d.id !== docRef.id).map(d => d.id === generatedId ? { ...d, ...stored } : d));
            setSelectedDoc(prev => (prev && (prev.id === generatedId || prev.id === docRef.id) ? { ...prev, ...stored } : prev));
          } catch (saveErr) {
            // not saved: it doesn't stay on the list as if it were
            setDocuments(prev => prev.filter(d => d.id !== generatedId));
            toast.error(words('vault.notSaved', { message: (saveErr as Error)?.message || words('vault.databaseRefused') }), { id: toastId });
            return;
          }

          toast.success(words('vault.documentUploadedVault'), { id: toastId });
        } catch (uploadErr) {
          toast.error((uploadErr as Error)?.message || words('vault.failedSaveDocumentDatabase'), { id: toastId });
        }
      };
      reader.onerror = () => {
        toast.error(words('vault.failedReadFile'), { id: toastId });
      };
      reader.readAsDataURL(file);
    } catch (err) {
      toast.error((err as Error)?.message || words('vault.failedUploadDocument'), { id: toastId });
    }
  };

  const persistDocOcr = async (doc: CloudDocument, ocrText: string, toastId?: string | number): Promise<boolean> => {
    const scanFor = workspaceId;
    try {
      await saveDocument(workspaceId || doc.workspaceId, { id: doc.id, ocrText });
      if (useAuthStore.getState().currentWorkspaceId !== scanFor) return false;
      const nextMeta = { ...(doc.metadata || {}), ocrText };
      setDocuments(prev => prev.map(d => d.id === doc.id ? { ...d, metadata: nextMeta } : d));
      setSelectedDoc(prev => (prev?.id === doc.id ? { ...prev, metadata: nextMeta } : prev));
      setUnsavedOcr(null);
      return true;
    } catch (saveErr) {
      if (useAuthStore.getState().currentWorkspaceId !== scanFor) return false;
      setUnsavedOcr({ docId: doc.id, text: ocrText });
      toast.error(words('vault.scannedDraftReadyButSearchable'), {
        ...(toastId !== undefined ? { id: toastId } : {}),
        description: (saveErr as Error)?.message || words('vault.saveFailed'),
      });
      return false;
    }
  };

  const handleScanReceipt = async () => {
    if (!selectedDoc || isScanning) return;
    const toastId = toast.loading(words('vault.initializingDeepOcrScan'));
    const scanFor = workspaceId;
    const sameBooks = () => useAuthStore.getState().currentWorkspaceId === scanFor;
    setIsScanning(true);
    setExtractedData(null);
    setUnsavedOcr(null);

    try {
      const sourceUrl = safeEmbeddedDocumentUrl(selectedDoc.fileUrl);
      if (!sourceUrl) {
        toast.error(words('vault.fileAddressNotPdfImage'), { id: toastId });
        return;
      }
      const response = await fetch(sourceUrl);
      if (!response.ok) throw new Error(words('vault.documentCouldNotBeFetched', { status: response.status }));
      const blob = await response.blob();
      const file = new window.File([blob], selectedDoc.name, { type: selectedDoc.mimeType });
      toast.loading(words('vault.analyzingDocumentStructure'), { id: toastId });
      const parsedData = await aiService.parseReceipt(file);
      const draft = parsedData as (typeof parsedData & { status?: string; needsReview?: string[]; confidence?: number }) | null;
      if (!sameBooks()) { toast.dismiss(toastId); return; }
      if (draft && (draft.totalAmountCents !== undefined || draft.status === 'draft')) {
        setExtractedData({ ...receiptInOwnUnits(draft, bookCurrency), confidence: draft.confidence ?? 0 });
        const ocrText = buildScannedOcrText(draft);
        if (ocrText && !(await persistDocOcr(selectedDoc, ocrText, toastId))) return;
        const unclear = draft.needsReview ?? [];
        if (unclear.length) toast.warning(words('vault.draftReadyCheckBeforeRecording', { unclear: unclear.join(', ') }), { id: toastId });
        else toast.success(words('vault.documentAnalysisComplete'), { id: toastId });
      } else {
        throw new Error(words('vault.couldNotExtractMeaningfulLedger'));
      }
    } catch (err) {
      if (!sameBooks()) { toast.dismiss(toastId); return; }
      toast.error(words('vault.aiProcessingFailed'), { id: toastId, description: (err as Error)?.message || words('vault.unknownNetworkError') });
    } finally {
      setIsScanning(false);
    }
  };

  const handleInjectTransaction = async () => {
    if (!selectedDoc || !extractedData) return;
    if (workspaceId && selectedDoc.workspaceId && selectedDoc.workspaceId !== workspaceId) {
      toast.error(words('vault.documentBelongsOtherBooksOpen'));
      return;
    }
    if (selectedDoc.linkedTransactionId) {
      toast.info(words('vault.documentAlreadyLinkedLedgerEntry'));
      return;
    }

    if (extractedData.totalAmountCents === undefined) {
      toast.error(words('vault.totalCouldNotBeRead'));
      return;
    }

    if (extractedData.currency && extractedData.currency !== bookCurrency) {
      toast.error(receiptInOtherCurrency(extractedData.currency, bookCurrency));
      return;
    }

    const toastId = toast.loading(words('vault.injectingIntoLedger'));

    try {
      const amountCents = Math.abs(extractedData.totalAmountCents ?? 0);
      const vendor = extractedData.vendorName || extractedData.merchant || extractedData.description || words('vault.receiptAutoSync');

      const receiptPayload = receiptToRecord(extractedData, vendor);

      const validation = validateReceiptPayload(receiptPayload);
      if (!validation.valid) {
        toast.error(words('vault.receiptValidationFailed'), {
          id: toastId,
          description: validation.error || words('vault.invalidReceiptData')
        });
        return;
      }

      const balancedTx = buildBalancedReceiptTransaction(receiptPayload, accounts, undefined, undefined, !purchaseTaxClaimable(workspace, { date: receiptPayload.date }));
      const finalLines = balancedTx.lines;
      const receiptOpId = `vault-receipt-${selectedDoc.id}`.slice(0, 128);

      const newTx: Partial<Transaction> = {
        id: receiptOpId,
        uid: uid || "",
        workspaceId: workspaceId || "",
        date: extractedData.date || getLocalDateISO(),
        description: vendor,
        totalAmountCents: amountCents,
        currency: bookCurrency,
        status: 'completed',
        type: 'actual',
        createdAt: selectedDoc.createdAt || '1970-01-01T00:00:00.000Z',
        fileUrls: selectedDoc.fileUrl ? [selectedDoc.fileUrl] : [],
        lines: finalLines,
        metadata: {
          confidence: extractedData.confidence || 0,
          vaultDocId: selectedDoc.id
        }
      };

      // the entry's own id is the idempotency key: injecting the same document twice posts one entry
      const resData = await runWrite<{ transaction?: { id?: string }; id?: string }>({
        path: '/api/v1/transactions',
        method: 'POST',
        headers: { 'x-operation-id': receiptOpId },
        body: { transaction: newTx }
      }) ?? {};
      const createdTxId = resData.transaction?.id || resData.id || receiptOpId;

      if (!createdTxId) throw new Error(words('vault.ledgerEntryWasCreatedBut'));
      await saveDocument(workspaceId || selectedDoc.workspaceId, {
        id: selectedDoc.id,
        linkedTransactionId: createdTxId,
      });
      setDocuments(prev => prev.map(d => d.id === selectedDoc.id ? { ...d, linkedTransactionId: createdTxId } : d));

      toast.success(words('vault.ledgerInjectedCryptographicallyLinked'), { id: toastId });
      setExtractedData(null);
      setSelectedDoc(null);
    } catch (err) {
      toast.error(words('vault.failedInjectIntoLedger'), { id: toastId, description: (err as Error)?.message });
    }
  };

  const handleDelete = async (id: string) => {
    if (!safeConfirm(words('vault.youSureYouWantDelete'))) return;
    if (!workspaceId || !uid) {
      setDocuments(prev => prev.filter(d => d.id !== id));
      // the delete button sits inside the card that opens the document, and the click can still land
      // there; the functional form closes the overlay even when this handler captured no selection
      setSelectedDoc(prev => (prev?.id === id ? null : prev));
      toast.success(words('vault.documentRemovedFromScreen'));
      return;
    }
    try {
      await removeAttachment(workspaceId, id);
      setDocuments(prev => prev.filter(d => d.id !== id));
      setSelectedDoc(prev => (prev?.id === id ? null : prev));
      toast.success(words('vault.documentDeleted'));
    } catch (err) {
      toast.error(err instanceof Error && err.message ? err.message : words('vault.documentCouldNotBeRemoved'));
    }
  };

  const tagged = filterTag ? documents.filter(doc => doc.tags?.includes(filterTag)) : documents;
  const { rows: filteredDocs, undated } = applyDocumentFilters(tagged, { search: searchTerm, fileType, linkedTo, month });
  const counts = documentCounts(documents);
  const months = documentMonths(documents);
  const filtersActive = Boolean(searchTerm.trim()) || fileType !== 'all' || linkedTo !== 'all' || month !== 'all' || Boolean(filterTag);
  const selectedKind = selectedDoc ? documentFileType(selectedDoc.mimeType) : 'other';
  const selectedOwner = selectedDoc ? documentOwnerLabel(selectedDoc) : null;

  const allTags = Array.from(new Set(documents.flatMap(d => d.tags || [])));
  const FILE_TYPE_LABELS: Record<DocumentFileType, string> = { pdf: 'PDF', image: words('vault.image'), spreadsheet: words('vault.spreadsheet'), document: words('vault.document'), other: words('vault.other') };
  const clearFilters = () => {
    setSearchTerm('');
    setFileType('all');
    setLinkedTo('all');
    setMonth('all');
    setFilterTag(null);
  };

  // #915: the row is writable by every member, so the address is narrowed before it is painted or fetched.
  const embedUrl = selectedDoc ? safeEmbeddedDocumentUrl(selectedDoc.fileUrl) : null;
  const downloadUrl = selectedDoc ? safeDownloadDocumentUrl(selectedDoc.fileUrl) : null;

  return (
    <div className="space-y-8 h-full min-w-0 flex flex-col">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 min-w-0">
        <div>
          <h1 className="text-3xl md:text-5xl font-black text-[var(--text)] tracking-tighter mb-2">{words('vault.documents')}</h1>
          <p className="text-[var(--muted)] font-black text-xs uppercase tracking-widest truncate opacity-80">{words('vault.enterpriseSecureStorageEncryptionActive')}</p>
        </div>
        <div className="flex flex-col items-start gap-2 sm:items-end">
          <p className="text-xs text-[var(--muted)] sm:max-w-xs sm:text-end">{commonWords.t('pdfCleaned.beforeSave')}</p>
          <label htmlFor={uploadId} className="btn-primary group h-12 cursor-pointer gap-3 px-6 text-xs uppercase tracking-wider shadow-md">
            <div className="w-7 h-7 bg-black/10 rounded-lg flex items-center justify-center group-hover:scale-110 transition-transform">
              <Upload aria-hidden="true" size={16} />
            </div>
            {words('vault.protocolUpload')}
            <input id={uploadId} type="file" className="hidden" onChange={handleFileUpload} />
          </label>
        </div>
      </div>

      <EvidenceIntakePanel documents={documents} />

      <div className="flex flex-col sm:flex-row sm:items-center gap-4 min-w-0 bg-[var(--surface)] p-3 rounded-xl border border-[var(--line)] shadow-[0_20px_50px_-10px_rgba(0,0,0,0.1)]">
        <div className="relative min-w-0 w-full sm:w-auto flex-1">
          <Search aria-hidden="true" className="absolute left-6 top-1/2 -translate-y-1/2 text-[var(--muted)] opacity-40" size={24} />
          <input 
            aria-label={words('vault.searchDocumentsNameTagChecksum')}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder={words('vault.searchDocumentsNameTagOcr')}
            className="input-field w-full pl-16 pr-6 h-12 bg-transparent border-none focus:ring-0 text-sm font-bold placeholder:opacity-30"
          />
        </div>
        <div className="hidden sm:block h-8 w-[1px] bg-[var(--elevated)]" />
        <div className="flex items-center gap-3 p-1 min-w-0 max-w-full sm:max-w-[50%] overflow-x-auto shrink-0">
          {['all', ...allTags].map(tag => (
            <button
              key={tag}
              type="button"
              aria-pressed={filterTag === tag || (tag === 'all' && !filterTag)}
              onClick={() => setFilterTag(tag === 'all' ? null : tag)}
              className="option-state btn-tonal h-11 shrink-0 rounded-xl px-6 text-xs uppercase tracking-[0.2em]"
            >
              {tag}
            </button>
          ))}
        </div>
      </div>

      {/* J-7: filter by file type, by the record the file belongs to, and by month. */}
      <div className="flex flex-wrap items-end gap-3 bg-[var(--surface)] p-3 rounded-2xl border border-[var(--line)]">
        <div className="space-y-1">
          <label htmlFor="doc-type" className="block text-xs font-black uppercase tracking-widest text-[var(--muted)]">{words('vault.type')}</label>
          <select id="doc-type" value={fileType} onChange={e => setFileType(e.target.value as DocumentFileType | 'all')}
            className="input-field h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]">
            <option value="all">{words('vault.allFiles', { all: counts.all ?? 0 })}</option>
            {(Object.keys(FILE_TYPE_LABELS) as DocumentFileType[]).map(type => (
              <option key={type} value={type}>{FILE_TYPE_LABELS[type]} ({counts[type] ?? 0})</option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="doc-linked" className="block text-xs font-black uppercase tracking-widest text-[var(--muted)]">{words('vault.belongs')}</label>
          <select id="doc-linked" value={linkedTo} onChange={e => setLinkedTo(e.target.value as DocumentLinkKind | 'unlinked' | 'all')}
            className="input-field h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]">
            <option value="all">{words('vault.anything')}</option>
            {DOCUMENT_LINK_KINDS.filter(kind => counts[kind]).map(kind => (
              <option key={kind} value={kind}>{kind === 'chartAccounts' ? words('vault.account', { counts: counts[kind] }) : kind === 'purchaseOrders' ? words('vault.purchaseOrder', { counts: counts[kind] }) : kind === 'creditNotes' ? words('vault.creditNote', { counts: counts[kind] }) : kind === 'vendorCredits' ? words('vault.vendorCredit', { counts: counts[kind] }) : kind === 'supportTickets' ? words('vault.supportTicket', { counts: counts[kind] }) : `${kind.charAt(0).toUpperCase() + kind.slice(1)} (${counts[kind]})`}</option>
            ))}
            <option value="unlinked">{words('vault.noRecordYet', { unlinked: counts.unlinked ?? 0 })}</option>
          </select>
        </div>
        <div className="space-y-1">
          <label htmlFor="doc-month" className="block text-xs font-black uppercase tracking-widest text-[var(--muted)]">{words('vault.month')}</label>
          <select id="doc-month" value={month} onChange={e => setMonth(e.target.value)}
            className="input-field h-11 px-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] text-sm text-[var(--text)]">
            <option value="all">{words('vault.everyMonth')}</option>
            {months.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </div>
        {filtersActive && (
          <button type="button" onClick={clearFilters}
            className="btn-tonal h-11 px-4 text-sm font-semibold">
            {words('vault.clearFilters')}
          </button>
        )}
        <p className="ml-auto text-xs text-[var(--muted)]" role="status">
          {documents.length === 1 ? words('vault.showing1File', { count: filteredDocs.length }) : words('vault.showingFiles', { count: filteredDocs.length, count2: documents.length })}
          {undated > 0 && month !== 'all' && <> {words('vault.withoutDateAlwaysShown', { undated })}</>}
        </p>
      </div>

      <div className="flex-1 overflow-auto custom-scrollbar">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-8">
          {filteredDocs.map((docItem) => (
            <motion.div
              layout
              key={docItem.uploadKey ?? docItem.id}
              className="bg-[var(--surface)] p-4 md:p-8 rounded-xl flex flex-col gap-6 group border border-[var(--line)] hover:border-[var(--line)]/20 shadow-[0_10px_30px_rgba(0,0,0,0.02)] hover:shadow-2xl hover:-translate-y-2 transition-all relative overflow-hidden"
            >
              <button
                type="button"
                aria-label={words('vault.open', { name: docItem.name })}
                title={words('vault.openFile')}
                onClick={() => selectDoc(docItem)}
                className="absolute inset-0 z-0 rounded-xl"
              />
              <div className="flex items-start justify-between">
                <div className="pointer-events-none w-16 h-16 bg-[var(--ink)] rounded-xl flex items-center justify-center text-[var(--muted)] group-hover:brightness-95 group-hover:text-[var(--contrast-fg)] transition-all shadow-sm">
                  <FileText aria-hidden="true" size={32} />
                </div>
                <div className="flex items-center gap-2">
                  {documentOwnerLabel(docItem) ? (
                    <div className="w-8 h-8 flex items-center justify-center bg-[var(--pos)]/10 text-[var(--pos)] rounded-xl border border-[var(--pos)]/30" title={words('vault.belongs2', { documentOwnerLabel: String(documentOwnerLabel(docItem)) })}>
                      <Paperclip aria-hidden="true" size={16} />
                    </div>
                  ) : (
                    <div className="w-8 h-8 flex items-center justify-center bg-[var(--warn-soft)] text-[var(--warn)] rounded-xl border border-[var(--warn-line)]" title={words('vault.notAttachedRecordYet')}>
                      <Clock aria-hidden="true" size={16} />
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <h3 className="text-base font-black text-[var(--text)] line-clamp-1 leading-none tracking-tight">{docItem.name}</h3>
                <div className="flex items-center gap-3 text-xs font-bold text-[var(--muted)] uppercase tracking-[0.1em] font-mono">
                  <span>{formatDocDate(docItem.createdAt, '', words('vault.noDate'))}</span>
                  <span className="w-1 h-1 bg-[var(--surface)] rounded-full" />
                  <span>{words('vault.kb.ofSize', { size: ((docItem.sizeBytes || 0) / 1024).toFixed(1) })}</span>
                  <span className="w-1 h-1 bg-[var(--surface)] rounded-full" />
                  <span>{documentFileType(docItem.mimeType)}</span>
                </div>
                <p className="text-xs text-[var(--muted)] line-clamp-1" title={documentOwnerLabel(docItem) || words('vault.notAttachedRecordYet')}>
                  {documentOwnerLabel(docItem) ? words('vault.belongs2', { documentOwnerLabel: documentOwnerLabel(docItem) ?? '' }) : words('vault.notAttachedRecordYet')}
                </p>
                {docItem.pdfLocked && <p role="status" className="text-xs font-semibold text-[var(--warn)] dark:text-[var(--warn)]">{words('vault.lockedPdfWarning')}</p>}
                <PdfCleanedNotice mark={docItem} />
                {searchTerm.trim() && documentOcrMatchSnippet(docItem, searchTerm) && (
                  <p data-testid="vault-ocr-snippet" className="text-xs font-medium text-[var(--pos)] line-clamp-2">
                    {words('vault.ocrMatch', { documentOcrMatchSnippet: documentOcrMatchSnippet(docItem, searchTerm) ?? '' })}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap gap-2 mt-auto">
                {docItem.tags?.map(tag => (
                  <span key={tag} className="px-3 h-6 bg-[var(--ink)] text-xs font-black text-[var(--muted)] rounded-full uppercase tracking-[0.1em] border border-[var(--line)]">
                    {tag}
                  </span>
                ))}
              </div>

              <div className="absolute top-6 right-6 z-10 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 transition-opacity flex items-center gap-2">
                 <AsyncButton 
                  aria-label={words('vault.deleteDocument', { name: docItem.name })}
                  onClick={async event => { event.stopPropagation(); inBackground(handleDelete(docItem.id)); }}
                  className="btn-danger btn-icon"
                >
                  <Trash2 aria-hidden="true" size={18} />
                </AsyncButton>
              </div>
            </motion.div>
          ))}

          {loadError && !loading && (
            <div className="col-span-full py-20 flex flex-col items-center justify-center bg-[var(--surface)] border-2 border-[var(--neg)] rounded-xl text-center" role="alert">
              <File aria-hidden="true" size={48} className="text-[var(--neg)] mb-4" />
              <h2 className="text-xl font-black text-[var(--text)] mb-2">{words('vault.yourDocumentsCouldNotBe')}</h2>
              <p className="text-sm text-[var(--muted)] max-w-md mx-auto mb-4">{loadError} {words('vault.nothingHasBeenDeletedRead')}</p>
              <button type="button" onClick={() => { setLoadError(''); setLoading(true); setLoadVersion(v => v + 1); }}
                className="btn-tonal">{words('vault.tryAgain')}</button>
            </div>
          )}

          {!loadError && filteredDocs.length === 0 && !loading && (
            <div className="col-span-full py-40 flex flex-col items-center justify-center bg-[var(--ink)]/20 border-4 border-dashed border-[var(--line)] rounded-xl text-center">
              <div className="w-32 h-32 bg-[var(--surface)] rounded-xl flex items-center justify-center text-[var(--faint)] mb-8 shadow-sm">
                <File aria-hidden="true" size={64} />
              </div>
              {documents.length > 0 && filtersActive ? (
                <>
                  <h2 className="text-3xl font-black text-[var(--text)] tracking-tight mb-3">{words('vault.noFileMatchesTheseFilters')}</h2>
                  <p className="text-[var(--muted)] max-w-sm mx-auto text-xs font-black uppercase tracking-[0.2em] opacity-50"><>{documents.length === 1 ? words('vault.there1FileHere') : words('vault.thereFilesHere', { count: documents.length })}</>{' '}<>{fileType === 'all' ? month !== 'all' ? linkedTo !== 'all' ? words('vault.noneThemMatchFromAttached', { month, linkedTo }) : words('vault.noneThemMatchFrom', { month }) : linkedTo !== 'all' ? words('vault.noneThemMatchAttached', { linkedTo }) : words('vault.noneThemMatch') : words(month !== 'all' ? linkedTo !== 'all' ? 'vault.noneThemFromAttached' : 'vault.noneThemFrom' : linkedTo !== 'all' ? 'vault.noneThemAttached' : 'vault.noneThem', { fileTypeLabels: FILE_TYPE_LABELS[fileType].toLowerCase(), month, linkedTo })}</></p>
                  <button type="button" onClick={clearFilters} className="btn-tonal mt-6">{words('vault.clearFilters2')}</button>
                </>
              ) : (
                <>
                  <h2 className="text-3xl font-black text-[var(--text)] tracking-tight mb-3">{words('vault.noDocumentsYet')}</h2>
                  <p className="text-[var(--muted)] max-w-sm mx-auto text-xs font-black uppercase tracking-[0.2em] opacity-50">{words('vault.nothingStoredHereUseUpload')}</p>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <AnimatePresence>
        {selectedDoc && (
          <div {...overlayDialogProps} className="fixed inset-0 z-[500] flex items-center justify-end">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="absolute inset-0 bg-[var(--ink)]/80 backdrop-blur-3xl"
            >
              <div role="presentation" aria-hidden="true" onClick={() => selectDoc(null)} className="absolute inset-0 h-full w-full cursor-default" />
            </motion.div>
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={{ type: 'spring', damping: 30, stiffness: 200 }}
              className="relative w-full max-w-2xl h-full bg-[var(--surface)] shadow-[-50px_0_100px_rgba(0,0,0,0.1)] flex flex-col border-l border-[var(--line)]"
            >
              <div className="p-4 md:p-10 border-b border-[var(--line)] flex items-center justify-between bg-[var(--ink)]/50">
                <div className="flex items-center gap-6">
                  <div className="w-16 h-16 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl flex items-center justify-center shadow-xl">
                    <FileText aria-hidden="true" size={32} />
                  </div>
                  <div>
                    <h2 id={overlayTitleId} className="text-2xl font-black text-[var(--text)] tracking-tight line-clamp-1 leading-none mb-2">{selectedDoc.name}</h2>
                    <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest truncate opacity-40 font-mono">
                      {words('vault.timestamp', { docDate: formatDocDate(selectedDoc.createdAt, 'yyyy-MM-dd HH:mm:ss', words('vault.noDate')) })}
                    </p>
                  </div>
                </div>
                <button type="button" onClick={() => selectDoc(null)} aria-label={words('vault.closeDocumentDetails')} className="btn-quiet btn-icon h-12 w-12">
                  <X aria-hidden="true" size={28} />
                </button>
              </div>

              {selectedDoc.pdfLocked && <div role="status" className="mx-4 mt-3 flex items-start gap-2 rounded-xl border border-[var(--warn-line)] bg-[var(--warn-soft)] px-4 py-3 text-sm font-semibold text-[var(--warn)]"><AlertTriangle aria-hidden="true" size={18} className="mt-0.5 shrink-0" />{words('vault.lockedPdfWarning')}</div>}
              {selectedDoc.pdfCleaned && <PdfCleanedNotice mark={selectedDoc} className="mx-4 mt-3" onDownload={workspaceId ? () => { void downloadCleanedCopy(workspaceId, selectedDoc.id, selectedDoc.name).catch(err => toast.error(err instanceof Error ? err.message : String(err))); } : undefined} downloadName={selectedDoc.name} />}
              <div className="flex-1 bg-[var(--ink)]/20 p-12 flex items-center justify-center overflow-auto">
                {selectedKind === 'image' && embedUrl ? (
                  <img 
                    src={embedUrl} 
                    alt={selectedDoc.name}
                    className="max-w-full max-h-full rounded-xl shadow-[0_40px_100px_rgba(0,0,0,0.2)] border border-[var(--line)] object-contain"
                    referrerPolicy="no-referrer"
                  />
                ) : selectedKind === 'pdf' && embedUrl ? (
                  <div className="w-full flex flex-col items-center gap-4">
                    <iframe
                      src={embedUrl}
                      title={words('vault.preview', { name: selectedDoc.name })}
                      sandbox=""
                      className="w-full h-[34rem] rounded-2xl border border-[var(--line)] bg-white shadow-sm"
                    />
                    {downloadUrl && (
                      <a
                        href={downloadUrl}
                        download={selectedDoc.name}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-tonal h-11 px-6 text-xs uppercase tracking-widest shadow-md"
                      >
                        <Download aria-hidden="true" size={16} />
                        {words('vault.exportReader')}
                      </a>
                    )}
                  </div>
                ) : (
                  <div className="text-center space-y-6">
                    <div className="w-24 h-24 bg-[var(--surface)] rounded-xl flex items-center justify-center text-[var(--faint)] mx-auto shadow-sm">
                      <File aria-hidden="true" size={48} />
                    </div>
                    <div>
                      <h3 className="text-xl font-black text-[var(--text)] tracking-tight">{downloadUrl ? words('vault.previewRestricted') : words('vault.fileLinkUnavailable')}</h3>
                      <p className="text-sm font-medium text-[var(--muted)] mt-2">{words('vault.mime', { mimeType: selectedDoc.mimeType || words('vault.unknown') })}</p>
                    </div>
                    {downloadUrl ? (
                      <a 
                        href={downloadUrl}
                        download={selectedDoc.name}
                        target="_blank" 
                        rel="noopener noreferrer"
                        className="h-14 px-8 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl inline-flex items-center gap-3 font-black text-xs uppercase tracking-widest hover:brightness-95 shadow-xl"
                      >
                        <Download aria-hidden="true" size={20} />
                        {words('vault.exportReader')}
                      </a>
                    ) : (
                      <p className="text-xs font-medium text-[var(--muted)]">{words('vault.fileHasNoSafeAddress')}</p>
                    )}
                  </div>
                )}
              </div>

              <div className="p-4 md:p-10 bg-[var(--surface)] border-t border-[var(--line)] space-y-8">
                 <div className="grid grid-cols-2 gap-6">
                    <div className="p-6 bg-[var(--ink)]/30 rounded-xl border border-[var(--line)]">
                       <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest truncate opacity-40 mb-3">{words('vault.protocolStatus')}</p>
                       <div className="flex items-center gap-3 font-black text-xs tracking-widest">
                          {selectedOwner ? (
                            <>
                              <div className="w-6 h-6 flex items-center justify-center bg-[var(--pos)]/10 text-[var(--pos)] rounded-lg shrink-0">
                                <CheckCircle2 aria-hidden="true" size={16} />
                              </div>
                              <div className="min-w-0">
                                <span className="text-[var(--pos)] block">{words('vault.certifiedLink')}</span>
                                <span className="text-xs font-semibold tracking-normal text-[var(--muted)] block truncate">{words('vault.belongs3', { selectedOwner })}</span>
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="w-6 h-6 flex items-center justify-center bg-[var(--warn-soft)] text-[var(--warn)] rounded-lg shrink-0">
                                <Clock aria-hidden="true" size={16} />
                              </div>
                              <span className="text-[var(--warn)]">{words('vault.isolatedDeposit')}</span>
                            </>
                          )}
                       </div>
                    </div>
                    <div className="p-6 bg-[var(--ink)]/30 rounded-xl border border-[var(--line)] font-mono">
                       <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest truncate opacity-40 mb-3">{words('vault.dataMagnitude')}</p>
                       <p className="font-black text-sm text-[var(--text)] tracking-tight">{words('vault.kb', { size: ((selectedDoc.sizeBytes || 0) / 1024).toFixed(1) })}</p>
                    </div>
                 </div>

                 {selectedDoc.linkedTransactionId && (
                   <div className="space-y-3">
                     <p className="text-xs font-black text-[var(--muted)] uppercase tracking-widest truncate opacity-40 px-1">{words('vault.linkedTransactionAssociation')}</p>
                     <div className="p-6 bg-[var(--contrast-bg)] text-[var(--contrast-fg)] rounded-xl flex items-center justify-between border border-white/5 shadow-xl group cursor-pointer overflow-hidden relative">
                        <div className="absolute inset-0 bg-[var(--surface)]/5 opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity" />
                        <div className="relative z-10">
                          <p className="text-sm font-bold tracking-tight">
                            {transactions.find(t => t.id === selectedDoc.linkedTransactionId)?.description || words('vault.unknownTransaction')}
                          </p>
                          <p className="text-xs font-black text-[var(--contrast-fg)]/30 uppercase tracking-[0.3em] mt-2 font-mono">
                             {words('vault.id', { linkedTransactionId: selectedDoc.linkedTransactionId.substring(0, 8), date: transactions.find(t => t.id === selectedDoc.linkedTransactionId)?.date || '' })}
                          </p>
                        </div>
                        <ExternalLink aria-hidden="true" size={20} className="text-[var(--contrast-fg)]/20 group-hover:text-[var(--pos)] transition-colors z-10" />
                     </div>
                   </div>
                 )}

                 {extractedData && !selectedDoc.linkedTransactionId && (
                   <div className="space-y-3 pt-2">
                     <p className="text-xs font-black text-[var(--pos)] uppercase tracking-widest truncate px-1">{words('vault.aiExtractedGeometry')}</p>
                     <div className="p-6 bg-[var(--pos)]/10 rounded-xl border border-[var(--pos)]/30">
                        <div className="grid grid-cols-2 gap-4">
                           <div>
                              <p className="text-xs font-black text-[var(--pos)]/50 uppercase tracking-widest mb-1">{words('vault.detectedMerchant')}</p>
                              <p className="text-sm font-bold text-[var(--pos)]">{extractedData.vendorName || extractedData.merchant || words('vault.unknown')}</p>
                           </div>
                           <div>
                              <p className="text-xs font-black text-[var(--pos)]/50 uppercase tracking-widest mb-1">{words('vault.parsedDate')}</p>
                              <p className="text-sm font-bold text-[var(--pos)]">{formatDate(extractedData.date)}</p>
                           </div>
                           <div>
                              <p className="text-xs font-black text-[var(--pos)]/50 uppercase tracking-widest mb-1">{words('vault.totalAmount')}</p>
                              <p className="text-sm font-bold font-mono text-[var(--pos)] tabular-nums">{extractedData.totalAmountCents === undefined ? words('vault.notReadable') : formatCurrency(extractedData.totalAmountCents, extractedData.currency || bookCurrency)}</p>
                           </div>
                           <div>
                              <p className="text-xs font-black text-[var(--pos)]/50 uppercase tracking-widest mb-1">{words('vault.confidence')}</p>
                              <p className="text-sm font-bold text-[var(--pos)]">{Math.round(extractedData.confidence)}%</p>
                           </div>
                        </div>
                        {extractedData.currency && extractedData.currency !== bookCurrency && (
                          <p className="mt-4 text-xs font-bold text-[var(--warn)]" role="status">{receiptInOtherCurrency(extractedData.currency, bookCurrency)}</p>
                        )}
                        {!!extractedData.needsReview?.length && (
                          <p className="mt-4 text-xs font-bold text-[var(--warn)]" role="status">{words('vault.checkBeforeRecording', { needsReview: extractedData.needsReview.join(', ') })}</p>
                        )}
                        {unsavedOcr?.docId === selectedDoc.id && (
                          <div className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-[var(--warn-soft)] px-3 py-2 text-xs font-bold text-[var(--warn)]" role="status">
                            <span>{words('vault.searchableOcrTextNotSaved')}</span>
                            <button type="button" onClick={async () => { if (await persistDocOcr(selectedDoc, unsavedOcr.text)) toast.success(words('vault.searchableOcrTextSaved')); }} className="btn-quiet min-h-11 px-2 text-xs">{words('vault.retrySavingOcrText')}</button>
                          </div>
                        )}
                        <button 
                          onClick={handleInjectTransaction}
                          className="btn-tonal mt-6 h-12 w-full text-xs uppercase tracking-[0.2em] shadow-sm"
                         aria-label={words('vault.injectSyncLedger')}>
                          <CheckCircle2 aria-hidden="true" size={16} />
                          {words('vault.injectSyncLedger')}
                        </button>
                     </div>
                   </div>
                 )}

                 <div className="flex flex-wrap items-center gap-4 pt-4">
                    <button 
                      onClick={handleScanReceipt}
                      disabled={isScanning || !!selectedDoc.linkedTransactionId || !!extractedData}
                      className="btn-tonal h-14 flex-1 px-8 text-xs uppercase tracking-[0.2em] shadow-xl">
                      {isScanning ? (
                        <>
                          <Sparkles aria-hidden="true" size={16} className="animate-spin-slow text-[var(--pos)]" />
                          <span className="text-[var(--pos)]">{words('vault.scanningTensor')}</span>
                        </>
                      ) : (
                        <>
                          <Brain aria-hidden="true" size={16} className={selectedDoc.linkedTransactionId ? "opacity-30" : "text-[var(--pos)]"} />
                          {selectedDoc.linkedTransactionId ? words('vault.alreadySynced') : words('vault.deepOcrScan')}
                        </>
                      )}
                    </button>
                    {downloadUrl ? (
                      <a 
                        href={downloadUrl}
                        download={selectedDoc.name}
                        title={words('vault.rawDownloadOnly')}
                        aria-label={words('vault.rawDownloadOnly')}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn-tonal h-14 flex-[0.7] px-8 text-xs uppercase tracking-[0.2em]"
                      >
                        <Download aria-hidden="true" size={18} />
                        {words('vault.raw')}
                      </a>
                    ) : null}
                    <AsyncButton aria-label={words('vault.deleteDocument', { name: selectedDoc.name })}
                      onClick={async () => handleDelete(selectedDoc.id)}
                      className="btn-danger btn-icon h-14 w-14"
                    >
                      <Trash2 aria-hidden="true" size={24} />
                    </AsyncButton>
                 </div>
                 {downloadUrl && (
                   <p className="text-xs font-medium text-[var(--muted)]" role="note">{words('vault.rawDownloadOnly')}</p>
                 )}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}

export default function VaultScreen() {
  return <LinkedRecordBoundary types={['document']}><Vault /></LinkedRecordBoundary>;
}
