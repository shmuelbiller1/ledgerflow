import { useId, useState } from 'react';
import { commonWords } from '../../locales/areas/common';

import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { isCollectionCapped } from '../../lib/ledgerCollections';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { isOpeningBalanceEquity } from '../../lib/openingBalances';
import { isOpeningBalanceDocument, openingBalanceDocument } from '../../lib/partyOpeningBalance';
import { parseInlineValue } from '../../lib/inlineEdit';
import { formatCurrency, getLocalDateISO, formatDate } from '../../lib/utils';
import { formatDecimal } from '../../lib/moneyFormat';
import type { PartySide } from './PartyModal';
import { contactsWords } from '../../locales/areas/contacts';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';
import { openBooksCurrency } from '../../lib/currencyMinorUnits';
import { stateWord } from '../../lib/stateWord';

/**
 * A customer's or vendor's opening balance (BA-02), right on their page: type what they owed on
 * the day the books start and press Add. It becomes one open invoice (bill) against Opening
 * Balance Equity, so aging, statements and balances include it and it is paid like any other.
 */
export default function PartyOpeningBalance({ side, party }: { side: PartySide; party: { id: string; name: string } }) {
  const t = useArea(contactsWords);
  const id = useId();
  const docKey = side === 'customer' ? 'invoices' : 'bills';
  useLedgerCollections('invoices', 'bills', 'accounts');
  const health = useScreenDataHealth([docKey]);
  const accountsHealth = useScreenDataHealth(['accounts']);
  const docLoaded = useDataNeedsStore(s => s.loaded[docKey]);
  const accountsLoaded = useDataNeedsStore(s => s.loaded.accounts);
  const loadedWorkspace = useDataNeedsStore(s => s.loadedWorkspaceId);
  const isGuest = useAuthStore(s => s.isGuest && !s.user);
  const capped = useLedgerStore(s => isCollectionCapped(s.truncatedCollections, docKey));
  const accountsCapped = useLedgerStore(s => isCollectionCapped(s.truncatedCollections, 'accounts'));
  const docs = useLedgerStore(s => (side === 'customer' ? s.invoices : s.bills)) as Array<{ id: string; workspaceId?: string; customerId?: string; vendorId?: string; amountCents: number; date?: string; status?: string; metadata?: Record<string, unknown> }>;
  const accounts = useLedgerStore(s => s.accounts);
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const canEdit = useCurrentRole() !== 'viewer';
  const { addEntity } = useEntityOperations();
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => workspace?.openingBalanceDate || getLocalDateISO());
  const [busy, setBusy] = useState(false);
  const currency = workspace?.currency || openBooksCurrency();
  const existing = docs.find(d => d.workspaceId === workspace?.id && (side === 'customer' ? d.customerId : d.vendorId) === party.id && isOpeningBalanceDocument(d) && d.status !== 'void');

  if (existing) {
    return <span>{fillNodes(t('partyOpeningBalance.on'), { amount: formatCurrency(existing.amountCents, currency), date: formatDate(existing.date), part: <span className="text-[var(--muted)]">({stateWord(existing.status)})</span> })}</span>;
  }
  if (capped || !health.ready || loadedWorkspace !== workspace?.id || (isGuest && !docLoaded)) return <span className="text-[var(--muted)]">{t('partyOpeningBalance.cannotCheckOpeningBalanceWhile')}</span>;
  if (!canEdit) return <span className="text-[var(--muted)]">{t('partyOpeningBalance.none')}</span>;
  if (accountsCapped || !accountsHealth.ready || (isGuest && !accountsLoaded)) return <span className="text-[var(--muted)]">{t('partyOpeningBalance.cannotAddOpeningBalanceWhile')}</span>;

  const add = async () => {
    if (busy) return;
    const cents = parseInlineValue('money', amount, currency); // MU-01: the books' minor units
    if (typeof cents !== 'number' || cents <= 0) { toast.error(t('partyOpeningBalance.enterAmountAbove0')); return; }
    setBusy(true);
    try {
      let equity: { id: string; name: string } | null = accounts.find(a => a.workspaceId === workspace?.id && !a.isArchived && isOpeningBalanceEquity(a)) || null;
      if (!equity) {
        const used = new Set(accounts.map(a => a.code));
        const code = ['3900', '3910', '3990', '3999'].find(c => !used.has(c)) || '';
        const ref = await addEntity('chartAccounts', { name: 'Opening Balance Equity', type: 'equity', category: 'Equity', code, description: 'Balances brought in when the books started' });
        equity = ref ? { id: ref.id, name: 'Opening Balance Equity' } : null;
      }
      if (!equity) return;
      const message = t('partyOpeningBalance.openingBalanceAdded', { amount: formatCurrency(cents, currency), name: party.name });
      if (side === 'customer') await addEntity('invoices', openingBalanceDocument('customer', party, equity, cents, date, currency), message);
      else await addEntity('bills', openingBalanceDocument('vendor', party, equity, cents, date, currency), message);
      setAmount('');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const field = 'px-2 py-1 rounded-md border border-[var(--line)] bg-[var(--panel)] text-[var(--text)] text-xs';
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <label htmlFor={`${id}-amount`} className="sr-only">{t('partyOpeningBalance.openingBalance', { name: party.name })}</label>
      <input id={`${id}-amount`} inputMode="decimal" disabled={busy} placeholder={formatDecimal(0, currency)} value={amount} onChange={e => setAmount(e.target.value)}
        aria-describedby={`${id}-currency`} onKeyDown={e => { if (e.key === 'Enter') void add(); }} className={`input-field ${field} w-24 text-right`} />
      <span id={`${id}-currency`} className="text-xs text-[var(--muted)]">{currency}</span>
      <label htmlFor={`${id}-date`} className="sr-only">{t('partyOpeningBalance.openingBalanceDate')}</label>
      <input id={`${id}-date`} type="date" value={date} onChange={e => setDate(e.target.value)} className={['input-field', field].filter(Boolean).join(' ')} />
      <button type="button" disabled={busy || !amount.trim()} aria-busy={busy} onClick={add} className="px-2 py-1 rounded-md border border-[var(--line)] font-semibold text-[var(--brass-text)] dark:text-[var(--brass-text)] disabled:opacity-50">
        {busy ? t('openingDocumentsDialog.adding') : t('partyOpeningBalance.add')}
      {busy && <span className="sr-only">{commonWords.t('loading')}</span>}</button>
    </span>
  );
}
