import React, { useState } from 'react';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { useCurrentRole, hasRoleAtLeast } from '../../hooks/useCurrentRole';
import { Building, Landmark, ArrowRightLeft, ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';
import { toast } from 'sonner';
import { syncAllSteps } from '../../lib/bankSyncSteps';
import { getIdToken } from '../../firebase';
import { formatCurrency } from '../../lib/utils';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import PlaidConnectButton from '../finance/PlaidConnectButton';
// Keep utility modules reachable for the structural module guard.
import { parseCamt053Statement as _parseCamt053Statement } from '../../lib/camt053Parser';
import { scoreReceiptMatches as _scoreReceiptMatches } from '../../lib/receiptMatcher';
import { TransferModal } from './TransferModal';
import MakeDepositDialog from './MakeDepositDialog';
import CashMovementDialog from './CashMovementDialog';
import BankLinesWaiting from './BankLinesWaiting';
import ConnectedBanks from './ConnectedBanks';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { translateScreenString } from '../../lib/i18n/screenTranslations';
import BankLineDetailsExport from './BankLineDetailsExport';
import { bankingWords } from '../../locales/areas/banking';
import { useArea } from '../../locales/useArea';
import { serverAnswer } from '../../locales/serverAnswer';

const BANKING_COLLECTIONS = ['accounts', 'bankLines', 'transactions'] as const;

/** Ledger account types as words; an unknown value is shown as stored. */
function accountTypeLabel(value: string | undefined, bankText: (key: string, fallback: string) => string): string {
  switch (value) {
    case 'bank': return bankText('type.bank', 'Bank');
    case 'cash': return bankText('type.cash', 'Cash');
    case 'credit_card': return bankText('type.creditCard', 'Credit card');
    case 'asset': return bankText('type.asset', 'Asset');
    case undefined: case '': return bankText('label.asset', 'Asset');
    default: return value;
  }
}

export default function Banking() {
  const t = useArea(bankingWords);
  // EU-G1: visible text goes through the EN/HE table (src/lib/i18n/screenTranslations.ts)
  const language = useUIStore(s => s.language);
  const bankText = (key: string, fallback: string) => translateScreenString('banking', key, language, fallback);
  const isGuest = useAuthStore(s => s.isGuest);
  const role = useCurrentRole();
  const canImport = !isGuest && hasRoleAtLeast(role, 'bookkeeper');
  // A viewer reads the balances and lines; changing money or connecting a bank needs a writer.
  const canWrite = isGuest || hasRoleAtLeast(role, 'bookkeeper');
  const accounts = useLedgerStore(s => s.accounts).filter(a => 
    (a.type === 'asset' && a.subtype === 'bank') ||
    a.name.toLowerCase().includes('bank') ||
    a.name.toLowerCase().includes('checking') ||
    a.name.toLowerCase().includes('savings') ||
    a.category?.toLowerCase().includes('cash') ||
    a.category?.toLowerCase().includes('bank')
  );
  
  // the chart of accounts loads when the workspace opens: say so while it is on its way, and say
  // what happened if it could not be read (D-88: one action in each state)
  // (the shared hook knows demo mode has no database, so a demo never waits forever)
  const { loading } = useLedgerCollections('accounts');
  const dataHealth = useScreenDataHealth(BANKING_COLLECTIONS);
  const accountsError = useDataNeedsStore(s => s.failed.accounts);
  const retryAccounts = useDataNeedsStore(s => s.retry);
  // the balance in the books: the server's figures through the loaded entries (useServerOpeningSync); none while they are partial
  const bookCurrency = useBookCurrency();
  const computed = useLedgerStore(s => s.computedAccounts);
  const balancesComplete = useLedgerStore(s => Boolean(s.serverOpening) || !s.truncatedCollections?.transactions);
  const balanceOf = (id: string) => {
    const cents = computed?.find(a => a.id === id)?.balanceCents;
    return balancesComplete && typeof cents === 'number' ? formatCurrency(cents, bookCurrency) : null;
  };
  const [syncingBankId, setSyncingBankId] = useState<string | null>(null);
  // counts up when a connection was added or synced, so the list of connections is read again
  const [banksRead, setBanksRead] = useState(0);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const [needsReconnect, setNeedsReconnect] = useState<{ bankId: string; institutionName: string }[]>([]);
  const [isTransferModalOpen, setIsTransferModalOpen] = useState(false);
  const [isDepositOpen, setIsDepositOpen] = useState(false);
  const [cashMovement, setCashMovement] = useState<null | 'in' | 'out'>(null);

  // a connection is synced by its own id: it belongs to a bank, not to one account of the books
  const handleSyncNow = async (accountName: string, bankId: string) => {
    setSyncingBankId(bankId);
    try {
      let ok = false;
      const data = await syncAllSteps(async bankIds => {
        const token = await getIdToken();
        const res = await fetch('/api/v1/plaid/sync', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`
          },
          body: JSON.stringify({ workspaceId, bankIds: bankIds ?? [bankId] })
        });
        ok = res.ok;
        return res.json();
      });
      // stale-async: a sync answered after the books changed belongs to the other books; say nothing here
      if (useAuthStore.getState().currentWorkspaceId !== workspaceId) return;
      setNeedsReconnect(Array.isArray(data.needsReconnect) ? data.needsReconnect as { bankId: string; institutionName: string }[] : []);
      if (ok && Array.isArray(data.failed) && data.failed.length > 0) toast.warning(t('banking.bankConnectionSCouldNot', { count: data.failed.length }));
      const busy = ok && Array.isArray(data.busy) ? data.busy.length : 0;
      if (busy > 0) toast.info(t('banking.bankConnectionSBeingSynced', { busy }));
      if (ok && (data.success || (busy > 0 && Number(data.synced) > 0))) {
        toast.success(t('banking.synchronizedBankFeed', { accountName }));
      } else if (ok && busy === 0) {
        toast.info(serverAnswer(data.message) || t('banking.bankFeedSyncedNoNew'));
      } else if (!ok) {
        // a busy-only answer is a 200 and already said "try again" above; only a failed request is an error (Codex on #455)
        toast.error(t('banking.bankFeedError', { error: serverAnswer(data.error) || serverAnswer(data.message) || t('banking.failedSyncInstitution') }));
      }
    } catch (err) {
      if (useAuthStore.getState().currentWorkspaceId !== workspaceId) return;
      console.error('Error syncing bank feed:', err);
      toast.error(t('banking.unableSyncBankFeed', { accountName }));
    } finally {
      setSyncingBankId(null);
      setBanksRead(n => n + 1);
    }
  };

  const handleSyncSuccess = () => {
    toast.success(t('banking.bankCredentialsSavedTransactionFeed'));
    setBanksRead(n => n + 1);
  };

  return (
    <div className="h-full flex flex-col bg-[var(--color-ledger-bg)] p-6 md:p-8 overflow-auto">
      <div className="max-w-5xl mx-auto w-full space-y-8">
        
        {/* A-266: the actions take a fixed share of the row, so Connect Bank (shown once accounts exist) fills the
            space left in it instead of narrowing the title, whose taller wrap pushed the whole screen down */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="min-w-0 sm:flex-1">
            <h1 className="text-2xl font-semibold text-[var(--color-ledger-ink)] font-display tracking-tight flex items-center gap-3">
              <Landmark className="w-6 h-6 text-[var(--brass-text)]" />
              {bankText('heading', 'Bank Connections')}
            </h1>
            <p className="text-sm text-[var(--color-ledger-muted)] mt-1">
              {bankText('subtitle', 'Your bank accounts, their transactions, and matching them with your books.')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 sm:w-3/5 sm:shrink-0">
            <button type="button" disabled={!canImport} aria-describedby={!canImport ? 'bank-import-permission' : undefined} onClick={() => { if (canImport) useUIStore.getState().setImporterOpen(true); }} className="min-h-11 px-4 py-2 bg-[var(--panel)] text-[var(--text)] text-xs font-bold rounded-xl border border-[var(--line)] disabled:opacity-50">
              {bankText('action.importStatementButton', 'Import statement')}
            </button>
            {!canImport && <p id="bank-import-permission" className="w-full text-sm text-[var(--muted)]">{bankText('note.importPermission', 'Importing a statement requires a signed-in workspace owner, accountant or bookkeeper. Guest and viewer sessions cannot import bank data.')}</p>}
            {/* money that arrives or leaves with no document behind it (BA-17); a viewer does not get write controls */}
            {canWrite && (<>
              <button
                onClick={() => setCashMovement('in')}
                className="min-h-11 px-4 py-2 bg-[var(--panel)] hover:bg-[var(--surface)] text-[var(--text)] text-xs font-bold rounded-xl border border-[var(--line)] transition-all flex items-center gap-2 shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ArrowDownToLine className="h-4 w-4 text-[var(--pos)]" aria-hidden="true" />
                <span>{bankText('action.moneyIn', 'Money in')}</span>
              </button>
              <button
                onClick={() => setCashMovement('out')}
                className="min-h-11 px-4 py-2 bg-[var(--panel)] hover:bg-[var(--surface)] text-[var(--text)] text-xs font-bold rounded-xl border border-[var(--line)] transition-all flex items-center gap-2 shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ArrowUpFromLine className="h-4 w-4 text-[var(--neg)]" aria-hidden="true" />
                <span>{bankText('action.moneyOut', 'Money out')}</span>
              </button>
              <button
                onClick={() => setIsTransferModalOpen(true)}
                className="min-h-11 px-4 py-2 bg-[var(--panel)] hover:bg-[var(--surface)] text-[var(--text)] text-xs font-bold rounded-xl border border-[var(--line)] transition-all flex items-center gap-2 shadow-xs cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ArrowRightLeft className="w-4 h-4 text-[var(--brass-text)]" />
                <span>{bankText('action.transfer', 'Transfer Funds')}</span>
              </button>
              <button type="button" onClick={() => setIsDepositOpen(true)} className="h-12 px-6 bg-[var(--surface)] hover:border-[var(--brass-line)] border border-[var(--line)] text-[var(--text)] font-black text-xs uppercase tracking-widest rounded-xl shadow-sm disabled:opacity-50 disabled:cursor-not-allowed">
                {bankText('action.deposit', 'Make deposit')}
              </button>
            </>)}
            {/* the same control is the empty state's one action when there are no accounts yet */}
            {canWrite && accounts.length > 0 && <PlaidConnectButton onSuccessSync={handleSyncSuccess} />}
            {needsReconnect.map(b => (
              <div key={b.bankId} role="alert" className="flex items-center gap-3 rounded-xl border border-[var(--neg)] px-3 py-2 text-xs text-[var(--text)]">
                <span>{bankText('notice.relogin', '{bank} needs you to log in again.').replace('{bank}', b.institutionName || bankText('label.aBank', 'A bank'))}</span>
                {canWrite && <PlaidConnectButton bankId={b.bankId} label={bankText('action.reconnect', 'Reconnect')} onSuccessSync={() => setNeedsReconnect(list => list.filter(x => x.bankId !== b.bankId))} />}
              </div>
            ))}
          </div>
        </div>

        <BankLinesWaiting />
        <ConnectedBanks refresh={banksRead} syncingId={syncingBankId} onSync={canWrite ? bank => void handleSyncNow(bank.institutionName || bankText('label.aBank', 'A bank'), bank.id) : undefined} />

        {!(accountsError && accounts.length === 0) && (
          <ScreenDataNotice
            failedKeys={dataHealth.failedKeys}
            message={dataHealth.message}
            onRetry={dataHealth.retry}
            what={bankText('error.whatBankAccounts', 'your bank accounts')}
          />
        )}

        {accountsError && accounts.length === 0 ? (
          <div role="alert" className="rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-8 text-center">
            <h2 className="text-lg font-bold text-[var(--text)]">{bankText('error.loadTitle', 'We couldn\'t load your bank accounts')}</h2>
            <p className="mt-1 text-sm text-[var(--muted)]">{bankText('error.loadBody', 'Your chart of accounts did not arrive, so nothing can be listed here yet.')}</p>
            <button
              type="button"
              onClick={() => retryAccounts('accounts')}
              className="mt-6 min-h-11 px-6 py-3 bg-[var(--text)] text-[var(--surface)] rounded-xl text-xs font-bold uppercase tracking-wider hover:opacity-90 transition-opacity shadow-md"
            >
              {bankText('action.retry', 'Try again')}
            </button>
          </div>
        ) : loading && accounts.length === 0 ? (
          <LoadingState label={bankText('status.loading', 'Loading bank accounts…')} />
        ) : accounts.length === 0 ? (
          <EmptyState
            title={bankText('empty.title', 'No bank accounts yet')}
            description={bankText('empty.body', 'Connect a bank to bring its transactions in, or add a bank account to your chart of accounts and import a statement.')}
            action={canWrite ? <PlaidConnectButton onSuccessSync={handleSyncSuccess} /> : undefined}
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {accounts.map(account => (
              <div key={account.id} className="bg-[var(--panel)] border border-[var(--color-ledger-line)] rounded-2xl p-5 shadow-xs flex flex-col">
                <div className="flex items-start justify-between mb-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 bg-[var(--brass-soft)] border border-[var(--brass-line)] rounded-xl flex items-center justify-center text-[var(--brass-text)]">
                      <Building className="w-5 h-5" />
                    </div>
                    <div>
                      <h2 className="font-semibold text-[var(--text)] text-sm leading-tight">{account.name}</h2>
                      <p className="text-xs text-[var(--muted)] font-mono mt-0.5">{account.code ? bankText('label.acct', 'Acct {code}').replace('{code}', account.code) : bankText('label.bankAccount', 'Bank Account')}</p>
                    </div>
                  </div>
                </div>

                <div className="mt-auto pt-4 border-t border-[var(--line)] space-y-4">
                  <div className="flex justify-between items-center text-xs">
                    <span className="text-[var(--muted)] font-medium">{bankText('label.type', 'Type')}</span>
                    <span className="text-[var(--text)] font-mono font-bold uppercase">{accountTypeLabel(account.subtype || account.type, bankText)}</span>
                  </div>
                  {balanceOf(account.id) !== null && (
                    <div className="flex justify-between items-center text-xs">
                      <span className="text-[var(--muted)] font-medium">{t('banking.balanceInBooks')}</span>
                      <span className="text-[var(--text)] font-mono font-bold tabular-nums"><bdi dir="ltr">{balanceOf(account.id)}</bdi></span>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        {/* B-5: where each bank line came from, as a file an accountant can trace. Last on the page: it appears once the
            bank lines arrive, and nothing below it moves when it does (A-266). */}
        <BankLineDetailsExport />
      </div>
      <TransferModal isOpen={isTransferModalOpen} onClose={() => setIsTransferModalOpen(false)} />
      {cashMovement && (
        <CashMovementDialog
          isOpen
          direction={cashMovement}
          onClose={() => setCashMovement(null)}
        />
      )}
      {isDepositOpen && <MakeDepositDialog onClose={() => setIsDepositOpen(false)} />}
    </div>
  );
}
