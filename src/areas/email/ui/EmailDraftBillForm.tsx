import { useState } from 'react';
import { toast } from 'sonner';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useStartingCurrency } from '../../../hooks/useStartingCurrency';
import { documentCurrencies } from '../../../lib/exchangeRates';
import { sha256Hex } from '../../../lib/auditHashChain';
import { runNamedCommand } from '../../../lib/commandByName';
import { db } from '../../../firebase';
import { doc, getDoc } from '../../../lib/db/firestore';
import { buildEmailStagedDraftBill } from '../../../lib/receiptEmailParser';
import { parseReceiptAmount } from '../../../lib/snapReceipt';
import { getLocalDateISO } from '../../../lib/utils';
import { emailInbox } from '../../../locales/areas/email-inbox';
import { useArea } from '../../../locales/useArea';
import type { AttachmentView, ConversationView, MessageView } from './EmailInboxView';

/**
 * The draft-bill form on a kept file (K-35): creates a draft bill from the mail's file, then links the
 * file to it. Split out of the inbox screen so both stay readable. A mistyped amount is refused before
 * either command runs, and a bill already created is resumed at the linking step on a retry (with a
 * stable operation key) instead of being created twice.
 */

export function EmailDraftBillForm({ workspaceId, currency, attachment, message, conversation, onOpenPurchases }: {
  workspaceId: string;
  currency: string;
  attachment: AttachmentView;
  message: MessageView;
  conversation: ConversationView;
  onOpenPurchases: () => void;
}) {
  const t = useArea(emailInbox);
  useLedgerCollections('vendors');
  const vendors = useLedgerStore(s => s.vendors);
  const [vendorId, setVendorId] = useState(conversation.linkedVendorId ?? '');
  const [amountText, setAmountText] = useState('');
  const [date, setDate] = useState(getLocalDateISO());
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [amountInvalid, setAmountInvalid] = useState(false);
  const [createdBillId, setCreatedBillId] = useState<string | null>(null);
  // No chosen currency yet: the form follows the workspace currency (which can arrive after mount);
  // the supplier default, then the person's own pick, takes over through the shared hook below.
  const [chosenCurrency, setChosenCurrency] = useState('');
  const billCurrency = chosenCurrency || currency;
  const currencyParty = vendors.find(v => v.id === vendorId) ?? null;
  // A supplier's own currency is the starting point, exactly as on a bill — but only while no amount
  // is typed: amounts already entered are never quietly reinterpreted in another currency.
  const starting = useStartingCurrency({
    isOpen: true, isNew: true, party: currencyParty, lines: [],
    home: currency, current: billCurrency,
    untouched: !amountText.trim(),
    onChange: code => { setChosenCurrency(code); return {}; },
  });

  const makeDraft = async () => {
    if (!attachment.documentId || busy) return;
    // A mistyped amount is refused before any command runs — never silently saved as a zero bill.
    const parsedAmount = parseReceiptAmount(amountText, billCurrency);
    if (amountText.trim() && parsedAmount === null) { setAmountInvalid(true); return; }
    setAmountInvalid(false);
    setBusy(true);
    try {
      // Stable for this exact bill across retries and remounts: a lost answer replays the same bill
      // instead of creating a second one, and a bill already created is resumed at the linking step.
      // The key is a bounded digest of the bill's identity — the command layer caps operation ids at
      // 128 characters, and a readable join of long ids once ran past it (after the bill was made).
      const operationId = `eml-bill-${sha256Hex([workspaceId, attachment.documentId, vendorId || 'none', amountText.trim() || 'blank', date, billCurrency].join('\u001f')).slice(0, 48)}`;
      let billId = createdBillId;
      if (!billId) {
        const file = (await getDoc(doc(db, 'documents', attachment.documentId)).catch(() => null))?.data() as { workspaceId?: string; fileUrl?: string } | undefined;
        if (!file || file.workspaceId !== workspaceId || !file.fileUrl) throw new Error('missing file');
        const vendor = vendors.find(v => v.id === vendorId);
        const draftBill = buildEmailStagedDraftBill({
          vendorId,
          vendorName: vendor?.name || message.from.name || message.from.address || 'Email sender',
          amountCents: parsedAmount ?? 0,
          taxAmountCents: 0,
          currency: billCurrency,
          date,
          receiptDocId: '',
          emailFrom: message.from.address,
          emailSubject: message.subject,
          emailMessageId: message.id,
        });
        const created = await runNamedCommand<{ documentId?: string }>('bill.create', { bill: draftBill }, { workspaceId, operationId });
        billId = created?.documentId ?? null;
        if (!billId) throw new Error('no bill id');
        setCreatedBillId(billId);
      }
      await runNamedCommand('document.save', { id: attachment.documentId, linkedCollection: 'bills', linkedId: billId }, { workspaceId, operationId: `${operationId}-link` });
      setDone(true);
      toast.success(t('draftBillDone'));
    } catch { toast.error(t('draftBillFailed')); }
    finally { setBusy(false); }
  };

  if (done) {
    return (
      <p role="status" className="mt-1 text-sm text-[var(--muted)]">
        {t('draftBillDone')}{' '}
        <button type="button" className="btn-quiet" onClick={onOpenPurchases}>{t('openPurchases')}</button>
      </p>
    );
  }
  return (
    <span className="mt-1 flex flex-wrap items-end gap-2">
      <span className="text-xs font-bold text-[var(--text)]">{t('draftBillHeading')}</span>
      <label className="text-xs text-[var(--muted)]">
        {t('draftBillVendor')}{' '}
        <select value={vendorId} disabled={busy || Boolean(createdBillId)} onChange={e => setVendorId(e.target.value)} className="input-field rounded border border-[var(--line)] bg-[var(--surface)] px-1 py-1 text-sm text-[var(--text)]">
          <option value="">—</option>
          {vendors.map(v => <option key={v.id} value={v.id}>{v.name || v.id}</option>)}
        </select>
      </label>
      <label className="text-xs text-[var(--muted)]">
        {t('draftBillAmount')}{' '}
        <input value={amountText} disabled={busy || Boolean(createdBillId)} onChange={e => setAmountText(e.target.value)} inputMode="decimal" dir="ltr"
          className="input-field w-24 rounded border border-[var(--line)] bg-[var(--surface)] px-1 py-1 text-sm text-[var(--text)]" />
      </label>
      {amountInvalid ? <span role="alert" className="text-xs font-bold text-[var(--neg)]">{t('draftBillAmountInvalid')}</span> : null}
      <label className="text-xs text-[var(--muted)]">
        {t('draftBillDate')}{' '}
        <input type="date" value={date} disabled={busy || Boolean(createdBillId)} onChange={e => setDate(e.target.value)} dir="ltr"
          className="input-field rounded border border-[var(--line)] bg-[var(--surface)] px-1 py-1 text-sm text-[var(--text)]" />
      </label>
      <label className="text-xs text-[var(--muted)]">
        {t('draftBillCurrency')}{' '}
        <select value={billCurrency} disabled={busy || Boolean(createdBillId)} onChange={e => starting.pick(e.target.value)} className="input-field rounded border border-[var(--line)] bg-[var(--surface)] px-1 py-1 text-sm text-[var(--text)]">
          {documentCurrencies(currency, billCurrency, vendors).map(c => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
      <button type="button" className="btn-quiet" disabled={busy || !billCurrency} onClick={() => void makeDraft()}>
        {busy ? t('draftBillCreating') : t('draftBillButton')}
      </button>
    </span>
  );
}
