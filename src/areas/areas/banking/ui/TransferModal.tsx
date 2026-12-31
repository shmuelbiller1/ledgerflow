import { runCommand } from '../../../lib/runCommand';
import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import { toast } from 'sonner';
import { runOnce } from '../../../lib/serverAction';
import { useUIStore } from '../../../stores/useUIStore';
import { translateScreenString } from '../../../lib/i18n/screenTranslations';
import React, { useState, useMemo, useId, useRef } from 'react';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useAuthStore } from '../../../stores/useAuthStore';
import { createAccountTransfer, detectPotentialTransfers, TransferMatchCandidate } from '../../../lib/transferEngine';
import { amountStep, getLocalDateISO, formatCurrency, formatDecimal, formatDate } from '../../../lib/utils';
import { isCashAccount } from '../../../lib/txFilters';
import { useTimeout } from '../../../hooks/useTimeout';
import { ArrowRightLeft, Check, X, Sparkles, HelpCircle } from 'lucide-react';
import { useTransactionActions } from '../../../hooks/useTransactionActions';
import { useEntityOperations } from '../../../hooks/useEntityOperations';
import { TruthEngine } from '../../../modules/integrity/TruthEngine';
import { Labelled } from '../../../components/ui/Labelled';
import { bankingWords } from '../../../locales/areas/banking';
import { useArea } from '../../../locales/useArea';

interface TransferModalProps {
  isOpen: boolean;
  onClose: () => void;
  defaultFromAccountId?: string;
}

export const TransferModal: React.FC<TransferModalProps> = ({
  isOpen,
  onClose,
  defaultFromAccountId
}) => {
  const t = useArea(bankingWords);
  const amountId = useId();
  const language = useUIStore(st => st.language);
  const bankText = (key: string, fallback: string) => translateScreenString('banking', key, language, fallback);
  const accounts = useLedgerStore(s => s.accounts);
  const transactions = useLedgerStore(s => s.transactions);
  const txActions = useTransactionActions();
  const { addEntity } = useEntityOperations();
  const getCurrentWorkspace = useAuthStore(s => s.getCurrentWorkspace);
  const user = useAuthStore(s => s.user);
  const currentWorkspace = getCurrentWorkspace();

  const [activeTab, setActiveTab] = useState<'create' | 'detect'>('create');

  // Form state
  const [initialDate] = useState(getLocalDateISO);
  const [fromAccountId, setFromAccountId] = useState<string>(defaultFromAccountId || '');
  const [toAccountId, setToAccountId] = useState<string>('');
  const [amount, setAmount] = useState<string>('');
  const [date, setDate] = useState<string>(initialDate);
  const [description, setDescription] = useState<string>('');
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [linking, setLinking] = useState<string | null>(null);
  const retryRef = useRef<{ fingerprint: string; operationId: string } | null>(null);
  const { setSafeTimeout } = useTimeout();
  const isDirty = !successMessage && (
    fromAccountId !== (defaultFromAccountId || '')
    || toAccountId !== ''
    || amount.trim() !== ''
    || description.trim() !== ''
    || date !== initialDate
  );
  const requestClose = useGuardedClose(isDirty, t('transferModal.transfer'), onClose, isOpen);
  const { dialogProps: overlayDialogProps, titleId: overlayTitleId } = useDialog(requestClose, isOpen);

  // Cash / Bank accounts filter
  const cashAccounts = useMemo(() => {
    return accounts.filter(isCashAccount);
  }, [accounts]);

  // Detected candidates
  const candidates = useMemo(() => {
    if (!isOpen) return [];
    return detectPotentialTransfers(transactions, accounts, currentWorkspace?.currency, 4);
  }, [isOpen, transactions, accounts, currentWorkspace?.currency]);

  if (!isOpen) return null;

  const sameAccount = Boolean(fromAccountId) && fromAccountId === toAccountId;
  const handleCreateTransfer = async () => {
    if (saving) return;
    if (!fromAccountId || !toAccountId || !amount || Number.parseFloat(amount) <= 0) {
      return;
    }

    if (sameAccount) return; // said under the field

    const fromAcc = accounts.find(a => a.id === fromAccountId);
    const toAcc = accounts.find(a => a.id === toAccountId);

    if (!fromAcc || !toAcc) return;

    const amountCents = TruthEngine.parseAmountToCents(amount, currentWorkspace?.currency); // MU-01: the workspace currency's minor units

    const transferTx = createAccountTransfer({
      workspaceId: currentWorkspace?.id || 'default',
      uid: user?.uid || 'system',
      fromAccountId,
      fromAccountName: fromAcc.name,
      toAccountId,
      toAccountName: toAcc.name,
      amountCents,
      date,
      description: description || undefined
    });

    // saved through the normal posting path (server-checked, survives a reload); it only changed
    // the list on screen before, so the transfer was gone after a reload (L-181)
    // #105: success only when the server saved it; a second click while saving is ignored
    const fingerprint = JSON.stringify([user?.uid, currentWorkspace?.id, fromAccountId, toAccountId, amountCents, date, description, currentWorkspace?.currency]);
    if (retryRef.current?.fingerprint !== fingerprint) {
      retryRef.current = { fingerprint, operationId: crypto.randomUUID() };
    }
    const operationId = retryRef.current.operationId;
    setSaving(true);
    try {
      // The same payload retains its operation ID after an uncertain response. The server
      // uses this ID for the transaction and its atomic idempotency record.
      const saved = await runOnce(`transfer:${fingerprint}`, () => txActions.handleQuickAdd({ ...transferTx, currency: currentWorkspace?.currency || transferTx.currency }, operationId));
      if (saved !== true) return;
      retryRef.current = null;
      setFromAccountId(defaultFromAccountId || '');
      setToAccountId('');
      setAmount('');
      setDescription('');
      setDate(initialDate);
      setSuccessMessage(t('transferModal.transferredFrom', { amount: formatCurrency(amountCents, currentWorkspace?.currency), name: fromAcc.name, name2: toAcc.name }));
      setSafeTimeout(() => {
        setSuccessMessage(null);
        onClose();
      }, 1500);
    } finally {
      setSaving(false);
    }
  };

  /**
   * Two entries that are one transfer (money out of one bank account, the same amount into
   * another): both keep their bank line, and their other side moves to Transfer Clearing, which
   * nets to zero, so the expense and the income they were booked to disappear. Saved through the
   * server (it only changed the screen before, and left the expense and income in place; L-181).
   */
  const candidateKey = (candidate: TransferMatchCandidate) => JSON.stringify([candidate.outflowTx.id, candidate.inflowTx.id]);
  const handleMergeCandidate = async (candidate: TransferMatchCandidate) => {
    const key = candidateKey(candidate);
    if (linking) return false;
    setLinking(key);
    try {
      const clearing = await transferClearingAccount();
      if (!clearing) return false;
    const transferDetails = { fromAccountId: candidate.fromAccount.id, toAccountId: candidate.toAccount.id };
    // #106: both halves in ONE server request, saved together or not at all (the batch route checks
    // every line, keeps totals and writes in a single transaction)
    const updates = [candidate.outflowTx, candidate.inflowTx].map(tx => ({
      id: tx.id,
      expectedUpdatedAt: tx.updatedAt,
      data: { lines: (tx.lines || []).map(l => (isCashAccount(accounts.find(a => a.id === l.accountId)) ? l : { ...l, accountId: clearing.id, accountName: clearing.name })), isTransfer: true, transferDetails },
    }));
      await runCommand({
        path: '/api/v1/transactions/batch',
        method: 'POST',
        body: { workspaceId: currentWorkspace?.id, updates },
      });
      toast.success(t('transferModal.pairedAsOneTransferBetween'));
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setLinking(null);
    }
  };

  const transferClearingAccount = async (): Promise<{ id: string; name: string } | null> => {
    const existing = accounts.find(a => !a.isArchived && /transfer clearing|transfers in transit|inter-?account transfer/i.test(a.name));
    if (existing) return existing;
    const codes = new Set(accounts.map(a => a.code));
    const code = ['1095', '1096', '1097', '1098', '1099'].find(c => !codes.has(c)) || '';
    const ref = await addEntity('chartAccounts', { name: 'Transfer Clearing', type: 'asset', category: 'Current Assets', code, description: 'Money moving between your own bank accounts; nets to zero' }, t('transferModal.accountTransferClearingAdded'));
    return ref ? { id: ref.id, name: 'Transfer Clearing' } : null;
  };

  return (
    <div {...overlayDialogProps} className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4 z-50">
      <div className="bg-[var(--panel)] text-[var(--text)] rounded-xl shadow-xl max-w-lg w-full overflow-hidden border border-[var(--line)]">
        <div className="p-4 border-b border-[var(--line)] flex items-center justify-between bg-[var(--surface)]">
          <div className="flex items-center gap-2">
            <ArrowRightLeft aria-hidden="true" className="w-4 h-4 text-[var(--text)]" />
            <h2 id={overlayTitleId} className="text-sm font-bold text-[var(--text)]">{bankText('transfer.title', 'Inter-Account Transfer')}</h2>
          </div>
          <button onClick={requestClose} aria-label={bankText('transfer.close', 'Close transfer dialog')} className="dialog-close p-1.5 text-[var(--faint)] hover:text-[var(--text)] rounded-md">
            <X aria-hidden="true" className="w-4 h-4" />
          </button>
        </div>

        {/* Tab switch */}
        <div className="flex border-b border-[var(--line)] bg-[var(--surface)]/60 p-1">
          <button
            onClick={() => setActiveTab('create')}
            className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-colors ${
              activeTab === 'create' ? 'bg-[var(--panel)] text-[var(--text)] shadow-xs' : 'text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >
            {bankText('transfer.tabRecord', 'Record Transfer')}
          </button>
          <button
            onClick={() => setActiveTab('detect')}
            className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-colors flex items-center justify-center gap-1.5 ${
              activeTab === 'detect' ? 'bg-[var(--panel)] text-[var(--text)] shadow-xs' : 'text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >
            <Sparkles aria-hidden="true" className="w-3 h-3 text-[var(--warn)]" />
            {bankText('transfer.tabSuggestions', 'Transfer Suggestions')} ({candidates.length})
          </button>
        </div>

        <div className="p-5">
          {successMessage ? (
            <div className="py-8 text-center space-y-2">
              <div className="w-10 h-10 bg-[var(--pos)]/10 text-[var(--pos)] rounded-full flex items-center justify-center mx-auto">
                <Check aria-hidden="true" className="w-6 h-6" />
              </div>
              <p className="text-sm font-semibold text-[var(--text)]">{successMessage}</p>
            </div>
          ) : activeTab === 'create' ? (
            <div className="space-y-4 text-xs">
              <div>
                <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={bankText('transfer.from', 'From Account (Source)')}>
                  <select
                    value={fromAccountId}
                    onChange={e => setFromAccountId(e.target.value)}
                    className="input-field w-full p-2.5 bg-[var(--panel)] border border-[var(--line)] rounded-lg text-xs focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                  >
                    <option value="">{bankText('transfer.chooseFrom', 'Select source bank/cash account...')}</option>
                    {cashAccounts.map(a => (
                      <option key={a.id} value={a.id} disabled={a.id === toAccountId}>
                        {a.name} ({a.code || a.category})
                      </option>
                    ))}
                  </select>
                </Labelled>
              </div>

              <div>
                <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={bankText('transfer.to', 'To Account (Destination)')}>
                  <select
                    value={toAccountId}
                    aria-invalid={sameAccount || undefined}
                    aria-describedby={sameAccount ? 'transfer-same-account' : undefined}
                    onChange={e => setToAccountId(e.target.value)}
                    className="input-field w-full p-2.5 bg-[var(--panel)] border border-[var(--line)] rounded-lg text-xs focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                  >
                    <option value="">{bankText('transfer.chooseTo', 'Select destination bank/cash account...')}</option>
                    {cashAccounts.map(a => (
                      <option key={a.id} value={a.id} disabled={a.id === fromAccountId}>
                        {a.name} ({a.code || a.category})
                      </option>
                    ))}
                  </select>
                </Labelled>
                {sameAccount && <p id="transfer-same-account" role="alert" className="text-xs text-[var(--neg)] mt-1">{t('transferModal.sourceDestinationAccountsMustBe')}</p>}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor={amountId} className="block font-semibold text-[var(--text)] mb-1">{bankText('transfer.amount', 'Amount')}</label>
                  <div className="relative">
                    <input
                      id={amountId}
                      type="number"
                      step={amountStep(currentWorkspace?.currency)}
                      min={amountStep(currentWorkspace?.currency)}
                      placeholder={formatDecimal(0, currentWorkspace?.currency)}
                      value={amount}
                      onChange={e => setAmount(e.target.value)}
                      className="input-field w-full px-3 py-2 bg-[var(--panel)] border border-[var(--line)] rounded-lg text-xs focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden font-mono"
                    />
                  </div>
                </div>
                <div>
                  <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={bankText('transfer.date', 'Transfer Date')}>
                    <input
                      type="date"
                      value={date}
                      onChange={e => setDate(e.target.value)}
                      className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-lg text-xs focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                    />
                  </Labelled>
                </div>
              </div>

              <div>
                <Labelled labelClassName="block font-semibold text-[var(--text)] mb-1" label={bankText('transfer.note', 'Reference / Note (Optional)')}>
                  <input
                    type="text"
                    placeholder={bankText('transfer.notePlaceholder', 'e.g. Sweep to high-yield savings')}
                    value={description}
                    onChange={e => setDescription(e.target.value)}
                    className="input-field w-full p-2 bg-[var(--panel)] border border-[var(--line)] rounded-lg text-xs focus:ring-1 focus:ring-[var(--line)] focus:outline-hidden"
                  />
                </Labelled>
              </div>

              <div className="p-3 bg-[var(--surface)] rounded-lg border border-[var(--line)] text-xs text-[var(--muted)] flex items-start gap-2">
                <HelpCircle aria-hidden="true" className="w-4 h-4 text-[var(--faint)] shrink-0 mt-0.5" />
                <span>
                  {bankText('transfer.explain', 'Inter-account transfers are recorded as balanced double-entry journals without affecting your Profit & Loss income or operational expenses.')}
                </span>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={requestClose}
                  className="px-4 py-2 text-xs font-semibold text-[var(--text)] hover:bg-[var(--surface)] rounded-lg transition-colors"
                >
                  {bankText('action.cancel', 'Cancel')}
                </button>
                <button
                  type="button"
                  onClick={handleCreateTransfer}
                  disabled={saving || !fromAccountId || !toAccountId || !amount || Number.parseFloat(amount) <= 0}
                  aria-busy={saving}
                  className="px-4 py-2 text-xs font-semibold bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)] rounded-lg flex items-center gap-1.5 shadow-sm transition-colors disabled:opacity-50"
                >
                  <Check aria-hidden="true" className="w-3.5 h-3.5" />
                  {saving ? bankText('transfer.recording', 'Recording…') : bankText('transfer.post', 'Post Transfer')}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-[var(--muted)]">
                {bankText('transfer.detectIntro', 'The smart transfer detector found these matched transactions between cash accounts that look like internal money movements:')}
              </p>

              {candidates.length === 0 ? (
                <div className="text-center py-8 text-[var(--faint)] text-xs">
                  {bankText('transfer.none', 'No unmatched inter-account transfer pairs detected in the current ledger.')}
                </div>
              ) : (
                <div role="region" aria-label={bankText('transfer.tabSuggestions', 'Transfer Suggestions')} tabIndex={0} className="space-y-2 max-h-72 overflow-y-auto pe-1">{/* NOSONAR: S6845 — focusable scrollable candidate list */}
                  {candidates.map(cand => (
                    <div key={candidateKey(cand)} className="p-3 bg-[var(--surface)] border border-[var(--line)] rounded-lg flex items-center justify-between gap-3 text-xs">
                      <div>
                        <div className="font-semibold text-[var(--text)] flex items-center gap-1.5">
                          <span>{cand.fromAccount.name}</span>
                          <span aria-hidden="true" className="text-[var(--faint)]">→</span>
                          <span>{cand.toAccount.name}</span>
                        </div>
                        <div className="text-xs text-[var(--muted)] mt-0.5">
                          {formatCurrency(cand.amountCents, currentWorkspace?.currency)} • {formatDate(cand.outflowTx.date)}
                          {cand.dateDiffDays > 0 ? ` (+${cand.dateDiffDays} ${bankText('transfer.days', 'days')})` : ''}
                        </div>
                      </div>
                      <button
                        onClick={() => handleMergeCandidate(cand)}
                        disabled={linking === candidateKey(cand)}
                        aria-busy={linking === candidateKey(cand)}
                        className="px-3 py-1.5 text-xs font-semibold bg-[var(--panel)] border border-[var(--line)] hover:bg-[var(--surface)] text-[var(--text)] rounded-md transition-colors whitespace-nowrap disabled:opacity-50"
                      >
                        {linking === candidateKey(cand) ? bankText('transfer.recording', 'Recording…') : bankText('transfer.link', 'Link as Transfer')}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default TransferModal;
