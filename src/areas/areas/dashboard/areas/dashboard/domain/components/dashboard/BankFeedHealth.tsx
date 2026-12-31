import React, { useEffect, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import PlaidConnectButton from '../../areas/banking/ui/PlaidConnectButton';

import { readBankStatuses } from '../../areas/banking/domain/bankFeedStatus';
import type { BankStatus } from '../../areas/banking/domain/bankFeedStatus';
import { runCommand, type CommandBody } from '../../lib/runCommand';
import { dashboardWords } from '../../locales/areas/dashboard';
import { useArea } from '../../locales/useArea';
export default function BankFeedHealth() {
  const t = useArea(dashboardWords);
  const uid = useAuthStore(state => state.user?.uid), workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  return <><button type="button" disabled={busy} aria-busy={busy || undefined} onClick={() => setRefresh(value => value + 1)} className="min-h-11 underline disabled:opacity-50">{busy ? t('bankFeedHealth.loadingConnectionStatus') : t('bankFeedHealth.refreshConnectionStatus')}</button><ConnectionStatus key={`${uid}:${workspaceId}:${refresh}`} onBusy={setBusy} /></>;
}
function ConnectionStatus({ onBusy }: { onBusy: (busy: boolean) => void }) {
  const t = useArea(dashboardWords);
  const uid = useAuthStore(state => state.user?.uid), workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const activeWorkspaceId = useAuthStore(state => state.getCurrentWorkspace()?.id);
  const role = useCurrentRole();
  const [result, setResult] = useState<{ banks?: BankStatus[]; error?: string }>({});
  useEffect(() => {
    if (!uid || !workspaceId || activeWorkspaceId !== workspaceId) return;
    let cancelled = false;
    const controller = new AbortController();
    onBusy(true);
    (async () => {
      if (cancelled) return;
      const banks = readBankStatuses(await runCommand<CommandBody>({
        path: `/api/v1/plaid/banks?workspaceId=${encodeURIComponent(workspaceId)}`,
        signal: controller.signal,
      }));
      if (!cancelled) { setResult({ banks }); onBusy(false); }
    })().catch(error => { if (!cancelled) { setResult({ error: error instanceof Error ? error.message : dashboardWords.t('bankFeedHealth.couldNotReadBankStatus') }); onBusy(false); } });
    return () => { cancelled = true; controller.abort(); };
  }, [uid, workspaceId, activeWorkspaceId, onBusy]);
  if (!uid) return <p>{t('bankFeedHealth.signSeeLiveBankConnection')}</p>;
  if (!workspaceId || activeWorkspaceId !== workspaceId) return <p>{t('bankFeedHealth.selectWorkspaceSeeItsBank')}</p>;
  if (result.error) return <p role="alert">{result.error}</p>;
  if (!result.banks) return <p role="status">{t('bankFeedHealth.loadingConnectionStatus')}</p>;
  return <><p className="text-sm text-[var(--muted)]">{t('bankFeedHealth.connectionStatusAloneDoesNot')}</p>
    {result.banks.length === 0 ? <p>{t('bankFeedHealth.noConnectedBanks')}</p> : <ul className="space-y-3">{result.banks.map(bank => <li key={bank.id} className="flex flex-wrap items-center justify-between gap-2"><bdi>{bank.institutionName}</bdi><span>{bank.status === 'login_required' ? t('bankFeedHealth.loginExpired') : bank.status === 'active' ? t('bankFeedHealth.activeConnection') : bank.status}</span><span>{t('bankFeedHealth.lastSuccessfulSync')} {bank.lastSyncedAt === undefined ? t('bankFeedHealth.notProvidedCurrentServer') : bank.lastSyncedAt === null ? t('bankFeedHealth.neverSuccessfullySynced') : <time dateTime={bank.lastSyncedAt}>{new Date(bank.lastSyncedAt).toLocaleString('en-US', { timeZoneName: 'short' })}</time>}</span>{bank.status === 'login_required' && role !== 'viewer' && <PlaidConnectButton bankId={bank.id} label={t('bankFeedHealth.reconnect')} />}</li>)}</ul>}
  </>;
}
