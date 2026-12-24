import { useLedgerStore } from '../../stores/useLedgerStore';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { formatCurrency } from '../../lib/utils';
import type { RecordType } from '../../lib/recordLinks';
import type { LedgerKey } from '../../lib/ledgerCollections';
import { isPostable } from '../../lib/txFilters';
import { collaborationWords } from '../../locales/areas/collaboration';
import { useArea } from '../../locales/useArea';

/** The records of one kind to choose from, newest first, with what the list shows for each. */
export function useRecordChoices(type: RecordType | '', currency: string): Array<{ id: string; label: string }> {
  const words = useArea(collaborationWords);
  // only the chosen kind is loaded
  useLedgerCollections(...((type === 'invoice' ? ['invoices'] : type === 'bill' ? ['bills'] : type === 'transaction' ? ['transactions'] : type === 'account' ? ['accounts'] : type === 'item' ? ['inventory'] : []) as LedgerKey[]));
  const invoices = useLedgerStore(s => s.invoices), bills = useLedgerStore(s => s.bills), transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts), items = useLedgerStore(s => s.inventory);
  const money = (c?: number) => formatCurrency(Number(c) || 0, currency);
  const byDate = <T extends { date?: string }>(list: T[]) => [...list].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 300);
  if (type === 'invoice') return byDate(invoices || []).map(i => ({ id: i.id, label: words('recordChoices.invoice', { number: i.number || i.id, customerName: i.customerName || '', amount: money(i.amountCents) }) }));
  if (type === 'bill') return byDate(bills || []).map(b => ({ id: b.id, label: words('recordChoices.bill', { number: b.number || b.id, vendorName: b.vendorName || '', amount: money(b.amountCents) }) }));
  if (type === 'transaction') return byDate((transactions || []).filter(t => isPostable(t))).map(t => ({ id: t.id, label: words('recordChoices.entry', { date: t.date, description: t.description || '' }) }));
  if (type === 'account') return (accounts || []).map(a => ({ id: a.id, label: words('recordChoices.account', { value: a.code ? `${a.code} ` : '', name: a.name }) }));
  if (type === 'item') return (items || []).map(i => ({ id: i.id, label: words('recordChoices.item', { name: i.name }) }));
  return [];
}
