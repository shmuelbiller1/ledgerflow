/**
 * EU-C4: "Snap a receipt" from the phone's + menu.
 *
 * Takes (or picks) a photo, asks who it is from, and saves the photo in Documents plus a **draft**
 * bill that points at it. A draft posts nothing to the ledger; the bill is approved, paid or
 * matched to its bank line later, in Bills and bank review. Reading the amount and date from the
 * photo is offered, never required: the person can type them.
 */
import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { Camera, X } from 'lucide-react';
import { saveDocument } from '../../lib/recordWrites';
import { useDialog } from '../../hooks/useDialog';
import { useAuthStore } from '../../stores/useAuthStore';
import { workspaceActor } from '../../lib/guestActor';
import { isArchivedParty } from '../../lib/contacts';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { aiService } from '../../services/aiService';
import { getLocalDateISO } from '../../lib/utils';
import {
  MAX_RECEIPT_BYTES, parseReceiptAmount, receiptAmountText, receiptDraftBill, receiptDraftProblem, receiptFileName,
} from '../../lib/snapReceipt';
import { receiptClaimDraft, receiptClaimProblem } from '../../lib/expenseClaims';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { RelatedRecordEditButton } from '../common/RelatedRecordEditButton';
import { layoutWords } from '../../locales/areas/layout';
import { useArea } from '../../locales/useArea';
import { receiptInOwnUnits } from '../../lib/receiptIngestion';

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(layoutWords.t('snapReceiptDialog.photoCouldNotBeRead')));
    reader.readAsDataURL(file);
  });
}

/** The writes this dialog makes. Injectable so a component test can stub the database boundary. */
export interface ReceiptSaveIdentity {
  /** Stable across a retry so an uncertain response cannot create a second bill. */
  id: string;
  operationId: string;
  timestamp: string;
  postingDay: string;
}

// Older checkpoints contain just a bill UUID. They can be reconciled but lack a replay key.
function readAttempt(raw: string | null): ReceiptSaveIdentity | null {
  if (!raw) return null;
  try {
    const { id, operationId, timestamp, postingDay } = JSON.parse(raw);
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)
      || typeof operationId !== 'string' || !/^[0-9a-f]{32}$/i.test(operationId)
      || typeof timestamp !== 'string' || new Date(timestamp).toISOString() !== timestamp
      || typeof postingDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(postingDay)) return null;
    return { id, operationId, timestamp, postingDay };
  } catch { return null; }
}

export interface ReceiptWrites {
  saveDocument(data: Record<string, unknown>, operationId?: string): Promise<string>;
  saveBill(bill: ReturnType<typeof receiptDraftBill> | ReturnType<typeof receiptClaimDraft>, identity?: ReceiptSaveIdentity): Promise<string | null>;
  linkDocument(docId: string, link: { linkedCollection: 'bills'; linkedId: string; linkedLabel: string }): Promise<void>;
}

export default function SnapReceiptDialog({ onClose, writes }: { onClose: () => void; writes?: ReceiptWrites }) {
  const t = useArea(layoutWords);
  // while a save is under way the dialog stays open, so its result always shows here (no second
  // save of the same receipt because the first one's outcome was never seen)
  const savingRef = useRef(false);
  const receiptDocumentId = useRef<string | null>(null);
  const receiptDocumentPayload = useRef<Record<string, unknown> | null>(null);
  const billSaveIdentity = useRef<ReceiptSaveIdentity | null>(null);
  const billDraftForDocument = useRef<((docId: string) => Parameters<ReceiptWrites['saveBill']>[0]) | null>(null);
  const billSavePayload = useRef<Parameters<ReceiptWrites['saveBill']>[0] | null>(null);
  const billLinkLabel = useRef('');
  const loadingPhoto = useRef(false);
  const [photoLoading, setPhotoLoading] = useState(false);
  const requestClose = () => { if (!savingRef.current) onClose(); };
  const { dialogProps, titleId } = useDialog(requestClose, true);
  // the signed-in person, or the sample company's local editor (the same actor addEntity uses)
  const user = useAuthStore(workspaceActor);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const vendors = useLedgerStore(s => s.vendors);
  useLedgerCollections('vendors', 'bills');
  const { addEntity } = useEntityOperations();
  const io: ReceiptWrites = writes || {
    saveDocument: async (data, operationId) => (await saveDocument(workspace?.id || '', data, operationId ? { operationId } : undefined)).id,
    saveBill: async (bill, identity) => (await addEntity('bills', bill, undefined, identity))?.id ?? null,
    linkDocument: async (docId, link) => { await saveDocument(workspace?.id || '', { id: docId, ...link }); },
  };
  const ids = { photo: useId(), vendor: useId(), amount: useId(), date: useId() };

  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const [vendorId, setVendorId] = useState('');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(getLocalDateISO());
  // G-18: a receipt paid out of someone's own pocket becomes a claim draft; a business one a bill draft.
  const [purpose, setPurpose] = useState<'business' | 'reimbursement'>('business');
  const [busy, setBusy] = useState<'' | 'reading' | 'saving'>('');
  const [error, setError] = useState('');
  const [retryingDraft, setRetryingDraft] = useState(false);
  // the photo on screen now: a reading that finishes after the photo was replaced is stale
  const currentPhoto = useRef<File | null>(null);
  // the book's own currency, the same chain every other screen uses (#1081), not a silent dollar
  const currency = useBookCurrency();
  // a receipt belongs to the books it was snapped in: a change of person or workspace drops it
  const scope = `${user?.uid || ''}:${workspace?.id || ''}`;
  const openedIn = useRef(scope);
  // Persist replay IDs and attempt timing, never a receipt photo, vendor, receipt date or amount.
  // A lost response can leave a committed draft; reopening must not silently begin another.
  const recoveryKey = `ledgerflow:receipt-pending:${JSON.stringify([user?.uid || '', workspace?.id || ''])}`;
  const [pendingRecovery, setPendingRecovery] = useState<string | null>(() => {
    try { return window.localStorage.getItem(recoveryKey); } catch { return null; }
  });
  const locksAvailable = typeof window.navigator.locks?.request === 'function';
  const [resume, setResume] = useState<string | null>(null);
  const pendingAttempt = readAttempt(pendingRecovery);
  const pendingId = pendingAttempt?.id ?? pendingRecovery;
  const [recoveryChecked, setRecoveryChecked] = useState(false);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (event.key !== recoveryKey) return;
      if (billSaveIdentity.current && event.newValue === JSON.stringify(billSaveIdentity.current)) return;
      setPendingRecovery(event.newValue);
      setRecoveryChecked(false);
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [recoveryKey]);

  const confirmed = useLedgerStore(s => s.bills.some(bill => bill.id === pendingId));
  const acknowledgeRecovery = async () => {
    if (!confirmed) return;
    if (!recoveryChecked || !pendingRecovery || savingRef.current) return;
    try {
      await window.navigator.locks.request(recoveryKey, { ifAvailable: true }, lock => {
        if (!lock) { setError(t('snapReceiptDialog.receiptSaveStillProgressTry')); return; }
        if (window.localStorage.getItem(recoveryKey) !== pendingRecovery) {
          setPendingRecovery(window.localStorage.getItem(recoveryKey));
          setRecoveryChecked(false);
          return;
        }
        window.localStorage.removeItem(recoveryKey);
        setPendingRecovery(null);
        setRecoveryChecked(false);
        setError('');
      });
    } catch {
      setError(t('snapReceiptDialog.previousSaveCheckpointCouldNot'));
    }
  };
  // a save that finishes after this dialog was closed (or replaced by a new one) must not close
  // the newer dialog or announce itself in other books
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true; // set again on setup: StrictMode runs cleanup + setup once more
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (openedIn.current === scope) return;
    currentPhoto.current = null; // any reading still under way is now stale
    onClose();
  }, [scope, onClose]);

  const choose = async (picked: File | undefined) => {
    if (!picked || pendingRecovery || loadingPhoto.current || savingRef.current || busy === 'reading' || billSaveIdentity.current) return;
    setError('');
    if (!picked.type.startsWith('image/')) { setError(t('snapReceiptDialog.choosePhotoReceipt')); return; }
    if (picked.size > MAX_RECEIPT_BYTES) { setError(t('snapReceiptDialog.photoLargerThan700Kb')); return; }
    loadingPhoto.current = true;
    setPhotoLoading(true);
    currentPhoto.current = picked;
    try {
      const url = await readAsDataUrl(picked);
      if (!mounted.current || currentPhoto.current !== picked) return;
      // Only a successfully read replacement becomes the selected photo.
      receiptDocumentId.current = null;
      receiptDocumentPayload.current = null;
      billSaveIdentity.current = null;
      billDraftForDocument.current = null;
      billSavePayload.current = null;
      billLinkLabel.current = '';
      setRetryingDraft(false);
      setPreview(url);
      setFile(picked);
    } catch (err) {
      if (!mounted.current || currentPhoto.current !== picked) return;
      currentPhoto.current = file;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      // An older FileReader must not unlock Save while a newer one is still loading.
      if (mounted.current && (currentPhoto.current === picked || currentPhoto.current === file)) {
        loadingPhoto.current = false;
        setPhotoLoading(false);
      }
    }
  };

  const removePhoto = () => {
    if (!locksAvailable || pendingRecovery || loadingPhoto.current || savingRef.current || busy !== '' || retryingDraft || billSaveIdentity.current) return;
    currentPhoto.current = null;
    loadingPhoto.current = false;
    receiptDocumentId.current = null;
    receiptDocumentPayload.current = null;
    billSaveIdentity.current = null;
    billDraftForDocument.current = null;
    billSavePayload.current = null;
    billLinkLabel.current = '';
    setPhotoLoading(false);
    setRetryingDraft(false);
    setFile(null);
    setPreview('');
    setError('');
  };

  const readIt = async () => {
    const asked = file;
    if (!asked || pendingRecovery || loadingPhoto.current || savingRef.current || billSaveIdentity.current) return;
    setBusy('reading');
    setError('');
    try {
      const parsed = await aiService.parseReceipt(asked, undefined, undefined, [], currency) as { totalAmountCents?: number; date?: string; currency?: string } | null;
      if (currentPhoto.current !== asked) return; // stale: the photo was replaced while it was read
      // a receipt in another currency is not put into this amount field as if it were the books' currency
      const receipt = parsed && receiptInOwnUnits(parsed, currency);
      const foreign = receipt && receipt.currency !== currency.toUpperCase() ? receipt.currency : null;
      if (typeof receipt?.totalAmountCents === 'number' && !foreign) setAmount(receiptAmountText(receipt.totalAmountCents, currency));
      if (parsed?.date && /^\d{4}-\d{2}-\d{2}/.test(parsed.date)) setDate(parsed.date.slice(0, 10));
      if (foreign) setError(t('snapReceiptDialog.receiptTypeAmount', { foreign, currency }));
      else if (typeof parsed?.totalAmountCents !== 'number') setError(t('snapReceiptDialog.amountCouldNotBeRead'));
    } catch (err) {
      if (currentPhoto.current !== asked) return;
      setError(t('snapReceiptDialog.receiptCouldNotBeRead', { reason: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy('');
    }
  };

  const amountCents = parseReceiptAmount(amount, currency);
  const vendor = vendors.find(v => v.id === vendorId);
  const problem = retryingDraft ? null : !file ? t('snapReceiptDialog.takePhotoReceiptFirst')
    : amountCents === null ? t('snapReceiptDialog.typeAmountAsNumber', { currency })
      : purpose === 'reimbursement'
        ? receiptClaimProblem({ amountCents, receiptDocId: 'pending' })
        : receiptDraftProblem({ vendorId, amountCents, date, receiptDocId: 'pending' });

  const save = async () => {
    if (pendingRecovery || savingRef.current || loadingPhoto.current || busy === 'reading' || problem || !file || amountCents === null) return;
    if (!billDraftForDocument.current && purpose === 'business' && !vendor) return;
    if (!user || !workspace?.id) { setError(t('snapReceiptDialog.signSaveReceipts')); return; }
    setBusy('saving');
    savingRef.current = true;
    setError('');
    let receiptDocId = receiptDocumentId.current || '';
    try {
      // Never queue a competing capture: by the time it runs the first may have cleared its checkpoint.
      await window.navigator.locks.request(recoveryKey, { ifAvailable: true }, async lock => {
        if (!lock) { setError(t('snapReceiptDialog.anotherTabSavingReceiptCheck')); return; }
        const uuid = () => globalThis.crypto.randomUUID();
        const identity = billSaveIdentity.current || readAttempt(resume) || {
          id: uuid(),
          operationId: uuid().replaceAll('-', ''),
          timestamp: new Date().toISOString(),
          postingDay: getLocalDateISO(),
        };
        // Record the attempt before its first network write. If browser storage cannot save
        // the checkpoint, refuse the new write instead of promising safe recovery after reload.
        const previousAttempt = window.localStorage.getItem(recoveryKey);
        const checkpoint = JSON.stringify(identity);
        // A resumed form is never permission to start a fresh operation, even after another tab clears it.
        if ((resume || billSaveIdentity.current) && previousAttempt !== checkpoint) {
          setError(t('snapReceiptDialog.previousSaveChangedAnotherTab'));
          return;
        }
        if (previousAttempt && previousAttempt !== checkpoint) {
          setPendingRecovery(previousAttempt);
          setRecoveryChecked(false);
          return;
        }
        window.localStorage.setItem(recoveryKey, checkpoint);
        billSaveIdentity.current = identity;
        // Capture the first attempt's facts before any await, including subscribed vendor data.
        // The server hashes the request, so a later subscription update must not change a retry.
        if (!billDraftForDocument.current) {
          const vendorName = vendor?.name || '';
          const common = { amountCents, date, currency };
          billDraftForDocument.current = purpose === 'reimbursement'
            ? docId => receiptClaimDraft({ ...common, receiptDocId: docId, createdBy: user.uid, now: identity.timestamp })
            : docId => receiptDraftBill({ ...common, receiptDocId: docId, vendorId, vendorName });
          billLinkLabel.current = purpose === 'reimbursement' ? t('snapReceiptDialog.receiptClaimDraft') : t('snapReceiptDialog.receiptDraft', { vendorName });
        }
        if (!receiptDocId) {
          const payload = receiptDocumentPayload.current || {
            uid: user.uid,
            workspaceId: workspace.id,
            name: receiptFileName(date, file.name),
            fileUrl: preview,
            mimeType: file.type,
            sizeBytes: file.size,
            tags: ['Receipt'],
            createdAt: identity.timestamp,
          };
          receiptDocumentPayload.current = payload;
          receiptDocId = await io.saveDocument(payload, identity.operationId);
          receiptDocumentId.current = receiptDocId;
        }
        // G-18: a reimbursement is not a payable to a vendor yet — the person who paid has not been
        // named — so it is saved as a claim draft in Purchases → Expense claims, still unposted.
        const billPayload = billSavePayload.current ?? billDraftForDocument.current(receiptDocId);
        billSavePayload.current = billPayload;
        const billId = await io.saveBill(billPayload, identity);
        if (!billId) throw new Error(t('snapReceiptDialog.draftBillWasNotSaved'));
        // the bill exists now: a failed link must not invite a second save (and a second bill)
        try {
          await io.linkDocument(receiptDocId, {
            linkedCollection: 'bills', linkedId: billId,
            linkedLabel: billLinkLabel.current,
          });
          // A successful link is the end of the capture workflow. Never clear another
          // attempt's checkpoint (for example, another tab writing in these same books).
          if (window.localStorage.getItem(recoveryKey) === checkpoint) window.localStorage.removeItem(recoveryKey);
          if (mounted.current) toast.success(purpose === 'reimbursement'
            ? t('snapReceiptDialog.receiptSavedAsExpenseClaim')
            : t('snapReceiptDialog.receiptSavedAsDraftBill'));
        } catch (linkErr) {
          if (mounted.current) toast.warning(t(purpose === 'reimbursement' ? 'snapReceiptDialog.receiptSavedAsClaimDraft' : 'snapReceiptDialog.receiptSavedAsBillDraft', { message: linkErr instanceof Error ? linkErr.message : String(linkErr) }));
        }
        if (mounted.current) onClose();
      });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      setRetryingDraft(Boolean(billSaveIdentity.current));
      setError(receiptDocId
        ? t('snapReceiptDialog.photoSavedDocumentsButRetry', { why })
        : billSaveIdentity.current
          ? t('snapReceiptDialog.notSavedRetrySameReceipt', { why })
          : t('snapReceiptDialog.noReceiptWriteWasStarted'));
    } finally {
      savingRef.current = false;
      setBusy('');
    }
  };

  return createPortal(
    <div {...dialogProps} className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center bg-black/40 p-4">
      <div className="max-h-full w-full max-w-sm overflow-y-auto overscroll-contain rounded-xl bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] shadow-xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 id={titleId} className="font-semibold">{t('quickCreateMenu.snapReceipt')}</h2>
          <button type="button" aria-label={t('notificationDrawer.close')} disabled={busy === 'saving'} className="min-h-11 min-w-11 flex items-center justify-center text-[var(--muted)] disabled:cursor-not-allowed disabled:text-[var(--muted)] disabled:opacity-100" onClick={requestClose}>
            <X aria-hidden="true" size={20} />
          </button>
        </div>
        {!locksAvailable && <p role="alert">{t('snapReceiptDialog.receiptSavingRequiresWebLocks')}</p>}
        {resume && !pendingRecovery && <p role="status">{t('snapReceiptDialog.resumingPreviousReceiptChooseOriginal')}</p>}
        {pendingRecovery && (
          <div role="alert" className="space-y-2 rounded-lg border border-[var(--line)] p-3 text-sm">
            <p className="font-semibold">{t('snapReceiptDialog.previousReceiptSaveNeedsChecking')}</p>
            <p>{t('snapReceiptDialog.checkDocumentsBillsExpenseClaims')}</p>
            {!confirmed && pendingAttempt && (
              <button type="button" disabled={!locksAvailable || retryingDraft || busy === 'saving'} className="min-h-11 underline"
                onClick={() => { setResume(pendingRecovery); setPendingRecovery(null); setRecoveryChecked(false); setError(''); }}>
                {t('snapReceiptDialog.resumePreviousReceipt')}
              </button>
            )}
            {!confirmed && !pendingAttempt && <p>{t('snapReceiptDialog.olderSaveRetryOriginalTab')}</p>}
            {confirmed && <p>{t('snapReceiptDialog.draftFoundCheckPhotoDocuments')}</p>}
            {pendingId && /^[0-9a-f-]{36}$/i.test(pendingId) && <p className="break-all text-xs">{t('snapReceiptDialog.draftReference', { pendingId })}</p>}
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={recoveryChecked} onChange={e => setRecoveryChecked(e.target.checked)} />
              {t('snapReceiptDialog.iCheckedPreviousReceiptDraft')}
            </label>
            <button type="button" disabled={!locksAvailable || !confirmed || !recoveryChecked || busy === 'saving'} onClick={acknowledgeRecovery} className="min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] disabled:cursor-not-allowed disabled:border-[var(--line)] disabled:bg-[var(--surface)] disabled:text-[var(--muted)] disabled:opacity-100">{t('snapReceiptDialog.startNewReceipt')}</button>
          </div>
        )}
        <label htmlFor={ids.photo} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--line)] px-3 py-3 text-sm cursor-pointer">
          {preview
            ? <img src={preview} alt={t('snapReceiptDialog.snappedReceipt')} className="max-h-40 rounded-lg object-contain" />
            : <><Camera aria-hidden="true" size={18} /> {t('snapReceiptDialog.takeChoosePhoto')}</>}
        </label>
        <input id={ids.photo} data-testid="snap-receipt-photo" type="file" accept="image/*" capture="environment" disabled={!locksAvailable || Boolean(pendingRecovery) || busy !== '' || photoLoading || retryingDraft} className="sr-only"
          onChange={e => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
        {file && (
          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="min-w-0 truncate text-[var(--muted)]" title={file.name}><bdi>{file.name}</bdi></span>
            <button type="button" disabled={!locksAvailable || Boolean(pendingRecovery) || busy !== '' || photoLoading || retryingDraft} onClick={removePhoto} className="min-h-11 shrink-0 rounded-lg border border-[var(--line)] px-3 text-xs font-semibold text-[var(--text)] disabled:cursor-not-allowed disabled:opacity-50">
              {t('snapReceiptDialog.removePhoto')}
            </button>
          </div>
        )}
        {file && (
          <button type="button" disabled={busy !== '' || photoLoading || retryingDraft} onClick={() => void readIt()} className="w-full min-h-11 rounded-xl border border-[var(--line)] bg-[var(--surface)] text-sm disabled:cursor-not-allowed disabled:border-[var(--line)] disabled:bg-[var(--surface)] disabled:text-[var(--muted)] disabled:opacity-100">
            {busy === 'reading' ? t('snapReceiptDialog.reading') : t('snapReceiptDialog.readAmountDateMe')}
          </button>
        )}
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">{t('snapReceiptDialog.whoPaid')}</legend>
          <div className="grid grid-cols-2 gap-2">
            <label className={`min-h-11 flex items-center gap-2 rounded-lg border px-2 text-sm ${purpose === 'business' ? 'border-[var(--text)] font-semibold' : 'border-[var(--line)]'}`}>
              <input type="radio" name="receipt-purpose" value="business" checked={purpose === 'business'} disabled={busy !== '' || retryingDraft} onChange={() => setPurpose('business')} />
              {t('snapReceiptDialog.business')}
            </label>
            <label className={`min-h-11 flex items-center gap-2 rounded-lg border px-2 text-sm ${purpose === 'reimbursement' ? 'border-[var(--text)] font-semibold' : 'border-[var(--line)]'}`}>
              <input type="radio" name="receipt-purpose" value="reimbursement" checked={purpose === 'reimbursement'} disabled={busy !== '' || retryingDraft} onChange={() => setPurpose('reimbursement')} />
              {t('snapReceiptDialog.iDidBePaidBack')}
            </label>
          </div>
        </fieldset>
        <div className={purpose === 'reimbursement' ? 'hidden' : 'space-y-1'}>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={ids.vendor} className="text-sm font-medium">{t('quickCreateMenu.vendor')}</label>
            {vendorId && !retryingDraft && <RelatedRecordEditButton target={{ kind: 'vendors', id: vendorId }} />}
          </div>
          <select id={ids.vendor} value={vendorId} disabled={busy !== '' || retryingDraft} onChange={e => setVendorId(e.target.value)} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2">
            <option value="">{t('snapReceiptDialog.chooseVendor')}</option>
            {vendors.filter(v => !isArchivedParty(v) && v.status !== 'blocked').map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label htmlFor={ids.amount} className="text-sm font-medium">{t('snapReceiptDialog.amount')}</label>
            <input id={ids.amount} inputMode="decimal" value={amount} disabled={busy !== '' || retryingDraft} onChange={e => setAmount(e.target.value)} placeholder="0.00" className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
          </div>
          <div className="space-y-1">
            <label htmlFor={ids.date} className="text-sm font-medium">{t('snapReceiptDialog.date')}</label>
            <input id={ids.date} type="date" value={date} disabled={busy !== '' || retryingDraft} onChange={e => setDate(e.target.value)} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
          </div>
        </div>
        {photoLoading && <p role="status" className="text-xs text-[var(--muted)]">{t('snapReceiptDialog.loadingReceiptPhoto')}</p>}
        {retryingDraft && <p className="text-xs text-[var(--muted)]">{t('snapReceiptDialog.retryHereBeforeClosingRefreshing')}</p>}
        {(error || problem) && <p role={error ? 'alert' : undefined} className="text-sm text-[var(--muted)]">{error || problem}</p>}
        <p className="text-xs text-[var(--muted)]">{purpose === 'reimbursement' ? t('snapReceiptDialog.savedAsExpenseClaimDraft') : t('snapReceiptDialog.savedAsDraftBillPhoto')}</p>
        <button type="button" disabled={!locksAvailable || Boolean(pendingRecovery) || Boolean(problem) || busy !== '' || photoLoading} onClick={() => void save()} className="w-full min-h-11 rounded-xl border border-transparent bg-[var(--text)] text-[var(--surface)] font-semibold disabled:cursor-not-allowed disabled:border-[var(--line)] disabled:bg-[var(--surface)] disabled:text-[var(--muted)] disabled:opacity-100">
          {busy === 'saving' ? t('snapReceiptDialog.saving') : retryingDraft ? t('snapReceiptDialog.retryDraftSave') : purpose === 'reimbursement' ? t('snapReceiptDialog.saveClaimDraft') : t('snapReceiptDialog.saveDraft')}
        </button>
      </div>
    </div>,
    document.body,
  );
}
