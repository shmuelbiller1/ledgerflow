import { useCallback, useMemo, useState } from 'react';
import { buildCustomerColumns } from '../../../components/sales/salesColumns';
import { useBookCurrency } from '../../../hooks/useBookCurrency';
import { useCurrentRole } from '../../../hooks/useCurrentRole';
import { useEntityOperations } from '../../../hooks/useEntityOperations';
import { useKeptState } from '../../../hooks/useKeptState';
import { useLedgerCollections } from '../../../hooks/useLedgerCollections';
import { useOwnFieldColumns } from '../../../hooks/useOwnFieldColumns';
import { useCustomerBalances } from '../../../hooks/usePartyBalances';
import { allTags, hasTag, isArchivedParty } from '../../../lib/contacts';
import { ownFieldText } from '../../../lib/customFields';
import { translateScreenString } from '../../../lib/i18n/screenTranslations';
import { customerListExport } from '../../../lib/listCsvExports';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { useUIStore } from '../../../stores/useUIStore';
import type { Customer } from '../../../types';

/** What the customers list of the Sales screen shows. It is kept by the screen, so its filters stay when another tab is opened. */
export function useCustomersTab({ detailOpenerId, onOpenCustomer, onEnterInvoice }: {
  detailOpenerId: (id: string) => string; onOpenCustomer: (id: string) => void; onEnterInvoice: (customer: Customer) => void;
}) {
  const language = useUIStore(s => s.language);
  const salesText = useCallback((key: string, fallback: string) => translateScreenString('sales', key, language, fallback), [language]);
  useLedgerCollections('customers');
  const customers = useLedgerStore(s => s.customers);
  const homeCurrency = useBookCurrency();
  const { addEntity, updateEntity } = useEntityOperations();
  const canEditContacts = useCurrentRole() !== 'viewer';
  const [customerTag, setCustomerTag] = useState<string | null>(null);
  const [showArchivedCustomers, setShowArchivedCustomers] = useState(false);
  const [customerSearchTerm, setCustomerSearchTerm] = useKeptState('customers.search', '');
  const customerBalances = useCustomerBalances(homeCurrency);
  const customerExport = useMemo(() => customerListExport(customerBalances, homeCurrency, salesText('action.exportCsv', 'Export CSV')), [customerBalances, homeCurrency, salesText]);
  const customerTags = useMemo(() => allTags(customers), [customers]);
  const archivedCustomers = useMemo(() => customers.filter(isArchivedParty).length, [customers]);
  const shownCustomers = useMemo(() => customers.filter(c => hasTag(c, customerTag) && (showArchivedCustomers || !isArchivedParty(c))), [customers, customerTag, showArchivedCustomers]);
  const filteredCustomers = useMemo(() => {
    const term = customerSearchTerm.trim().toLowerCase();
    if (!term) return shownCustomers;
    return shownCustomers.filter(c => `${c.name || ''} ${c.email || ''} ${c.phone || ''} ${ownFieldText(c)}`.toLowerCase().includes(term));
  }, [shownCustomers, customerSearchTerm]);
  const customerColumns = useMemo(() => buildCustomerColumns({
    salesText,
    canEditContacts,
    customerBalances, homeCurrency,
    detailOpenerId,
    updateEntity,
    onSelectCustomer: onOpenCustomer,
    onEnterInvoice,
  }), [salesText, canEditContacts, customerBalances, detailOpenerId, updateEntity, homeCurrency, onOpenCustomer, onEnterInvoice]);
  const customerList = useOwnFieldColumns('customer', {
    columns: customerColumns, exportConfig: customerExport,
    columnNames: [salesText('customer.table.profile', 'Customer Profile'), salesText('customer.table.contact', 'Contact'), salesText('customer.table.receivable', 'Net Receivable'), salesText('table.actions', 'Actions')],
  });
  return { language, salesText, customers, homeCurrency, addEntity, updateEntity, canEditContacts, customerTag, setCustomerTag, showArchivedCustomers, setShowArchivedCustomers,
    customerSearchTerm, setCustomerSearchTerm, customerBalances, customerTags, archivedCustomers, filteredCustomers, customerList };
}
