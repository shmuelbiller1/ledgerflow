import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Link2 } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useUIStore } from '../../stores/useUIStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { formatDate, formatCurrency } from '../../lib/utils';
import { MAX_LINK_NOTE, otherEnd, type EntryLink } from '../../lib/entryLinks';
import { runCommand, type CommandBody } from '../../lib/runCommand';
import { transactionsWords } from '../../locales/areas/transactions';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { baseAbsoluteTotal } from '../../lib/txFilters';
import type { Transaction } from '../../types';
import { useBookCurrency } from '../../hooks/useBookCurrency';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

async function call<T = CommandBody>(workspaceId: string, path: string, method: Method = 'GET', body?: unknown): Promise<T> {
  return runCommand<T>({
    path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/entry-links${path}`,
    method,
    ...(body === undefined ? {} : { body }),
  }) ?? {} as T;
}

type AmendLinkRole = 'original' | 'reversal' | 'correction';
type AmendLink = { id: string; role: AmendLinkRole };

/** F-21: links among the original entry, its reversal and its corrected copy, derived from their stored links. */
function amendmentLinks(transactions: Transaction[], transactionId: string): AmendLink[] {
  const byId = new Map(transactions.map(tx => [tx.id, tx]));
  const current = byId.get(transactionId);
  if (!current) return [];
  const meta = (current.metadata || {}) as Record<string, unknown>;
  const found = new Map<string, AmendLinkRole>();
  const add = (id: unknown, role: AmendLinkRole) => { if (typeof id === 'string' && id && id !== transactionId && byId.has(id)) found.set(id, role); };
  const isReversal = current.type === 'reversal' || meta.isReversal === true;
  const originalId = typeof meta.correctsTxId === 'string' ? meta.correctsTxId
    : typeof meta.amendmentOf === 'string' ? meta.amendmentOf
      : typeof meta.reversesTxId === 'string' ? meta.reversesTxId : '';
  if (isReversal) {
    add(meta.reversesTxId || meta.reversalOf, 'original');
    add(meta.amendmentCorrectedId, 'correction');
    if (!meta.amendmentCorrectedId && originalId) {
      for (const tx of transactions) if (tx.metadata?.amendmentReversalId === transactionId) add(tx.id, 'correction');
    }
  } else if (typeof meta.correctsTxId === 'string' || meta.isCorrection === true || meta.isAmendment === true) {
    add(meta.correctsTxId || meta.amendmentOf, 'original');
    add(meta.amendmentReversalId, 'reversal');
    const original = originalId ? byId.get(originalId) : undefined;
    if (!meta.amendmentReversalId && original) add((original as { reversalEventId?: string }).reversalEventId, 'reversal');
  } else {
    add((current as { reversalEventId?: string }).reversalEventId, 'reversal');
    for (const tx of transactions) {
      const m = (tx.metadata || {}) as Record<string, unknown>;
      if ((m.isCorrection === true || m.isAmendment === true) && (m.correctsTxId === transactionId || m.amendmentOf === transactionId)) add(tx.id, 'correction');
    }
  }
  return [...found.entries()].map(([id, role]) => ({ id, role }));
}

/**
 * Linked entries (M-10) in an entry's edit window: the entries said to belong with this one (a
 * refund and its sale, a transfer's two sides), each opening from here, and "Link another entry"
 * for owners, accountants and bookkeepers. A link changes nothing in the books.
 */
export default function EntryLinks({ transactionId }: { transactionId: string }) {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const uid = useAuthStore(s => s.user?.uid) || '';
  if (!workspaceId || !uid) return null;
  return <EntryLinksForScope key={JSON.stringify([workspaceId, uid, transactionId])} workspaceId={workspaceId} uid={uid} transactionId={transactionId} />;
}

function EntryLinksForScope({ workspaceId, uid, transactionId }: { workspaceId: string; uid: string; transactionId: string }) {
  const words = useArea(transactionsWords);
  const bookCurrency = useBookCurrency();
  const role = useCurrentRole();
  const transactions = useLedgerStore(s => s.transactions);
  const openRecord = useUIStore(s => s.openRecord);
  const [read, setRead] = useState<{ key: string; links?: EntryLink[]; error?: string } | null>(null);
  const [version, setVersion] = useState(0);
  const readKey = JSON.stringify([workspaceId, uid, transactionId, version]);
  const currentRead = read?.key === readKey ? read : null;
  const links = currentRead?.links || [];
  const amendLinks = amendmentLinks(transactions || [], transactionId);
  const [other, setOther] = useState('');
  const [note, setNote] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const alive = useRef(false);
  const canLink = ['owner', 'accountant', 'bookkeeper'].includes(role);

  useLayoutEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    if (!workspaceId || !uid) return;
    let live = true;
    call<{ links?: EntryLink[] }>(workspaceId, `?transactionId=${encodeURIComponent(transactionId)}`).then(data => {
      if (!Array.isArray(data?.links) || data.links.some(l => !l || typeof l.id !== 'string' || !l.id || typeof l.a !== 'string' || typeof l.b !== 'string' || !otherEnd(l, transactionId))) throw new Error(transactionsWords.t('entryLinks.serverReturnedInvalidLinkList'));
      if (live) setRead({ key: readKey, links: data.links });
    }).catch(err => { if (live) setRead({ key: readKey, error: err instanceof Error ? err.message : transactionsWords.t('entryLinks.linksCouldNotBeLoaded') }); });
    return () => { live = false; };
  }, [workspaceId, uid, transactionId, readKey]);

  if (!workspaceId || !uid) return null;
  const showManual = canLink || !currentRead?.links || links.length > 0;
  if (!showManual && amendLinks.length === 0) return null;
  const amendRole = (role: AmendLinkRole) => role === 'original' ? words('entryLinks.originalEntry')
    : role === 'reversal' ? words('entryLinks.reversalEntry') : words('entryLinks.correctedEntry');
  const describe = (id: string) => {
    const t = (transactions || []).find(x => x.id === id);
    return t ? `${formatDate(t.date)} · ${t.description || words('entryLinks.entry')} · ${formatCurrency(baseAbsoluteTotal(t, bookCurrency), bookCurrency)}` : words('entryLinks.entryNotLoadedHere');
  };
  const linked = new Set(links.map(l => otherEnd(l, transactionId)));
  const choices = [...(transactions || [])].filter(t => t.id !== transactionId && !linked.has(t.id)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 300);

  const stillCurrent = () => alive.current && useAuthStore.getState().currentWorkspaceId === workspaceId && useAuthStore.getState().user?.uid === uid;
  const link = async () => {
    if (!canLink || busyRef.current || !currentRead?.links || !choices.some(choice => choice.id === other)) return;
    busyRef.current = true; setBusy(true);
    try {
      const data = await call<{ link: EntryLink }>(workspaceId, '', 'POST', { a: transactionId, b: other, ...(note.trim() ? { note } : {}) });
      if (!data?.link?.id || otherEnd(data.link, transactionId) !== other) throw new Error(words('entryLinks.serverReturnedInvalidLinkReload'));
      if (!stillCurrent()) return;
      setRead(previous => previous?.key === readKey && previous.links ? { key: readKey, links: [...previous.links.filter(l => l.id !== data.link.id), data.link] } : previous);
      setOther(''); setNote(''); setAdding(false);
    } catch (err) {
      if (stillCurrent()) {
        toast.error(err instanceof Error ? err.message : String(err));
        setRead({ key: readKey, error: words('entryLinks.linkRequestDidNotComplete') });
      }
    }
    finally { busyRef.current = false; if (stillCurrent()) setBusy(false); }
  };
  const unlink = async (l: EntryLink) => {
    if (!canLink || busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try {
      await call(workspaceId, `/${encodeURIComponent(l.id)}`, 'DELETE');
      if (!stillCurrent()) return;
      setRead(previous => previous?.key === readKey && previous.links ? { key: readKey, links: previous.links.filter(x => x.id !== l.id) } : previous);
    } catch (err) {
      if (stillCurrent()) {
        toast.error(err instanceof Error ? err.message : String(err));
        setRead({ key: readKey, error: words('entryLinks.unlinkRequestDidNotComplete') });
      }
    }
    finally { busyRef.current = false; if (stillCurrent()) setBusy(false); }
  };

  return (
    <>
    {amendLinks.length > 0 && (
      <section aria-label={words('entryLinks.amendmentLinks')} className="space-y-2 rounded-xl border border-[var(--line)] p-3 text-sm">
        <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--muted)]"><Link2 className="w-3.5 h-3.5" aria-hidden="true" /> {words('entryLinks.amendmentLinks')}</h3>
        <ul className="space-y-1">
          {amendLinks.map(link => (
            <li key={`${link.role}-${link.id}`}>
              <button type="button" onClick={() => openRecord({ type: 'transaction', id: link.id })} className="text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance">
                <bdi>{amendRole(link.role)}: {link.id}</bdi>
              </button>
            </li>
          ))}
        </ul>
      </section>
    )}
    {showManual && (<section aria-label={words('entryLinks.linkedEntries')} className="space-y-2 rounded-xl border border-[var(--line)] p-3 text-sm">
      <h3 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-[var(--muted)]"><Link2 className="w-3.5 h-3.5" aria-hidden="true" /> {words('entryLinks.linkedEntries2', { count: currentRead?.links ? links.length : '…' })}</h3>
      {currentRead?.error ? <div role="alert" className="text-xs text-[var(--neg)]">{fillNodes(words('entryLinks.couldNotLoadLinkedEntries'), { error: currentRead.error, link: <button type="button" className="min-h-11 underline" onClick={() => setVersion(v => v + 1)}>{words('entryLinks.retryLoadingLinkedEntries')}</button> })}</div> : !currentRead?.links && <p className="text-xs text-[var(--muted)]">{words('entryLinks.loadingLinkedEntries')}</p>}
      <ul className="space-y-1">
        {links.map(l => {
          const id = otherEnd(l, transactionId)!;
          return (
            <li key={l.id} className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <button type="button" onClick={() => openRecord({ type: 'transaction', id })} className="text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance"><bdi>{describe(id)}</bdi></button>
                {l.note && <span className="text-xs text-[var(--muted)]"> · <bdi>{l.note}</bdi></span>}
              </span>
              {canLink && <button type="button" disabled={busy} onClick={() => void unlink(l)} className="text-xs text-[var(--neg)] link-affordance disabled:opacity-100 disabled:cursor-not-allowed disabled:text-[var(--muted)]">{words('entryLinks.unlink')}<span className="sr-only"> {describe(id)}</span></button>}
            </li>
          );
        })}
      </ul>
      {canLink && !adding && <button type="button" disabled={busy || !currentRead?.links} onClick={() => setAdding(true)} className="text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance disabled:opacity-100 disabled:cursor-not-allowed disabled:text-[var(--muted)]">{words('entryLinks.linkAnotherEntry')}</button>}
      {canLink && adding && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)] flex-1 min-w-60">{words('entryLinks.entry')}
            <select value={other} onChange={e => setOther(e.target.value)} className="input-field px-2 py-1.5 border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]">
              <option value="">{words('entryLinks.choose')}</option>
              {choices.map(t => <option key={t.id} value={t.id}>{describe(t.id)}</option>)}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs text-[var(--muted)]">{words('entryLinks.whyOptional')}<input value={note} maxLength={MAX_LINK_NOTE} onChange={e => setNote(e.target.value)} placeholder={words('entryLinks.refundSale')} className="input-field px-2 py-1.5 border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]" /></label>
          <button type="button" disabled={busy || !currentRead?.links || !choices.some(choice => choice.id === other)} onClick={() => void link()} className="rounded-lg bg-[var(--brass)] px-3 py-1.5 text-xs font-semibold text-[var(--on-brass)] disabled:opacity-100 disabled:cursor-not-allowed disabled:bg-[var(--surface)] disabled:text-[var(--muted)]">{words('entryLinks.link')}</button>
          <button type="button" onClick={() => setAdding(false)} className="text-xs text-[var(--muted)] link-affordance">{words('entryLinks.cancel')}</button>
        </div>
      )}
    </section>)}
    </>
  );
}
