import React, { useEffect, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import PlaidConnectButton from '../finance/PlaidConnectButton';

import { readBankStatuses } from '../../lib/bankFeedStatus';
import type { BankStatus } from '../../lib/bankFeedStatus';
import { runCommand, type CommandBody } from '../../lib/runCommand';
import { dashboardWords } from '../../locales/areas/dashboard';
import { useArea } from '../../locales/useArea';
export default function BankFeedHealth() {
  const t = useArea(dashboardWords);
  const uid = useAuthStore(state => state.user?.uid), workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const [refresh, setRefresh] = useState(0);
  return <><button type="button" onClick={() => setRefresh(value => value + 1)} className="min-h-11 underline">{t('bankFeedHealth.refreshConnectionStatus')}</button><ConnectionStatus key={`${uid}:${workspaceId}:${refresh}`} /></>;
}
function ConnectionStatus() {
  const t = useArea(dashboardWords);
  const uid = useAuthStore(state => state.user?.uid), workspaceId = useAuthStore(state => state.currentWorkspaceId);
  const activeWorkspaceId = useAuthStore(state => state.getCurrentWorkspace()?.id);
  const role = useCurrentRole();
  const [result, setResult] = useState<{ banks?: BankStatus[]; error?: string }>({});
  useEffect(() => {
    if (!uid || !workspaceId || activeWorkspaceId !== workspaceId) return;
    let cancelled = false;
    const controller = new AbortController();
    (async () => {
      if (cancelled) return;
      const banks = readBankStatuses(await runCommand<CommandBody>({
        path: `/api/v1/plaid/banks?workspaceId=${encodeURIComponent(workspaceId)}`,
        signal: controller.signal,
      }));
      if (!cancelled) setResult({ banks });
    })().catch(error => { if (!cancelled) setResult({ error: error instanceof Error ? error.message : dashboardWords.t('bankFeedHealth.couldNotReadBankStatus') }); });
    return () => { cancelled = true; controller.abort(); };
  }, [uid, workspaceId, activeWorkspaceId]);
  if (!uid) return <p>{t('bankFeedHealth.signSeeLiveBankConnection')}</p>;
  if (!workspaceId || activeWorkspaceId !== workspaceId) return <p>{t('bankFeedHealth.selectWorkspaceSeeItsBank')}</p>;
  if (result.error) return <p role="alert">{result.error}</p>;
  if (!result.banks) return <p role="status">{t('bankFeedHealth.loadingConnectionStatus')}</p>;
  return <><p className="text-sm text-[var(--muted)]">{t('bankFeedHealth.connectionStatusAloneDoesNot')}</p>
    {result.banks.length === 0 ? <p>{t('bankFeedHealth.noConnectedBanks')}</p> : <ul className="space-y-3">{result.banks.map(bank => <li key={bank.id} className="flex flex-wrap items-center justify-between gap-2"><bdi>{bank.institutionName}</bdi><span>{bank.status === 'login_required' ? t('bankFeedHealth.loginExpired') : bank.status === 'active' ? t('bankFeedHealth.activeConnection') : bank.status}</span><span>{t('bankFeedHealth.lastSuccessfulSync')} {bank.lastSyncedAt === undefined ? t('bankFeedHealth.notProvidedCurrentServer') : bank.lastSyncedAt === null ? t('bankFeedHealth.neverSuccessfullySynced') : <time dateTime={bank.lastSyncedAt}>{new Date(bank.lastSyncedAt).toLocaleString('en-US', { timeZoneName: 'short' })}</time>}</span>{bank.status === 'login_required' && role !== 'viewer' && <PlaidConnectButton bankId={bank.id} label={t('bankFeedHealth.reconnect')} />}</li>)}</ul>}
  </>;
}
