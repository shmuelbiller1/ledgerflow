import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Copy, Download, Mail, Paperclip, Send, ShieldAlert } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import { runCommand } from '../../../lib/runCommand';
import { runNamedCommand } from '../../../lib/commandByName';
import { db } from '../../../firebase';
import { doc, getDoc } from '../../../lib/db/firestore';
import { safeDownloadDocumentUrl } from '../../../lib/documentUrl';
import { buildEmailStagedDraftBill } from '../../../lib/receiptEmailParser';
import { parseReceiptAmount } from '../../../lib/snapReceipt';
import { getLocalDateISO } from '../../../lib/utils';
import { emailInbox } from '../../../locales/areas/email-inbox';
import { useArea } from '../../../locales/useArea';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';

interface AttachmentView {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  status: 'saved' | 'refused' | 'with_message' | 'not_fetched';
  documentId?: string;
  refusal?: string;
  refusalMessage?: string;
}

interface MessageView {
  id: string;
  direction: 'in' | 'out';
  from: { address: string; name: string };
  to: string[];
  subject: string;
  textBody: string;
  htmlBody: string;
  receivedAt: string;
  auth?: { spf: string; dkim: string; dmarc: string };
  warnings: string[];
  links?: string[];
  attachments: AttachmentView[];
}

interface ConversationView {
  id: string;
  subject: string;
  snippet: string;
  lastFrom: string;
  lastMessageAt: string;
  suspicious?: boolean;
  linkedCustomerId: string | null;
  linkedVendorId: string | null;
  linkedInvoiceId: string | null;
  linkedBillId: string | null;
}

interface AddressView {
  configuration: { domain: boolean; webhookSecret: boolean; sending: boolean };
  address: string | null;
  localPart: string | null;
  enabled: boolean;
}

const enc = encodeURIComponent;

/**
 * The business email inbox (K-35): conversations on this workspace's own receiving address. Mail is read
 * here, never acted on automatically — a person links records, makes a draft bill from a kept file, and
 * presses Send themselves. HTML mail shows in a sandboxed iframe (`sandbox=""`, no scripts, no same-origin)
 * from the server's cleaned copy; pictures stay blocked until asked for. Files only ever download.
 */
export default function EmailInboxView() {
  const t = useArea(emailInbox);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const uid = useAuthStore(s => s.user?.uid ?? '');
  const workspace = useAuthStore(s => s.getCurrentWorkspace()) as { uid?: string; currency?: string } | undefined;
  const baseCurrency = useLedgerStore(s => s.baseCurrency);
  const currency = workspace?.currency || baseCurrency || '';
  const isOwner = Boolean(workspace?.uid && uid && workspace.uid === uid);
  const setActiveTab = useUIStore(s => s.setActiveTab);
  useLedgerCollections('bills', 'customers', 'invoices', 'vendors');
  // A slow answer must never land in a different workspace than the one it was asked for.
  const workspaceIdRef = useRef(workspaceId);
  useEffect(() => { workspaceIdRef.current = workspaceId; }, [workspaceId]);

  const [address, setAddress] = useState<AddressView | 'failed' | null>(null);
  const [conversations, setConversations] = useState<ConversationView[] | 'failed' | null>(null);
  const [openedId, setOpenedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<{ conversation: ConversationView; messages: MessageView[] } | 'failed' | null>(null);
  const [customName, setCustomName] = useState('');
  // Whose reply just went out, so the confirmation survives the reload that follows a send.
  const [sentReplyFor, setSentReplyFor] = useState<string | null>(null);
  // Switching workspace closes any open conversation before the new list loads (adjust during render).
  const [previousWorkspaceId, setPreviousWorkspaceId] = useState(workspaceId);
  if (previousWorkspaceId !== workspaceId) {
    setPreviousWorkspaceId(workspaceId);
    setOpenedId(null);
    setDetail(null);
  }
  const [busy, setBusy] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  const base = `/api/v1/workspaces/${enc(workspaceId)}/email-inbox`;

  const loadAddress = useCallback(async () => {
    const stillSameWorkspace = workspaceIdRef.current;
    try {
      const data = await runCommand<AddressView>({ path: `${base}/address`, method: 'GET' });
      if (workspaceIdRef.current !== stillSameWorkspace) return;
      setAddress(data);
    } catch {
      if (workspaceIdRef.current === stillSameWorkspace) setAddress('failed');
    }
  }, [base]);

  const loadList = useCallback(async () => {
    const stillSameWorkspace = workspaceIdRef.current;
    try {
      const data = await runCommand<{ conversations: ConversationView[] }>({ path: `${base}/conversations`, method: 'GET' });
      if (workspaceIdRef.current !== stillSameWorkspace) return;
      setConversations(data.conversations);
    } catch {
      if (workspaceIdRef.current === stillSameWorkspace) setConversations('failed');
    }
  }, [base]);

  // The loaders set state only after their answers land (inside these callbacks, never synchronously
  // in the effect body — react-hooks/set-state-in-effect), and each re-checks the workspace it asked for.
  useEffect(() => {
    if (!workspaceId) return;
    let active = true;
    void Promise.resolve()
      .then(async () => { if (active) await loadAddress(); })
      .then(async () => { if (active) await loadList(); });
    return () => { active = false; };
  }, [workspaceId, loadAddress, loadList]);

  const openConversation = useCallback(async (id: string) => {
    const stillSameWorkspace = workspaceIdRef.current;
    setOpenedId(id); setDetail(null);
    try {
      const data = await runCommand<{ conversation: ConversationView; messages: MessageView[] }>({ path: `${base}/conversations/${enc(id)}`, method: 'GET' });
      if (workspaceIdRef.current !== stillSameWorkspace) return;
      setDetail(data);
    } catch {
      if (workspaceIdRef.current === stillSameWorkspace) setDetail('failed');
    }
  }, [base]);

  const changeAddress = async (localPart?: string) => {
    const stillSameWorkspace = workspaceIdRef.current;
    setBusy(true);
    try {
      await runCommand({ path: `${base}/address`, method: 'POST', body: localPart ? { localPart } : {} });
      await loadAddress();
      if (workspaceIdRef.current !== stillSameWorkspace) return;
      toast.success(t('addressSaved'));
      setCustomName('');
    } catch {
      if (workspaceIdRef.current === stillSameWorkspace) toast.error(t('addressFailed'));
    }
    finally { setBusy(false); }
  };

  const setEnabled = async (enabled: boolean) => {
    const stillSameWorkspace = workspaceIdRef.current;
    setBusy(true);
    try {
      await runCommand({ path: `${base}/address`, method: 'PATCH', body: { enabled } });
      await loadAddress();
      if (workspaceIdRef.current !== stillSameWorkspace) return;
    } catch {
      if (workspaceIdRef.current === stillSameWorkspace) toast.error(t('addressFailed'));
    }
    finally { setBusy(false); }
  };

  const copyAddress = async () => {
    if (address === 'failed' || !address?.address) return;
    try { await navigator.clipboard.writeText(address.address); toast.success(t('copied')); }
    catch { toast.error(t('addressFailed')); }
  };

  const onListKeyDown = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const items = Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-email-conversation]') ?? []);
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    event.preventDefault();
    const next = event.key === 'ArrowDown' ? Math.min(items.length - 1, index + 1) : Math.max(0, index - 1);
    items[next]?.focus();
  };

  const configured = address !== 'failed' && address !== null ? address.configuration.domain && address.configuration.webhookSecret : false;

  const conversationRows = conversations && conversations !== 'failed' ? conversations : [];
  const inboxConversations = conversationRows.filter(row => !row.suspicious);
  const suspiciousConversations = conversationRows.filter(row => row.suspicious);
  const conversationButton = (row: ConversationView) => (
    <button key={row.id} type="button" data-email-conversation aria-current={openedId === row.id ? 'true' : undefined}
      onClick={() => void openConversation(row.id)}
      className={`w-full rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 text-start space-y-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--text)] ${openedId === row.id ? 'option-state' : ''}`}>
      <span className="block font-semibold text-[var(--text)]">{row.subject || t('noSubject')}</span>
      <span className="block text-xs text-[var(--muted)]">{row.lastFrom} · {formatWhen(row.lastMessageAt)}</span>
      <span className="block truncate text-sm text-[var(--muted)]">{row.snippet}</span>
    </button>
  );

  return (
    <main className="mx-auto w-full max-w-6xl p-3 sm:p-4 space-y-3" aria-label={t('title')}>
      <header>
        <h1 className="flex items-center gap-2 text-lg font-bold text-[var(--text)]">
          <Mail className="w-5 h-5" aria-hidden="true" /> {t('title')}
        </h1>
        <p className="text-sm text-[var(--muted)]">{t('subtitle')}</p>
      </header>

      {address === 'failed' || conversations === 'failed' ? (
        <p role="alert" className="text-sm text-[var(--neg)]">{t('loadFailed')}</p>
      ) : null}

      {address !== 'failed' && address !== null && !configured ? (
        <p role="status" className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 text-sm text-[var(--text)]">{t('notConfigured')}</p>
      ) : null}

      <section aria-label={t('addressHeading')} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 sm:p-4 space-y-2">
        <h2 className="text-sm font-bold text-[var(--text)]">{t('addressHeading')}</h2>
        {address === null ? <p role="status" className="text-sm text-[var(--muted)]">{t('loading')}</p>
          : address === 'failed' ? null
          : address.address ? (
            <>
              <p className="flex flex-wrap items-center gap-2">
                <code className="rounded bg-[var(--soft)] px-2 py-1 text-sm text-[var(--text)]" dir="ltr">{address.address}</code>
                <button type="button" className="btn-quiet" onClick={copyAddress} disabled={busy}>
                  <Copy className="w-4 h-4" aria-hidden="true" /> {t('copyAddress')}
                </button>
              </p>
              {!address.enabled ? <p role="status" className="text-sm text-[var(--neg)]">{t('addressOff')}</p> : null}
            </>
          ) : <p className="text-sm text-[var(--muted)]">{t('addressNone')}</p>}
        {isOwner ? (
          <div className="flex flex-wrap items-end gap-2">
            <button type="button" className="btn-quiet" disabled={busy || !configured} onClick={() => void changeAddress()}>
              {address !== 'failed' && address?.address ? t('replaceAddress') : t('createAddress')}
            </button>
            {address !== 'failed' && address?.address ? (
              <button type="button" className="btn-quiet" disabled={busy} onClick={() => void setEnabled(!address.enabled)}>
                {address.enabled ? t('turnOff') : t('turnOn')}
              </button>
            ) : null}
            <label className="text-sm text-[var(--muted)]">
              {t('customAddressLabel')}{' '}
              <input value={customName} onChange={e => setCustomName(e.target.value)} disabled={busy || !configured}
                className="input-field rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]" dir="ltr" />
            </label>
            <button type="button" className="btn-quiet" disabled={busy || !configured || !customName.trim()} onClick={() => void changeAddress(customName.trim())}>
              {t('customAddressApply')}
            </button>
          </div>
        ) : <p className="text-xs text-[var(--muted)]">{t('ownerOnlyAddress')}</p>}
      </section>

      <div className="grid gap-3 md:grid-cols-[320px_1fr] items-start">
        <section aria-label={t('conversations')} className={openedId ? 'hidden md:block' : 'block'}>
          <h2 className="sr-only">{t('conversations')}</h2>
          {conversations === null ? <p role="status" className="text-sm text-[var(--muted)]">{t('loading')}</p>
            : conversations === 'failed' ? null
            : conversations.length === 0 ? <p className="text-sm text-[var(--muted)]">{t('noConversations')}</p>
            : (
              <>
              {/* eslint-disable-next-line jsx-a11y/no-static-element-interactions -- arrow keys move between the native buttons inside */}
              <div ref={listRef} onKeyDown={onListKeyDown} className="space-y-3">
                {inboxConversations.length || !suspiciousConversations.length ? (
                  <div className="space-y-2">
                    <h3 className="text-sm font-bold text-[var(--text)]">{t('inboxHeading')}</h3>
                    {inboxConversations.map(conversationButton)}
                  </div>
                ) : null}
                {suspiciousConversations.length ? (
                  <div className="space-y-2">
                    <h3 className="flex items-center gap-2 text-sm font-bold text-[var(--neg)]">
                      <ShieldAlert className="w-4 h-4" aria-hidden="true" /> {t('suspiciousHeading')}
                    </h3>
                    <p className="text-xs text-[var(--muted)]">{t('suspiciousNote')}</p>
                    {suspiciousConversations.map(conversationButton)}
                  </div>
                ) : null}
              </div>
              </>
            )}
        </section>

        <section aria-label={t('conversations')} className={openedId ? 'block' : 'hidden md:block'}>
          {!openedId ? <p className="text-sm text-[var(--muted)]">{t('noConversations')}</p>
            : detail === null ? <p role="status" className="text-sm text-[var(--muted)]">{t('loading')}</p>
            : detail === 'failed' ? <p role="alert" className="text-sm text-[var(--neg)]">{t('loadFailed')}</p>
            : (
              <ConversationDetail
                key={detail.conversation.id}
                base={base} workspaceId={workspaceId} currency={currency}
                initial={detail.conversation} messages={detail.messages}
                replySent={sentReplyFor === detail.conversation.id}
                onReplySent={() => setSentReplyFor(detail.conversation.id)}
                onReplyEdited={() => setSentReplyFor(null)}
                onChanged={() => { void loadList(); void openConversation(detail.conversation.id); }}
                onOpenPurchases={() => setActiveTab('purchases')}
              />
            )}
        </section>
      </div>
    </main>
  );
}

function formatWhen(iso: string): string {
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) ? date.toLocaleString() : iso;
}

interface PartyOption { id: string; label: string }

function ConversationDetail({ base, workspaceId, currency, initial, messages, replySent, onReplySent, onReplyEdited, onChanged, onOpenPurchases }: {
  base: string;
  workspaceId: string;
  currency: string;
  initial: ConversationView;
  messages: MessageView[];
  replySent: boolean;
  onReplySent: () => void;
  onReplyEdited: () => void;
  onChanged: () => void;
  onOpenPurchases: () => void;
}) {
  const t = useArea(emailInbox);
  const vendors = useLedgerStore(s => s.vendors);
  const customers = useLedgerStore(s => s.customers);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const [conversation, setConversation] = useState(initial);
  const [links, setLinks] = useState({ customerId: initial.linkedCustomerId ?? '', vendorId: initial.linkedVendorId ?? '', invoiceId: initial.linkedInvoiceId ?? '', billId: initial.linkedBillId ?? '' });
  const [replyText, setReplyText] = useState('');
  const [sending, setSending] = useState(false);
  const [savingLinks, setSavingLinks] = useState(false);
  const canReply = messages.some(row => row.direction === 'in' && row.from.address);

  const saveLinks = async (): Promise<boolean> => {
    setSavingLinks(true);
    try {
      const data = await runCommand<{ conversation: ConversationView }>({
        path: `${base}/conversations/${enc(conversation.id)}/links`, method: 'PATCH',
        body: {
          customerId: links.customerId || null, vendorId: links.vendorId || null,
          invoiceId: links.invoiceId || null, billId: links.billId || null,
        },
      });
      setConversation(data.conversation);
      toast.success(t('linkSaved'));
      onChanged();
      return true;
    } catch {
      toast.error(t('linkFailed'));
      return false;
    }
    finally { setSavingLinks(false); }
  };

  const sendReply = async () => {
    const text = replyText.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await runCommand({ path: `${base}/conversations/${enc(conversation.id)}/reply`, method: 'POST', body: { text } });
      setReplyText('');
      onReplySent();
      toast.success(t('sent'));
      onChanged();
    } catch { toast.error(t('sendFailed')); }
    finally { setSending(false); }
  };

  const customerOptions: PartyOption[] = customers.map(row => ({ id: row.id, label: row.name || row.id }));
  const vendorOptions: PartyOption[] = vendors.map(row => ({ id: row.id, label: row.name || row.id }));
  const invoiceOptions: PartyOption[] = invoices.map(row => ({ id: row.id, label: `${row.number || row.id} · ${row.customerName || ''}`.trim() }));
  const billOptions: PartyOption[] = bills.map(row => ({ id: row.id, label: `${row.number || row.id} · ${row.vendorName || ''}`.trim() }));

  return (
    <div className="space-y-3">
      <h2 className="text-base font-bold text-[var(--text)]">{conversation.subject || t('noSubject')}</h2>

      <section aria-label={t('linkHeading')} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2">
        <h3 className="text-sm font-bold text-[var(--text)]">{t('linkHeading')}</h3>
        <div className="grid gap-2 sm:grid-cols-2">
          <LinkSelect label={t('linkCustomer')} noneLabel={t('linkNone')} value={links.customerId} options={customerOptions} onChange={v => setLinks(s => ({ ...s, customerId: v }))} />
          <LinkSelect label={t('linkVendor')} noneLabel={t('linkNone')} value={links.vendorId} options={vendorOptions} onChange={v => setLinks(s => ({ ...s, vendorId: v }))} />
          <LinkSelect label={t('linkInvoice')} noneLabel={t('linkNone')} value={links.invoiceId} options={invoiceOptions} onChange={v => setLinks(s => ({ ...s, invoiceId: v }))} />
          <LinkSelect label={t('linkBill')} noneLabel={t('linkNone')} value={links.billId} options={billOptions} onChange={v => setLinks(s => ({ ...s, billId: v }))} />
        </div>
        <button type="button" className="btn-quiet" disabled={savingLinks} onClick={() => void saveLinks()}>{t('linkSave')}</button>
      </section>

      {messages.map(message => (
        <MessageCard key={message.id} base={base} workspaceId={workspaceId} currency={currency} message={message}
          conversation={conversation} onOpenPurchases={onOpenPurchases} onChanged={onChanged} />
      ))}

      <section aria-label={t('replyHeading')} className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2">
        <h3 className="text-sm font-bold text-[var(--text)]">{t('replyHeading')}</h3>
        {!canReply ? <p role="status" className="text-sm text-[var(--muted)]">{t('noReplyTarget')}</p> : null}
        <label className="sr-only" htmlFor="email-inbox-reply">{t('replyPlaceholder')}</label>
        <textarea id="email-inbox-reply" value={replyText} onChange={e => { setReplyText(e.target.value); onReplyEdited(); }} rows={4}
          placeholder={t('replyPlaceholder')} disabled={!canReply || sending}
          className="input-field w-full rounded border border-[var(--line)] bg-[var(--surface)] p-2 text-sm text-[var(--text)]" />
        <button type="button" className="btn-quiet" disabled={!canReply || sending || !replyText.trim()} onClick={() => void sendReply()}>
          <Send className="w-4 h-4" aria-hidden="true" /> {sending ? t('sending') : t('sendReply')}
        </button>
        {replySent ? <p role="status" className="text-sm text-[var(--muted)]">{t('sent')}</p> : null}
      </section>
    </div>
  );
}

function LinkSelect({ label, noneLabel, value, options, onChange }: {
  label: string; noneLabel: string; value: string; options: PartyOption[]; onChange: (value: string) => void;
}) {
  return (
    <label className="block text-sm text-[var(--muted)]">
      {label}{' '}
      <select value={value} onChange={e => onChange(e.target.value)}
        className="input-field mt-1 w-full rounded border border-[var(--line)] bg-[var(--surface)] px-2 py-1.5 text-sm text-[var(--text)]">
        <option value="">{noneLabel}</option>
        {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </label>
  );
}

function MessageCard({ base, workspaceId, currency, message, conversation, onOpenPurchases, onChanged }: {
  base: string;
  workspaceId: string;
  currency: string;
  message: MessageView;
  conversation: ConversationView;
  onOpenPurchases: () => void;
  onChanged: () => void;
}) {
  const t = useArea(emailInbox);
  const [mode, setMode] = useState<'text' | 'html'>('text');
  const [withImages, setWithImages] = useState(false);
  const [html, setHtml] = useState<string | null>(null);
  const [htmlFailed, setHtmlFailed] = useState(false);

  const loadHtml = useCallback(async (images: boolean) => {
    setHtmlFailed(false);
    try {
      const data = await runCommand<{ html: string }>({ path: `${base}/messages/${enc(message.id)}/html${images ? '?images=1' : ''}`, method: 'GET' });
      setHtml(data.html);
    } catch { setHtmlFailed(true); }
  }, [base, message.id]);

  const showHtml = () => { setMode('html'); if (html === null) void loadHtml(withImages); };
  const toggleImages = () => {
    const next = !withImages;
    setWithImages(next);
    void loadHtml(next);
  };

  // Links live outside the sandboxed frame: shown in full, copied exactly, opened only after asking.
  const copyLink = async (link: string) => {
    try { await navigator.clipboard.writeText(link); toast.success(t('copied')); }
    catch { toast.error(t('addressFailed')); }
  };
  const openLink = (link: string) => {
    if (window.confirm(t('openLinkConfirm'))) window.open(link, '_blank', 'noopener,noreferrer');
  };

  const [refetchingId, setRefetchingId] = useState<string | null>(null);
  // Suspicious mail never offers a draft bill, even after a person fetches a held file.
  const messageSuspicious = message.warnings.includes('sender_auth_failed') || message.warnings.includes('sender_impostor');
  const refetch = async (attachment: AttachmentView) => {
    if (refetchingId) return;
    setRefetchingId(attachment.id);
    try {
      const data = await runCommand<{ attachment: AttachmentView }>({
        path: `${base}/messages/${enc(message.id)}/attachments/${enc(attachment.id)}/refetch`, method: 'POST', body: {},
      });
      if (data.attachment.status === 'saved') toast.success(t('fileRefetched'));
      onChanged();
    } catch { toast.error(t('refetchFailed')); }
    finally { setRefetchingId(null); }
  };

  const download = async (attachment: AttachmentView) => {
    if (!attachment.documentId) return;
    const file = (await getDoc(doc(db, 'documents', attachment.documentId)).catch(() => null))?.data() as { workspaceId?: string; fileUrl?: string } | undefined;
    const url = file?.workspaceId === workspaceId ? safeDownloadDocumentUrl(file.fileUrl) : null;
    if (!url) { toast.error(t('loadFailed')); return; }
    const link = document.createElement('a');
    link.href = url;
    link.download = attachment.filename || 'email-file';
    link.rel = 'noreferrer';
    link.target = '_blank';
    link.click();
  };

  return (
    <article className="rounded-xl border border-[var(--line)] bg-[var(--panel)] p-3 space-y-2">
      <header className="text-xs text-[var(--muted)] space-y-0.5">
        <p>{t('from')}: <span className="text-[var(--text)]">{message.direction === 'out' ? t('you') : (message.from.name || message.from.address)}</span>{message.from.name && message.direction === 'in' ? <span dir="ltr"> ({message.from.address})</span> : null} · {formatWhen(message.receivedAt)}</p>
        {message.to.length ? <p>{t('to')}: <span dir="ltr">{message.to.join(', ')}</span></p> : null}
        {message.auth ? <p>{t('authLine', { spf: message.auth.spf, dkim: message.auth.dkim, dmarc: message.auth.dmarc })}</p> : null}
      </header>

      {message.warnings.map(warning => (
        <p key={warning} role="alert" className="flex gap-2 rounded border border-[var(--brass-line)] bg-[var(--brass-soft)] p-2 text-sm text-[var(--text)]">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{warningText(t, warning)}</span>
        </p>
      ))}

      {message.htmlBody ? (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2" role="group" aria-label={t('viewHtml')}>
            <button type="button" className={mode === 'text' ? 'btn-quiet option-state' : 'btn-quiet'} aria-pressed={mode === 'text'} onClick={() => setMode('text')}>{t('viewText')}</button>
            <button type="button" className={mode === 'html' ? 'btn-quiet option-state' : 'btn-quiet'} aria-pressed={mode === 'html'} onClick={showHtml}>{t('viewHtml')}</button>
            {mode === 'html' ? (
              <button type="button" className={withImages ? 'btn-quiet option-state' : 'btn-quiet'} aria-pressed={withImages} onClick={toggleImages}>
                {withImages ? t('hidePictures') : t('showPictures')}
              </button>
            ) : null}
          </div>
          {!withImages && mode === 'html' ? <p className="text-xs text-[var(--muted)]">{t('picturesBlocked')}</p> : null}
          {mode === 'html' ? (
            htmlFailed ? <p role="alert" className="text-sm text-[var(--neg)]">{t('loadFailed')}</p>
            : html === null ? <p role="status" className="text-sm text-[var(--muted)]">{t('loading')}</p>
            : <iframe title={message.subject || t('noSubject')} sandbox="" srcDoc={html} className="h-72 w-full rounded border border-[var(--line)] bg-white" />
          ) : (
            <pre className="whitespace-pre-wrap text-sm text-[var(--text)]">{message.textBody}</pre>
          )}
        </div>
      ) : (
        <pre className="whitespace-pre-wrap text-sm text-[var(--text)]">{message.textBody}</pre>
      )}

      {message.links?.length ? (
        <section aria-label={t('linksHeading')} className="space-y-1 border-t border-[var(--line)] pt-2">
          <h4 className="text-sm font-bold text-[var(--text)]">{t('linksHeading')}</h4>
          <ul className="space-y-1">
            {message.links.map(link => (
              <li key={link} className="flex flex-wrap items-center gap-2 text-sm">
                <span dir="ltr" className="break-all text-[var(--text)]">{link}</span>
                <button type="button" className="btn-quiet" onClick={() => void copyLink(link)}>{t('copyLink')}</button>
                <button type="button" className="btn-quiet" onClick={() => openLink(link)}>{t('openLink')}</button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {message.attachments.length ? (
        <section aria-label={t('filesHeading')} className="space-y-2 border-t border-[var(--line)] pt-2">
          <h4 className="flex items-center gap-2 text-sm font-bold text-[var(--text)]">
            <Paperclip className="w-4 h-4" aria-hidden="true" /> {t('filesHeading')}
          </h4>
          <p className="text-xs text-[var(--muted)]">{t('attachNote')}</p>
          <ul className="space-y-2">
            {message.attachments.map(attachment => (
              <li key={attachment.id} className="text-sm text-[var(--text)]">
                <span className="font-medium">{attachment.filename}</span>{' '}
                <span className="text-[var(--muted)]">({Math.round(attachment.sizeBytes / 1024)} KB)</span>
                {attachment.status === 'saved' ? (
                  <>
                    <span className="text-[var(--muted)]"> — {t('fileSaved')}</span>{' '}
                    <button type="button" className="btn-quiet" onClick={() => void download(attachment)}>
                      <Download className="w-4 h-4" aria-hidden="true" /> {t('downloadFile')}
                    </button>
                    {!messageSuspicious ? (
                      <DraftBillForm workspaceId={workspaceId} currency={currency} attachment={attachment} message={message}
                        conversation={conversation} onOpenPurchases={onOpenPurchases} />
                    ) : null}
                  </>
                ) : attachment.status === 'with_message' ? (
                  <span className="text-[var(--muted)]"> — {t('fileKeptWithMessage')}</span>
                ) : attachment.status === 'not_fetched' ? (
                  <>
                    <span role="status" className="text-[var(--neg)]"> — {t('fileRefusal.not_fetched')}</span>{' '}
                    <button type="button" className="btn-quiet" disabled={refetchingId === attachment.id} onClick={() => void refetch(attachment)}>
                      <Download className="w-4 h-4" aria-hidden="true" /> {t('fetchFile')}
                    </button>
                  </>
                ) : (
                  <>
                    <span role="status" className="text-[var(--neg)]"> — {attachment.refusal === 'refused_by_storage_check' && attachment.refusalMessage ? attachment.refusalMessage : (attachment.refusal ? refusalText(t, attachment.refusal) : (attachment.refusalMessage || ''))}</span>
                    {attachment.refusal === 'download_failed' || attachment.refusal === 'storage_full' ? (
                      <>
                        {' '}
                        <button type="button" className="btn-quiet" disabled={refetchingId === attachment.id} onClick={() => void refetch(attachment)}>
                          <Download className="w-4 h-4" aria-hidden="true" /> {t('tryAgainFile')}
                        </button>
                      </>
                    ) : null}
                  </>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </article>
  );
}

function DraftBillForm({ workspaceId, currency, attachment, message, conversation, onOpenPurchases }: {
  workspaceId: string;
  currency: string;
  attachment: AttachmentView;
  message: MessageView;
  conversation: ConversationView;
  onOpenPurchases: () => void;
}) {
  const t = useArea(emailInbox);
  const vendors = useLedgerStore(s => s.vendors);
  const [vendorId, setVendorId] = useState(conversation.linkedVendorId ?? '');
  const [amountText, setAmountText] = useState('');
  const [date, setDate] = useState(getLocalDateISO());
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  const makeDraft = async () => {
    if (!attachment.documentId || busy) return;
    setBusy(true);
    try {
      const file = (await getDoc(doc(db, 'documents', attachment.documentId)).catch(() => null))?.data() as { workspaceId?: string; fileUrl?: string } | undefined;
      if (!file || file.workspaceId !== workspaceId || !file.fileUrl) throw new Error('missing file');
      const amountCents = parseReceiptAmount(amountText, currency) ?? 0;
      const vendor = vendors.find(v => v.id === vendorId);
      const draftBill = buildEmailStagedDraftBill({
        vendorId,
        vendorName: vendor?.name || message.from.name || message.from.address || 'Email sender',
        amountCents,
        taxAmountCents: 0,
        currency,
        date,
        receiptDocId: '',
        emailFrom: message.from.address,
        emailSubject: message.subject,
        emailMessageId: message.id,
      });
      const created = await runNamedCommand<{ documentId?: string }>('bill.create', { bill: draftBill }, { workspaceId });
      const billId = created?.documentId;
      if (!billId) throw new Error('no bill id');
      await runNamedCommand('document.save', { id: attachment.documentId, linkedCollection: 'bills', linkedId: billId }, { workspaceId });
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
        <select value={vendorId} onChange={e => setVendorId(e.target.value)} className="input-field rounded border border-[var(--line)] bg-[var(--surface)] px-1 py-1 text-sm text-[var(--text)]">
          <option value="">—</option>
          {vendors.map(v => <option key={v.id} value={v.id}>{v.name || v.id}</option>)}
        </select>
      </label>
      <label className="text-xs text-[var(--muted)]">
        {t('draftBillAmount')}{' '}
        <input value={amountText} onChange={e => setAmountText(e.target.value)} inputMode="decimal" dir="ltr"
          className="input-field w-24 rounded border border-[var(--line)] bg-[var(--surface)] px-1 py-1 text-sm text-[var(--text)]" />
      </label>
      <label className="text-xs text-[var(--muted)]">
        {t('draftBillDate')}{' '}
        <input type="date" value={date} onChange={e => setDate(e.target.value)} dir="ltr"
          className="input-field rounded border border-[var(--line)] bg-[var(--surface)] px-1 py-1 text-sm text-[var(--text)]" />
      </label>
      <button type="button" className="btn-quiet" disabled={busy || !currency} onClick={() => void makeDraft()}>
        {t('draftBillButton')}
      </button>
    </span>
  );
}

type RefusalCode = 'too_many_files' | 'too_large' | 'html_or_svg_never_kept' | 'type_not_kept' | 'refused_by_storage_check' | 'download_failed' | 'storage_full' | 'no_longer_available' | 'not_fetched';

function warningText(t: (key: 'warnings.sender_unverified' | 'warnings.sender_auth_failed' | 'warnings.bank_details_mentioned' | 'warnings.unverified_joined_conversation' | 'warnings.sender_impostor') => string, code: string): string {
  if (code === 'sender_impostor') return t('warnings.sender_impostor');
  if (code === 'sender_auth_failed') return t('warnings.sender_auth_failed');
  if (code === 'bank_details_mentioned') return t('warnings.bank_details_mentioned');
  if (code === 'unverified_joined_conversation') return t('warnings.unverified_joined_conversation');
  return t('warnings.sender_unverified');
}

function refusalText(t: (key: 'fileRefusal.too_many_files' | 'fileRefusal.too_large' | 'fileRefusal.html_or_svg_never_kept' | 'fileRefusal.type_not_kept' | 'fileRefusal.refused_by_storage_check' | 'fileRefusal.download_failed' | 'fileRefusal.storage_full' | 'fileRefusal.no_longer_available' | 'fileRefusal.not_fetched') => string, code: string | undefined): string {
  switch (code as RefusalCode) {
    case 'too_many_files': return t('fileRefusal.too_many_files');
    case 'too_large': return t('fileRefusal.too_large');
    case 'html_or_svg_never_kept': return t('fileRefusal.html_or_svg_never_kept');
    case 'refused_by_storage_check': return t('fileRefusal.refused_by_storage_check');
    case 'download_failed': return t('fileRefusal.download_failed');
    case 'storage_full': return t('fileRefusal.storage_full');
    case 'no_longer_available': return t('fileRefusal.no_longer_available');
    case 'not_fetched': return t('fileRefusal.not_fetched');
    default: return t('fileRefusal.type_not_kept');
  }
}
