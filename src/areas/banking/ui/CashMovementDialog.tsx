import { useDialog, useGuardedClose } from '../../../hooks/useDialog';
import { operationIdFor } from '../../../lib/serverAction';
import { useUIStore } from '../../../stores/useUIStore';
import { translateScreenString } from '../../../lib/i18n/screenTranslations';
import React, { useId, useMemo, useRef, useState } from 'react';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useTransactionActions } from '../../../hooks/useTransactionActions';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useTimeout } from '../../../hooks/useTimeout';
import { descriptionSuggestions } from '../../../lib/accountChoices';
import { formatCurrency, formatDecimal, getLocalDateISO } from '../../../lib/utils';
import { TruthEngine } from '../../../modules/integrity/TruthEngine';
import {
  CASH_MOVEMENT_LABELS, cashAccountOptions, cashMovementProblem, cashMovementSentence, counterAccountChoices, createCashMovement,
  type CashMovementDirection,
} from '../../../lib/cashMovement';
import { BudgetLeft } from '../../../components/common/BudgetLeft';
import { Labelled } from '../../../components/ui/Labelled';
import { ArrowDownToLine, ArrowUpFromLine, X } from 'lucide-react';
import { byCodeUnit } from '../../../lib/codeUnitOrder';
import { bankingWords } from '../../../locales/areas/banking';
import { useArea } from '../../../locales/useArea';
import { openBooksCurrency } from '../../../lib/currencyMinorUnits';

interface CashMovementDialogProps {
  isOpen: boolean;
  onClose: () => void;
  direction: CashMovementDirection;
}

/**
 * Money in / money out (BA-17): the amount, the account it lands in or leaves, what it is for, and a
 * name if somebody is involved. It posts one balanced entry through the ordinary path, so the server
 * checks it and it survives a reload; the sentences about what cannot be done here are in
 * `src/lib/cashMovement.ts`, where they are tested.
 */
const CashMovementDialog: React.FC<CashMovementDialogProps> = ({ isOpen, onClose, direction }) => {
  const t = useArea(bankingWords);
  const amountId = useId();
  const language = useUIStore(st => st.language);
  const bankText = (key: string, fallback: string) => translateScreenString('banking', key, language, fallback);
  const labels = CASH_MOVEMENT_LABELS[direction];
  // the names in the who-paid box are asked for, not assumed (AGENTS: a screen asks for what it reads)
  useLedgerCollections('customers', 'vendors');
  const accounts = useLedgerStore(s => s.accounts);
  const transactions = useLedgerStore(s => s.transactions);
  const customers = useLedgerStore(s => s.customers);
  const vendors = useLedgerStore(s => s.vendors);
  const txActions = useTransactionActions();
  const getCurrentWorkspace = useAuthStore(s => s.getCurrentWorkspace);
  const user = useAuthStore(s => s.user);
  const role = useCurrentRole();
  const { setSafeTimeout } = useTimeout();
  const currency = getCurrentWorkspace()?.currency || openBooksCurrency();
  const money = (cents: number) => formatCurrency(cents, currency);

  const [initialDate] = useState(getLocalDateISO);
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(initialDate);
  const [cashAccountId, setCashAccountId] = useState('');
  const [counterAccountId, setCounterAccountId] = useState('');
  const [contactName, setContactName] = useState('');
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  const [posted, setPosted] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const movementOps = useRef(new Map<string, string>());
  const isDirty = !posted && (
    amount.trim() !== ''
    || cashAccountId !== ''
    || counterAccountId !== ''
    || contactName.trim() !== ''
    || description.trim() !== ''
    || reference.trim() !== ''
    || date !== initialDate
  );
  const requestClose = useGuardedClose(isDirty || posting, t('cashMovementDialog.cashMovement'), onClose, isOpen);
  const { dialogProps, titleId } = useDialog(requestClose, isOpen);

  const cashAccounts = useMemo(() => cashAccountOptions(accounts), [accounts]);
  const counterAccounts = useMemo(() => counterAccountChoices(accounts, transactions), [accounts, transactions]);
  const suggestions = useMemo(() => descriptionSuggestions(transactions), [transactions]);
  // names the workspace already holds, for who paid / who was paid; the entry keeps the name in its
  // description rather than a link, so a renamed contact does not leave this entry pointing at nothing
  const names = useMemo(() => [...new Set([...customers, ...vendors].map(p => (p.name || '').trim()).filter(Boolean))].sort(byCodeUnit).slice(0, 200), [customers, vendors]);
  const amountCents = useMemo(() => (amount.trim() ? TruthEngine.parseAmountToCents(amount, currency) : 0), [amount, currency]);
  const cashAccount = accounts.find(a => a.id === cashAccountId);
  const counterAccount = accounts.find(a => a.id === counterAccountId);
  // only say it once there is something to say it about: an empty form is not an error
  const problem = amountCents > 0
    ? cashMovementProblem({ direction, amountCents, date, cashAccountId, counterAccountId }, accounts)
    : null;
  const canPost = role !== 'viewer';

  if (!isOpen) return null;

  const submit = async () => {
    if (posting) return;
    const cents = amount.trim() ? TruthEngine.parseAmountToCents(amount, currency) : 0;
    const why = cashMovementProblem({ direction, amountCents: cents, date, cashAccountId, counterAccountId }, accounts);
    if (why || !cashAccount || !counterAccount || !user) {
      setRefused(why || t('cashMovementDialog.needsYouBeSigned'));
      return;
    }
    const input = {
      workspaceId: getCurrentWorkspace()?.id || '', uid: user.uid, direction,
      amountCents: cents, date,
      cashAccount: { id: cashAccount.id, name: cashAccount.name },
      counterAccount: { id: counterAccount.id, name: counterAccount.name },
      currency,
      description: description.trim() || undefined,
      contactName: contactName.trim() || undefined,
      reference: reference.trim() || undefined,
    };
    const sentence = cashMovementSentence(input, money);
    setRefused(null);
    const operationId = operationIdFor(movementOps.current, JSON.stringify(input));
    setPosting(true);
    let saved: boolean;
    try {
      saved = (await txActions.handleQuickAdd(createCashMovement(input), operationId)) === true;
    } finally {
      setPosting(false);
    }
    if (!saved) return;
    movementOps.current.clear();
    setAmount('');
    setCashAccountId('');
    setCounterAccountId('');
    setContactName('');
    setDescription('');
    setReference('');
    setDate(initialDate);
    setPosted(sentence);
    setSafeTimeout(() => { setPosted(null); onClose(); }, 1800);
  };

  return (
    <div {...dialogProps} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-xs">
      <div className="w-full max-w-md overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] shadow-xl">
        <div className="flex items-center justify-between border-b border-[var(--line)] bg-[var(--surface)] p-4">
          <div className="flex items-center gap-2">
            {direction === 'in'
              ? <ArrowDownToLine aria-hidden="true" className="h-4 w-4 text-[var(--pos)]" />
              : <ArrowUpFromLine aria-hidden="true" className="h-4 w-4 text-[var(--neg)]" />}
            <h2 id={titleId} className="text-sm font-bold text-[var(--text)]">{direction === 'in' ? bankText('cash.titleIn', 'Money In') : bankText('cash.titleOut', 'Money Out')}</h2>
          </div>
          <button onClick={requestClose} aria-label={bankText('cash.close', 'Close dialog')} className="dialog-close rounded-md p-1.5 text-[var(--faint)] hover:text-[var(--text)]">
            <X aria-hidden="true" className="h-4 w-4" />
          </button>
        </div>

        <fieldset disabled={Boolean(posted) || posting} className="space-y-3 p-4 disabled:opacity-60">
          <div className="grid grid-cols-2 gap-3">
            <Labelled label={bankText('cash.amount', 'Amount')}>
              <input
                id={amountId}
                type="text"
                inputMode="decimal"
                disabled={Boolean(posted) || posting}
                value={amount}
                onChange={e => { setAmount(e.target.value); setRefused(null); }}
                placeholder={`${formatDecimal(0, currency)} ${currency}`}
                className="input-field h-9 w-full rounded-lg border border-[var(--line)] px-2 text-sm"
              />
            </Labelled>
            <Labelled label={bankText('cash.date', 'Date')}>
              <input type="date" disabled={Boolean(posted)} value={date} onChange={e => setDate(e.target.value)} className="input-field h-9 w-full rounded-lg border border-[var(--line)] px-2 text-sm" />
            </Labelled>
          </div>

          <Labelled label={direction === 'in' ? bankText('cash.into', 'Money goes into') : bankText('cash.outOf', 'Money comes out of')}>
            <select disabled={Boolean(posted)} value={cashAccountId} onChange={e => setCashAccountId(e.target.value)} className="input-field h-9 w-full rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2 text-sm">
              <option value="">{bankText('cash.chooseAccount', 'Choose an account…')}</option>
              {cashAccounts.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
            </select>
          </Labelled>

          <Labelled label={direction === 'in' ? bankText('cash.whatForIn', 'What is it for?') : bankText('cash.whatForOut', 'What was it for?')}>
            <select disabled={Boolean(posted)} value={counterAccountId} onChange={e => setCounterAccountId(e.target.value)} className="input-field h-9 w-full rounded-lg border border-[var(--line)] bg-[var(--panel)] px-2 text-sm">
              <option value="">{bankText('cash.chooseAccount', 'Choose an account…')}</option>
              {counterAccounts.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
            </select>
          </Labelled>
          {direction === 'out' && <BudgetLeft accountId={counterAccountId} date={date} addingCents={amountCents} />}

          <div className="grid grid-cols-2 gap-3">
            <Labelled label={direction === 'in' ? bankText('cash.whoPaid', 'Who paid it (optional)') : bankText('cash.youPaid', 'Who you paid (optional)')}>
              <input disabled={Boolean(posted)} value={contactName} onChange={e => setContactName(e.target.value)} placeholder={bankText('cash.namePlaceholder', 'Acme Ltd')} className="input-field h-9 w-full rounded-lg border border-[var(--line)] px-2 text-sm" list="lf-cash-movement-contacts" />
            </Labelled>
            <Labelled label={bankText('cash.reference', 'Cheque or bank reference (optional)')}>
              <input disabled={Boolean(posted)} value={reference} onChange={e => setReference(e.target.value)} placeholder="1042" className="input-field h-9 w-full rounded-lg border border-[var(--line)] px-2 text-sm" />
            </Labelled>
          </div>

          <Labelled label={bankText('cash.description', 'What to call it (optional)')}>
            <input disabled={Boolean(posted)} value={description} onChange={e => setDescription(e.target.value)} placeholder={counterAccount ? `${labels.verb}: ${counterAccount.name}` : labels.verb} className="input-field h-9 w-full rounded-lg border border-[var(--line)] px-2 text-sm" list="lf-cash-movement-descriptions" />
          </Labelled>
          <datalist id="lf-cash-movement-descriptions">
            {suggestions.map(s => <option key={s} value={s} />)}
          </datalist>
          <datalist id="lf-cash-movement-contacts">
            {names.map(n => <option key={n} value={n} />)}
          </datalist>

          {direction === 'in' && (
            <p className="text-xs leading-snug text-[var(--muted)]">
              {bankText('cash.depositNote', 'Money someone paid before their invoice exists goes to the customer deposits account — the invoice draws it back out, so it is counted once.')}
            </p>
          )}

          {problem && !posted && (
            <p role="status" className="rounded-lg border border-[var(--warn-line)] bg-[var(--warn-soft)] p-2 text-xs leading-snug text-[var(--warn)]">{problem}</p>
          )}
          {refused && !posted && (
            <p role="alert" className="rounded-lg border border-[var(--neg)]/30 bg-[var(--neg)]/10 p-2 text-xs leading-snug text-[var(--neg)]">{refused}</p>
          )}
          {posted && (
            <p role="status" className="rounded-lg border border-[var(--pos)]/30 bg-[var(--pos)]/10 p-2 text-xs leading-snug text-[var(--pos)]">{posted}</p>
          )}

          {!canPost ? (
            <p className="text-xs leading-snug text-[var(--muted)]">
              {bankText('cash.viewOnly', 'You can look, not post. Someone who keeps the books records money in and out.')}
            </p>
          ) : (
            <button
              type="button"
              onClick={() => { void submit(); }}
              disabled={!!problem || !amountCents || Boolean(posted) || posting}
              aria-busy={posting}
              className="h-9 w-full rounded-lg bg-[var(--contrast-bg)] text-xs font-bold text-[var(--contrast-fg)] disabled:cursor-not-allowed disabled:bg-[var(--muted)]"
            >
              {posting ? bankText('transfer.recording', 'Recording…') : direction === 'in' ? bankText('cash.buttonIn', 'Record money in') : bankText('cash.buttonOut', 'Record money out')}
            </button>
          )}
        </fieldset>
      </div>
    </div>
  );
};

export default CashMovementDialog;
