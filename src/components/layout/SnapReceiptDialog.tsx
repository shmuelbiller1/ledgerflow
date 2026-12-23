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
import { receiptInOwnUnits } from '../../lib/receiptIngestion';

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('The photo could not be read.'));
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
        if (!lock) { setError('Receipt save still in progress. Try again later.'); return; }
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
      setError('The previous save checkpoint could not be cleared. Try again.');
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
    if (!picked.type.startsWith('image/')) { setError('Choose a photo of the receipt.'); return; }
    if (picked.size > MAX_RECEIPT_BYTES) { setError('This photo is larger than 700 KB. Take it again at a lower resolution.'); return; }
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
      if (foreign) setError(`This receipt is in ${foreign}. Type the amount in ${currency}.`);
      else if (typeof parsed?.totalAmountCents !== 'number') setError('The amount could not be read. Type it in.');
    } catch (err) {
      if (currentPhoto.current !== asked) return;
      setError(`The receipt could not be read: ${err instanceof Error ? err.message : String(err)}. Type the amount in.`);
    } finally {
      setBusy('');
    }
  };

  const amountCents = parseReceiptAmount(amount, currency);
  const vendor = vendors.find(v => v.id === vendorId);
  const problem = retryingDraft ? null : !file ? 'Take a photo of the receipt first.'
    : amountCents === null ? `Type the amount as a number in ${currency}.`
      : purpose === 'reimbursement'
        ? receiptClaimProblem({ amountCents, receiptDocId: 'pending' })
        : receiptDraftProblem({ vendorId, amountCents, date, receiptDocId: 'pending' });

  const save = async () => {
    if (pendingRecovery || savingRef.current || loadingPhoto.current || busy === 'reading' || problem || !file || amountCents === null) return;
    if (!billDraftForDocument.current && purpose === 'business' && !vendor) return;
    if (!user || !workspace?.id) { setError('Sign in to save receipts.'); return; }
    setBusy('saving');
    savingRef.current = true;
    setError('');
    let receiptDocId = receiptDocumentId.current || '';
    try {
      // Never queue a competing capture: by the time it runs the first may have cleared its checkpoint.
      await window.navigator.locks.request(recoveryKey, { ifAvailable: true }, async lock => {
        if (!lock) { setError('Another tab is saving a receipt. Check that save before continuing.'); return; }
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
          setError('The previous save changed in another tab. Close this dialog and check your drafts.');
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
          billLinkLabel.current = purpose === 'reimbursement' ? 'Receipt claim (draft)' : `${vendorName} receipt (draft)`;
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
        if (!billId) throw new Error('the draft bill was not saved');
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
            ? 'Receipt saved as an expense claim draft. Say who paid in Purchases to submit it.'
            : 'Receipt saved as a draft bill. Nothing is posted until it is approved.');
        } catch (linkErr) {
          if (mounted.current) toast.warning(`Receipt saved as a ${purpose === 'reimbursement' ? 'claim' : 'bill'} draft, but the photo could not be linked to it (${linkErr instanceof Error ? linkErr.message : String(linkErr)}). The photo is in Documents.`);
        }
        if (mounted.current) onClose();
      });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      setRetryingDraft(Boolean(billSaveIdentity.current));
      setError(receiptDocId
        ? `The photo is saved in Documents, but ${why}. Retry the draft save; the same photo and draft identity will be reused.`
        : billSaveIdentity.current
          ? `Not saved: ${why}. Retry with the same receipt details; the photo save will be replayed safely.`
          : 'No receipt write was started. The browser could not record a safe save checkpoint. Check browser storage and retry.');
    } finally {
      savingRef.current = false;
      setBusy('');
    }
  };

  return createPortal(
    <div {...dialogProps} className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center bg-black/40 p-4">
      <div className="max-h-full w-full max-w-sm overflow-y-auto overscroll-contain rounded-2xl bg-[var(--surface)] text-[var(--text)] border border-[var(--line)] shadow-xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 id={titleId} className="font-semibold">Snap a receipt</h2>
          <button type="button" aria-label="Close" disabled={busy === 'saving'} className="min-h-11 min-w-11 flex items-center justify-center disabled:opacity-50" onClick={requestClose}>
            <X aria-hidden="true" size={20} />
          </button>
        </div>
        {!locksAvailable && <p role="alert">Receipt saving requires Web Locks to prevent duplicates. Open this page over HTTPS in an up-to-date browser.</p>}
        {resume && !pendingRecovery && <p role="status">Resuming the previous receipt. Choose the original photo and enter the same details to retry without starting a second draft.</p>}
        {pendingRecovery && (
          <div role="alert" className="space-y-2 rounded-lg border border-[var(--line)] p-3 text-sm">
            <p className="font-semibold">A previous receipt save needs checking</p>
            <p>Check Documents and Bills or Expense claims in these books. The previous save may already have created a draft. Complete or reconcile that receipt before starting another capture.</p>
            {!confirmed && pendingAttempt && (
              <button type="button" disabled={!locksAvailable || retryingDraft || busy === 'saving'} className="min-h-11 underline"
                onClick={() => { setResume(pendingRecovery); setPendingRecovery(null); setRecoveryChecked(false); setError(''); }}>
                Resume previous receipt
              </button>
            )}
            {!confirmed && !pendingAttempt && <p>Older save: retry in the original tab or contact support with the draft reference.</p>}
            {confirmed && <p>Draft found. Check the photo in Documents separately; the attachment link has not been verified.</p>}
            {pendingId && /^[0-9a-f-]{36}$/i.test(pendingId) && <p className="break-all text-xs">Draft reference: {pendingId}</p>}
            <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={recoveryChecked} onChange={e => setRecoveryChecked(e.target.checked)} />
              I checked the previous receipt draft and want to start a different receipt.
            </label>
            <button type="button" disabled={!locksAvailable || !confirmed || !recoveryChecked || busy === 'saving'} onClick={acknowledgeRecovery} className="min-h-11 w-full rounded-lg border border-[var(--line)] disabled:opacity-50">Start a new receipt</button>
          </div>
        )}
        <label htmlFor={ids.photo} className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--line)] px-3 py-3 text-sm cursor-pointer">
          {preview
            ? <img src={preview} alt="Snapped receipt" className="max-h-40 rounded-lg object-contain" />
            : <><Camera aria-hidden="true" size={18} /> Take or choose a photo</>}
        </label>
        <input id={ids.photo} data-testid="snap-receipt-photo" type="file" accept="image/*" capture="environment" disabled={!locksAvailable || Boolean(pendingRecovery) || busy !== '' || photoLoading || retryingDraft} className="sr-only"
          onChange={e => { void choose(e.target.files?.[0]); e.target.value = ''; }} />
        {file && (
          <button type="button" disabled={busy !== '' || photoLoading || retryingDraft} onClick={() => void readIt()} className="w-full min-h-11 rounded-xl border border-[var(--line)] text-sm disabled:opacity-50">
            {busy === 'reading' ? 'Reading…' : 'Read the amount and date for me'}
          </button>
        )}
        <fieldset className="space-y-1">
          <legend className="text-sm font-medium">Who paid for it?</legend>
          <div className="grid grid-cols-2 gap-2">
            <label className={`min-h-11 flex items-center gap-2 rounded-lg border px-2 text-sm ${purpose === 'business' ? 'border-[var(--text)] font-semibold' : 'border-[var(--line)]'}`}>
              <input type="radio" name="receipt-purpose" value="business" checked={purpose === 'business'} disabled={busy !== '' || retryingDraft} onChange={() => setPurpose('business')} />
              The business
            </label>
            <label className={`min-h-11 flex items-center gap-2 rounded-lg border px-2 text-sm ${purpose === 'reimbursement' ? 'border-[var(--text)] font-semibold' : 'border-[var(--line)]'}`}>
              <input type="radio" name="receipt-purpose" value="reimbursement" checked={purpose === 'reimbursement'} disabled={busy !== '' || retryingDraft} onChange={() => setPurpose('reimbursement')} />
              I did, to be paid back
            </label>
          </div>
        </fieldset>
        <div className={purpose === 'reimbursement' ? 'hidden' : 'space-y-1'}>
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={ids.vendor} className="text-sm font-medium">Vendor</label>
            {vendorId && !retryingDraft && <RelatedRecordEditButton target={{ kind: 'vendors', id: vendorId }} />}
          </div>
          <select id={ids.vendor} value={vendorId} disabled={busy !== '' || retryingDraft} onChange={e => setVendorId(e.target.value)} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2">
            <option value="">Choose a vendor</option>
            {vendors.filter(v => !isArchivedParty(v) && v.status !== 'blocked').map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label htmlFor={ids.amount} className="text-sm font-medium">Amount</label>
            <input id={ids.amount} inputMode="decimal" value={amount} disabled={busy !== '' || retryingDraft} onChange={e => setAmount(e.target.value)} placeholder="0.00" className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
          </div>
          <div className="space-y-1">
            <label htmlFor={ids.date} className="text-sm font-medium">Date</label>
            <input id={ids.date} type="date" value={date} disabled={busy !== '' || retryingDraft} onChange={e => setDate(e.target.value)} className="input-field w-full min-h-11 rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2" />
          </div>
        </div>
        {photoLoading && <p role="status" className="text-xs text-[var(--muted)]">Loading receipt photo…</p>}
        {retryingDraft && <p className="text-xs text-[var(--muted)]">Retry here before closing or refreshing. If you leave, you must reconcile the previous receipt before starting another capture in these books.</p>}
        {(error || problem) && <p role={error ? 'alert' : undefined} className="text-sm text-[var(--muted)]">{error || problem}</p>}
        <p className="text-xs text-[var(--muted)]">{purpose === 'reimbursement'
          ? 'Saved as an expense claim draft with the photo attached. Nothing is claimed or posted until you say who paid and it is approved.'
          : 'Saved as a draft bill with the photo attached. Nothing is posted until it is approved; match it to the bank payment later.'}</p>
        <button type="button" disabled={!locksAvailable || Boolean(pendingRecovery) || Boolean(problem) || busy !== '' || photoLoading} onClick={() => void save()} className="w-full min-h-11 rounded-xl bg-[var(--text)] text-[var(--surface)] font-semibold disabled:opacity-50">
          {busy === 'saving' ? 'Saving…' : retryingDraft ? 'Retry draft save' : purpose === 'reimbursement' ? 'Save claim draft' : 'Save draft'}
        </button>
      </div>
    </div>,
    document.body,
  );
}
