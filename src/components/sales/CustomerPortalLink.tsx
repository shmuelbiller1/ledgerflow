import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { Link2 } from 'lucide-react';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { safeConfirm } from '../../lib/utils';
import type { Customer } from '../../types';
import { runCommand } from '../../lib/runCommand';
import { salesWords } from '../../locales/areas/sales';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

const linkPath = (workspaceId: string, customerId: string) =>
  `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/customers/${encodeURIComponent(customerId)}/portal-link`;

/**
 * The customer's portal link (K-27) on their page: make one (the customer sees their invoices and pays
 * them, no sign-in), copy it, make a new one (the old one stops working) or turn it off.
 */
export default function CustomerPortalLink({ customer }: { customer: Customer }) {
  const t = useArea(salesWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const uid = useAuthStore(s => s.user?.uid || '');
  const role = useCurrentRole();
  const canShare = role === 'owner' || role === 'accountant' || role === 'bookkeeper';
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const worldNodes = React.useMemo(() => dimensionNodes.filter(node => node.dimensionId === 'world'), [dimensionNodes]);
  const [worldSelection, setWorldSelection] = useState<{ customerId: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState<{ scope: string; message: string } | null>(null);
  const pending = useRef(false);
  const alive = useRef(false);
  const scope = JSON.stringify([workspaceId, uid, customer.id]);
  const currentScope = useRef(scope);
  useLayoutEffect(() => { currentScope.current = scope; }, [scope]);
  useLayoutEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  // the link's code is on no record: it is asked for, by someone who may share it. null until the answer arrives
  const [read, setRead] = useState<{ scope: string; token: string; worldId?: string } | { scope: string; error: string } | null>(null);
  const current = read?.scope === scope ? read : null;
  const token = current && 'token' in current ? current.token : '';
  // a live link's scope is the server's answer: the customer row can be older than the link (a restored backup)
  const storedWorldId = current && 'token' in current && current.token
    ? current.worldId || ''
    : String((customer as Customer & { portalWorldId?: string }).portalWorldId || '');
  const worldId = worldSelection?.customerId === customer.id ? worldSelection.value : storedWorldId;
  const readError = current && 'error' in current ? current.error : '';
  // each read and each change takes a number: an answer is kept only if nothing was started after it
  const latest = useRef(0);
  useEffect(() => {
    if (!workspaceId || !uid || !canShare) return;
    const mine = ++latest.current;
    runCommand<{ token?: string; worldId?: string }>({ path: linkPath(workspaceId, customer.id), method: 'GET' })
      .then(data => { if (mine === latest.current) setRead({ scope, token: data?.token || '', worldId: data?.worldId }); })
      .catch(err => { if (mine === latest.current) setRead({ scope, error: err instanceof Error ? err.message : String(err) }); });
    // portalTokenAt changes when someone else replaces the link or turns it off: ask again
  }, [workspaceId, uid, canShare, customer.id, customer.portalTokenAt, scope]);
  const needsRefresh = uncertain?.scope === scope;
  const link = token && !needsRefresh ? `${window.location.origin}/c/${token}` : '';
  const stillCurrent = () => alive.current && currentScope.current === scope && useAuthStore.getState().currentWorkspaceId === workspaceId && useAuthStore.getState().user?.uid === uid;

  const call = async (method: 'POST' | 'DELETE') => {
    if (!workspaceId || !uid || !canShare || pending.current || needsRefresh) return;
    pending.current = true;
    latest.current++;
    setBusy(true);
    try {
      const data = await runCommand<{ token?: string; worldId?: string }>({
        path: linkPath(workspaceId, customer.id),
        method,
        ...(method === 'POST' && worldId ? { body: { worldId } } : {}),
      }) ?? {};
      if (!stillCurrent()) return;
      if (method === 'POST' && (typeof data.token !== 'string' || !data.token.trim())) {
        throw new Error(t('customerPortalLink.serverAcceptedRequestButReturned'));
      }
      const next = method === 'POST' ? data.token! : null;
      setRead({ scope, token: next || '', worldId: data.worldId });
      useLedgerStore.setState(s => ({ customers: s.customers.map(c => (c.id === customer.id ? { ...c, portalWorldId: next ? data.worldId || undefined : undefined } : c)) }));
      if (next) {
        let copied = false;
        if (navigator.clipboard?.writeText) {
          try { await navigator.clipboard.writeText(`${window.location.origin}/c/${next}`); copied = true; } catch { copied = false; }
        }
        if (!stillCurrent()) return;
        toast.success(
          token
            ? (copied ? t('customerPortalLink.newLinkMadeCopiedOld') : t('customerPortalLink.newLinkMadeCopyBelow'))
            : (copied ? t('customerPortalLink.portalLinkMadeCopied') : t('customerPortalLink.portalLinkMadeCopyBelow'))
        );
      } else {
        toast.success(t('customerPortalLink.portalLinkTurnedOff'));
      }
    } catch (err) {
      if (stillCurrent()) {
        const message = err instanceof Error ? err.message : String(err);
        setUncertain({ scope, message });
        toast.error(message);
      }
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  };

  if (!canShare) return <p className="text-xs text-[var(--muted)]">{t('customerPortalLink.onlyOwnersAccountantsBookkeepersShare')}</p>;
  return (
    <section aria-labelledby={`portal-${customer.id}`} className="p-4 rounded-xl border border-[var(--line)] bg-[var(--surface)] space-y-2 text-sm">
      <h3 id={`portal-${customer.id}`} className="font-semibold text-[var(--text)] flex items-center gap-2"><Link2 className="w-4 h-4" aria-hidden="true" /> {t('customerPortalLink.customerPortal')}</h3>
      <p className="text-xs text-[var(--muted)]">{fillNodes(t('customerPortalLink.privateLinkWhereSeesTheir'), { name: <bdi>{customer.name}</bdi> })}</p>
      {worldNodes.length > 0 && !needsRefresh && <label className="block text-xs">{t('customerPortalLink.worldScopeOptional')} <select value={worldId} disabled={busy} onChange={event => setWorldSelection({ customerId: customer.id, value: event.target.value })} className="input-field ms-2 rounded border border-[var(--line)] bg-[var(--panel)] px-2 py-1"><option value="">{t('customerPortalLink.allWorlds')}</option>{worldNodes.map(node => <option key={node.id} value={node.id}>{node.description}</option>)}</select><span className="ms-2 text-[var(--muted)]">{t('customerPortalLink.scopedLinkShowsOnlyInvoices')}</span></label>}
      {needsRefresh ? (
        <p role="alert" className="text-xs text-[var(--neg)]">{t('customerPortalLink.couldNotConfirmLinksCurrent', { message: uncertain.message })}</p>
      ) : link ? (
        <div className="flex flex-wrap items-center gap-2">
          <input readOnly value={link} aria-label={t('customerPortalLink.portalLink')} dir="ltr" onFocus={e => e.currentTarget.select()}
            className="input-field flex-1 min-w-[16rem] px-2 py-1.5 text-xs border border-[var(--line)] rounded bg-[var(--panel)] text-[var(--text)]" />
          <button type="button" onClick={() => {
            if (!navigator.clipboard?.writeText) { toast.error(t('customerPortalLink.clipboardUnavailableSelectLinkCopy')); return; }
            void navigator.clipboard.writeText(link).then(() => toast.success(t('customerPortalLink.linkCopied'))).catch(() => { toast.error(t('customerPortalLink.couldNotCopyLinkClipboard')); });
          }}
            className="text-xs font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] link-affordance">{t('customerPortalLink.copy')}</button>
            <>
              <button type="button" disabled={busy} aria-busy={busy} onClick={() => { if (safeConfirm(t('customerPortalLink.makeNewLinkOldOne'))) void call('POST'); }}
                className="btn-quiet">{busy ? t('customerPortalLink.making') : t('customerPortalLink.newLink')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
              <button type="button" disabled={busy} aria-busy={busy} onClick={() => void call('DELETE')} className="btn-danger">{busy ? t('customerPortalLink.turningOff') : t('customerPortalLink.turnOff')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
            </>
        </div>
      ) : readError ? (
        <p role="alert" className="text-xs text-[var(--neg)]">{t('customerPortalLink.linkCouldNotBeRead', { readError })}</p>
      ) : !current && uid ? (
        <p role="status" className="text-xs text-[var(--muted)]">{t('customerPortalLink.loadingLink')}</p>
      ) : (
        <button type="button" disabled={busy} aria-busy={busy} onClick={() => void call('POST')}
          className="btn-primary">{busy ? t('customerPortalLink.making') : t('customerPortalLink.makePortalLink')}{busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
      )}
    </section>
  );
}
