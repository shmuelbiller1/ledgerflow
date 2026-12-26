import { Plus } from 'lucide-react';
import { PartyDetailButton } from '../../../components/common/PartyDetailButton';
import PartyRowActions, { ArchivedBadge, ShowArchivedToggle } from '../../../components/common/PartyRowActions';
import TagFilter from '../../../components/common/TagFilter';
import EmailStatementsButton from '../../../components/sales/EmailStatementsButton';
import { EmptyState } from '../../../components/ui/EmptyState';
import InlineAdd from '../../../components/ui/InlineAdd';
import InlineEdit from '../../../components/ui/InlineEdit';
import { LoadingState } from '../../../components/ui/LoadingState';
import { TanStackDataGrid } from '../../../components/ui/TanStackDataGrid';
import { directionOf } from '../../../lib/i18n/uiLanguage';
import { formatCurrency } from '../../../lib/utils';
import { salesWords } from '../../../locales/areas/sales';
import { useArea } from '../../../locales/useArea';
import type { Customer } from '../../../types';
import type { useCustomersTab } from './useCustomersTab';

interface CustomersTabProps {
  list: ReturnType<typeof useCustomersTab>;
  loading: boolean;
  detailOpenerId: (id: string) => string;
  onOpenCustomer: (id: string) => void;
  onEnterInvoice: (customer: Customer) => void;
  onAddCustomer: () => void;
}

/** The customers list of the Sales screen. */
export function CustomersTab({ list, loading, detailOpenerId, onOpenCustomer, onEnterInvoice, onAddCustomer }: CustomersTabProps) {
  const t = useArea(salesWords);
  const { language, salesText, customers, homeCurrency, addEntity, updateEntity, canEditContacts, customerTag, setCustomerTag, showArchivedCustomers, setShowArchivedCustomers,
    customerSearchTerm, setCustomerSearchTerm, customerBalances, customerTags, archivedCustomers, filteredCustomers, customerList } = list;
  return (
    <div className="ledger-card p-3 sm:p-4 rounded-xl overflow-hidden space-y-4">
      {customers.length > 0 && (
        <div className="space-y-2">
          <TagFilter tags={customerTags} value={customerTag} onChange={setCustomerTag} label={t('sales.showCustomersTag')} />
          <div className="flex flex-wrap items-center gap-2">
            <EmailStatementsButton className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full border border-[var(--line)] text-xs font-semibold text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-50" />
            <ShowArchivedToggle count={archivedCustomers} on={showArchivedCustomers} onChange={setShowArchivedCustomers} noun="customer" />
          </div>
        </div>
      )}
      {canEditContacts && (
        <InlineAdd
          label={t('sales.newCustomerName')}
          placeholder={t('sales.addCustomerTypeNamePress')}
          existing={customers.map(c => c.name)}
          onAdd={name => addEntity('customers', { name, status: 'active' }, t('sales.customerAdded', { name }))}
        />
      )}
      <TanStackDataGrid
        dir={directionOf(language)}
        caption={salesText('tab.customers', 'Customers')}
        data={filteredCustomers}
        columns={customerList.columns} columnNames={customerList.columnNames} exportConfig={customerList.exportConfig}
        totalCount={customers.length}
        loading={loading}
        loadingWhat={t('sales.customers')}
        loadingState={<LoadingState what={t('sales.customers')} />}
        searchValue={customerSearchTerm}
        onSearchChange={setCustomerSearchTerm}
        manualFilter
        searchPlaceholder={salesText('search.customers', 'Search customers by name or email...')}
        pageSize={50}
        hidePaginationOnSinglePage
        columnScope="sales-customers"
        columnLabel={t('sales.customers2')}
        mobileLayout="cards"
        renderCard={cust => (
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <InlineEdit
                  value={cust.name}
                  label={t('sales.name', { name: cust.name })}
                  canEdit={canEditContacts}
                  validate={v => (String(v) ? null : t('sales.customerNeedsName'))}
                  onSave={v => updateEntity('customers', cust.id, { name: v }, t('sales.nameSaved'))}
                  className="font-bold text-[var(--text)] text-base"
                />
                <ArchivedBadge party={cust} />
                <p className="text-xs text-[var(--muted)] truncate">{cust.email || cust.phone || '—'}</p>
              </div>
              <span className="font-mono font-bold text-sm tabular-nums text-[var(--text)] shrink-0">
                {formatCurrency(customerBalances[cust.id] ?? 0, homeCurrency)}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--line)]">
              <PartyDetailButton id={detailOpenerId(cust.id)} side="customer" name={cust.name} onOpen={() => onOpenCustomer(cust.id)} />
              <div className="flex items-center gap-1">
                {canEditContacts && (
                  <button
                    type="button"
                    onClick={() => onEnterInvoice(cust)}
                    className="inline-flex items-center justify-center min-h-11 min-w-11 p-2 text-[var(--pos)] hover:bg-[var(--pos)]/10 rounded"
                    title={t('sales.enterInvoice')}
                    aria-label={t('sales.enterInvoice2', { name: cust.name })}
                  >
                    <Plus aria-hidden="true" size={16} />
                  </button>
                )}
                {canEditContacts && <PartyRowActions side="customer" party={cust} />}
              </div>
            </div>
          </div>
        )}
        getRowProps={() => ({ className: 'group' })}
        emptyState={(
          <EmptyState
            title={salesText('empty.noCustomers', 'No customers yet')}
            description={salesText('empty.addCustomerFirst', 'Add a customer before creating their first invoice.')}
            actionLabel={canEditContacts ? salesText('empty.addFirstCustomer', 'Add first customer') : undefined}
            onAction={canEditContacts ? onAddCustomer : undefined}
          />
        )}
        filteredEmptyState={(
          <EmptyState
            title={salesText('empty.noCustomerMatches', 'No customers match these filters')}
            description={salesText('empty.changeCustomerFilters', 'Choose another tag or show archived customers.')}
          />
        )}
      />
    </div>
  );
}
