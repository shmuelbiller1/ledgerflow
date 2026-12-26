import type { ColumnDef } from '@tanstack/react-table';
import { PartyDetailButton } from '../../../components/common/PartyDetailButton';
import PartyRowActions, { ArchivedBadge } from '../../../components/common/PartyRowActions';
import InlineEdit from '../../../components/ui/InlineEdit';
import type { useEntityOperations } from '../../../hooks/useEntityOperations';
import { formatCurrency } from '../../../lib/utils';
import type { purchases } from '../../../locales/areas/purchases';
import type { Vendor } from '../../../types';

interface VendorColumnsInput {
  purchasesText: (key: string, fallback: string) => string;
  t: typeof purchases.t;
  canEditContacts: boolean;
  detailOpenerId: (id: string) => string;
  vendorCategories: string[];
  updateEntity: ReturnType<typeof useEntityOperations>['updateEntity'];
  vendorBalances: Record<string, number>;
  homeCurrency: string;
  onOpenVendor: (id: string) => void;
}

/** The columns of the vendors list on the Purchases screen. */
export function buildVendorColumns({ purchasesText, t, canEditContacts, detailOpenerId, vendorCategories, updateEntity, vendorBalances, homeCurrency, onOpenVendor }: VendorColumnsInput): ColumnDef<Vendor, unknown>[] {
  const base: ColumnDef<Vendor, unknown>[] = [
    {
      accessorKey: 'name',
      header: purchasesText('col.vendorName', 'Vendor Name'),
      cell: ({ row }) => {
        const v = row.original;
        return (
          <div>
            <InlineEdit
              value={v.name}
              label={`${purchasesText('label.nameOf', 'Name of')} ${v.name}`}
              canEdit={canEditContacts}
              validate={x => (String(x) ? null : t('purchases.vendorNeedsName'))}
              onSave={x => updateEntity('vendors', v.id, { name: x }, t('purchases.nameSaved'))}
              className="font-semibold text-[var(--text)]"
            />
            <ArchivedBadge party={v} />
            <PartyDetailButton id={detailOpenerId(v.id)} side="vendor" name={v.name} onOpen={() => onOpenVendor(v.id)} />
          </div>
        );
      },
    },
    {
      accessorKey: 'category',
      header: purchasesText('col.category', 'Category'),
      cell: ({ row }) => {
        const v = row.original;
        return (
          <InlineEdit
            value={v.category}
            label={`${purchasesText('label.categoryOf', 'Category of')} ${v.name}`}
            placeholder={purchasesText('fallback.standard', 'Standard')}
            canEdit={canEditContacts}
            suggestions={vendorCategories}
            onSave={x => updateEntity('vendors', v.id, { category: x }, t('purchases.categorySaved'))}
          />
        );
      },
    },
    {
      accessorKey: 'email',
      header: purchasesText('col.email', 'Email'),
      cell: ({ row }) => {
        const v = row.original;
        return (
          <InlineEdit
            kind="email"
            value={v.email}
            label={`${purchasesText('label.emailOf', 'Email of')} ${v.name}`}
            placeholder={purchasesText('placeholder.email', 'Add email')}
            canEdit={canEditContacts}
            onSave={x => updateEntity('vendors', v.id, { email: x }, t('purchases.emailSaved'))}
          />
        );
      },
    },
    {
      accessorKey: 'phone',
      header: purchasesText('col.phone', 'Phone'),
      cell: ({ row }) => {
        const v = row.original;
        return (
          <InlineEdit
            kind="tel"
            value={v.phone}
            label={`${purchasesText('label.phoneOf', 'Phone of')} ${v.name}`}
            placeholder={purchasesText('placeholder.phone', 'Add phone')}
            canEdit={canEditContacts}
            onSave={x => updateEntity('vendors', v.id, { phone: x }, t('purchases.phoneSaved'))}
          />
        );
      },
    },
    {
      id: 'balanceCents', accessorFn: v => vendorBalances[v.id] ?? 0,
      header: purchasesText('col.outstanding', 'Outstanding balance'),
      cell: ({ row }) => (
        <span className="block text-right font-mono font-bold text-[var(--text)] tabular-nums">
          {formatCurrency(vendorBalances[row.original.id] ?? 0, homeCurrency)}
        </span>
      ),
    },
  ];
  const actionsCol: ColumnDef<Vendor, unknown> = {
    id: 'actions',
    enableSorting: false,
    header: () => <span className="sr-only">{purchasesText('col.actions', 'Actions')}</span>,
    cell: ({ row }) => (
      <div className="flex justify-end">
        <PartyRowActions side="vendor" party={row.original} />
      </div>
    ),
  };
  return canEditContacts ? [...base, actionsCol] : base;
}
