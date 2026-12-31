import React, { useId, useMemo, useState } from 'react';
import { Link2 } from 'lucide-react';
import { toast } from 'sonner';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useCommand } from '../../hooks/useCommand';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { anyCollectionCapped } from '../../lib/ledgerCollections';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { linkableVendorIds, linkedPair, partyNetPosition } from '../../lib/partyLink';
import { formatCurrency } from '../../lib/utils';
import type { PartySide } from './PartyModal';
import type { Customer, Vendor } from '../../types';
import { RelatedRecordEditButton } from './RelatedRecordEditButton';
import { contactsWords } from '../../locales/areas/contacts';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';

/**
 * CA-29: on a customer's or vendor's page, the other side of the same business. The customer's page
 * links (or unlinks) a vendor; both pages show what they owe us, what we owe them and the net.
 * Viewers read; other roles change the link. Display only: nothing is offset or posted.
 */
export default function PartyLinkPanel({ side, partyId, directParty, scopedWorkspaceId }: { side: PartySide; partyId: string; directParty?: Customer | Vendor; scopedWorkspaceId?: string | null }) {
  const t = useArea(contactsWords);
  const id = useId();
  const allCustomers = useLedgerStore(s => s.customers);
  const allVendors = useLedgerStore(s => s.vendors);
  const listedCustomers = useMemo(() => scopedWorkspaceId === undefined ? allCustomers : allCustomers.filter(c => c.workspaceId === scopedWorkspaceId), [allCustomers, scopedWorkspaceId]);
  const listedVendors = useMemo(() => scopedWorkspaceId === undefined ? allVendors : allVendors.filter(v => v.workspaceId === scopedWorkspaceId), [allVendors, scopedWorkspaceId]);
  const customers = useMemo(() => side === 'customer' && directParty && !listedCustomers.some(c => c.id === partyId)
    ? [...listedCustomers, directParty as Customer] : listedCustomers, [listedCustomers, side, directParty, partyId]);
  const vendors = useMemo(() => side === 'vendor' && directParty && !listedVendors.some(v => v.id === partyId)
    ? [...listedVendors, directParty as Vendor] : listedVendors, [listedVendors, side, directParty, partyId]);
  const allInvoices = useLedgerStore(s => s.invoices);
  const allBills = useLedgerStore(s => s.bills);
  const invoices = useMemo(() => scopedWorkspaceId === undefined ? allInvoices : allInvoices.filter(i => i.workspaceId === scopedWorkspaceId), [allInvoices, scopedWorkspaceId]);
  const bills = useMemo(() => scopedWorkspaceId === undefined ? allBills : allBills.filter(b => b.workspaceId === scopedWorkspaceId), [allBills, scopedWorkspaceId]);
  const currency = useBookCurrency();
  const { updateEntity } = useEntityOperations();
  /**
   * The link itself is one command. It brings what `updateEntity` cannot: when the server refuses
   * because the vendor is already linked to someone else, `customer.update` already declares the step
   * that unsticks it ("unlink the other customer first"), so this panel shows that instead of a dead end.
   */
  const relink = useCommand('customer.update');
  const canEdit = useCurrentRole() !== 'viewer';
  const [saving, setSaving] = useState(false);
  // the vendor picked while its save runs or after it was refused, so a retry does not need picking again
  const [pending, setPending] = useState<string | null>(null);
  // the browser holds at most a capped slice of each list: say so instead of presenting a partial answer as complete
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const incomplete = anyCollectionCapped(truncated, ['customers', 'vendors', 'invoices', 'bills']);
  // until every input has arrived (or while one failed) an empty list is not a zero: withhold the totals
  const { loading } = useLedgerCollections('customers', 'vendors', 'invoices', 'bills');
  const failed = useDataNeedsStore(s => ['customers', 'vendors', 'invoices', 'bills'].some(c => s.failed[c as 'bills']));
  const totalsReady = !loading && !failed;
  // the vendor page's "is anything linked here" answer depends on customers alone
  const isGuest = useAuthStore(s => s.isGuest && !s.user); // demo: what was seeded is all there is
  const customersLoaded = useDataNeedsStore(s => !!s.loaded.customers) || isGuest;
  const customersFailed = useDataNeedsStore(s => !!s.failed.customers);
  const customersReady = customersLoaded && !customersFailed;

  const activeVendors = useMemo(() => vendors.filter(v => v.status !== 'inactive' && !(v as { isArchived?: boolean }).isArchived), [vendors]);
  // a capped vendor list may not hold the linked vendor: then trust the stored link rather than show "Not linked"
  const storedVendorId = side === 'customer' ? customers.find(c => c.id === partyId)?.linkedVendorId : undefined;
  const vendorsCapped = !!truncated.vendors;
  const vendorIds = useMemo(() => {
    const ids = new Set(vendors.map(v => v.id));
    if (vendorsCapped && storedVendorId) ids.add(storedVendorId);
    if (vendorsCapped && side === 'vendor') ids.add(partyId);
    return ids;
  }, [vendors, vendorsCapped, storedVendorId, side, partyId]);
  const pair = linkedPair(side, partyId, customers, vendorIds);
  // a link kept only from the stored id (capped list) stays editable, but its totals wait until the vendor is confirmed loaded
  const vendorConfirmed = !!pair && vendors.some(v => v.id === pair.vendorId);
  const position = pair && vendorConfirmed ? partyNetPosition(pair, invoices, bills, currency) : null;
  const other = pair ? (side === 'customer' ? vendors.find(v => v.id === pair.vendorId) : customers.find(c => c.id === pair.customerId)) : undefined;
  const choices = side === 'customer' ? linkableVendorIds(partyId, customers, activeVendors.map(v => v.id)) : [];

  // one save at a time; updateEntity reports its own outcome
  const link = (vendorId: string) => {
    if (saving || !canEdit || side !== 'customer') return;
    setSaving(true);
    setPending(vendorId);
    const label = vendorId ? t('partyLinkPanel.vendorLinked') : t('partyLinkPanel.linkRemoved');
    updateEntity('customers', partyId, { linkedVendorId: vendorId }, label).then(
      () => {
        setPending(null);
        // the command's own offered next step, if it has one — never invented by this panel
        const offered = relink.next[0];
        if (offered) toast.info(t('partyLinkPanel.next', { label: offered.label }), { description: offered.command });
      },
      () => {
        // refused (e.g. the vendor was just linked elsewhere): the command's own next step says what
        // to do about it, and the choice stays shown so nothing was silently undone
        toast.error(relink.refusal?.message || t('partyLinkPanel.linkWasNotSaved'), {
          description: relink.refusal?.next,
        });
      },
    ).finally(() => setSaving(false));
  };

  if (side === 'vendor' && !pair && !truncated.customers && customersReady) return null; // hide only once customers loaded and nothing links here

  return (
    <section aria-labelledby={`${id}-title`} className="bg-[var(--panel)] p-4 rounded-xl border border-[var(--line)] space-y-3">
      <h2 id={`${id}-title`} className="font-bold text-[var(--text)] text-sm flex items-center gap-2">
        <Link2 aria-hidden="true" className="w-4 h-4" /> {side === 'customer' ? t('partyLinkPanel.sameBusinessAsVendor') : t('partyLinkPanel.sameBusinessAsCustomer')}
      </h2>
      {side === 'customer' && (canEdit ? (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor={`${id}-vendor`} className="text-xs text-[var(--muted)]">{t('partyLinkPanel.linkedVendor')}</label>
          <select
            id={`${id}-vendor`}
            value={pending ?? (pair?.vendorId || '')}
            disabled={saving}
            aria-busy={saving}
            onChange={e => link(e.target.value)}
            className="input-field p-2 bg-[var(--panel)] border border-[var(--line)] rounded-lg text-sm text-[var(--text)]"
          >
            <option value="">{t('partyLinkPanel.notLinked')}</option>
            {pair && !choices.includes(pair.vendorId) && <option value={pair.vendorId}>{other?.name || pair.vendorId}</option>}
            {pending && pending !== pair?.vendorId && !choices.includes(pending) && <option value={pending}>{vendors.find(v => v.id === pending)?.name || pending}</option>}
            {choices.map(vid => <option key={vid} value={vid}>{vendors.find(v => v.id === vid)?.name || vid}</option>)}
          </select>
          {pending !== null && !saving && (
            <span className="flex items-center gap-2 text-xs text-[var(--warn)] dark:text-[var(--warn)]" role="status">
              {t('partyLinkPanel.notSaved')}
              <button type="button" onClick={() => link(pending)} className="min-h-11 px-3 border border-[var(--line)] rounded-lg text-[var(--text)]">{t('partyDetailView.tryAgain')}</button>
            </span>
          )}
          {pair?.vendorId && <RelatedRecordEditButton target={{ kind: 'vendors', id: pair.vendorId }} />}
        </div>
      ) : (
        <p className="text-sm text-[var(--text)]">{other ? t('partyLinkPanel.linkedVendor2', { name: other.name }) : t('partyLinkPanel.notLinkedVendor')}</p>
      ))}
      {side === 'vendor' && other && <p className="text-sm text-[var(--text)]">{t('partyLinkPanel.linkedCustomer', { name: other.name })} <RelatedRecordEditButton target={{ kind: 'customers', id: other.id }} /></p>}
      {incomplete && (
        <p className="text-xs text-[var(--warn)] dark:text-[var(--warn)]">
          {t('partyLinkPanel.notEveryContactDocumentLoaded')}
        </p>
      )}
      {!pair && side === 'vendor' && !customersReady && (
        <p role="status" className="text-xs text-[var(--muted)]">{customersFailed ? t('partyLinkPanel.customersCouldNotBeLoaded') : t('partyLinkPanel.checkingLinkedCustomer')}</p>
      )}
      {position && !totalsReady && (
        <p role="status" className="text-xs text-[var(--muted)]">{failed ? t('partyLinkPanel.someInvoicesBillsContactsCould') : t('partyLinkPanel.loadingInvoicesBills')}</p>
      )}
      {position && totalsReady && (
        <dl className="grid grid-cols-3 gap-2 text-sm" aria-label={t('partyLinkPanel.netPositionBusiness')}>
          <div><dt className="text-xs text-[var(--muted)]">{t('partyLinkPanel.theyOweUs')}</dt><dd className="font-mono">{formatCurrency(position.receivableCents, currency)}</dd></div>
          <div><dt className="text-xs text-[var(--muted)]">{t('partyLinkPanel.weOweThem')}</dt><dd className="font-mono">{formatCurrency(position.payableCents, currency)}</dd></div>
          <div>
            <dt className="text-xs text-[var(--muted)]">{t('partyLinkPanel.net')}</dt>
            <dd className="font-mono font-bold">
              {position.netCents === 0 ? formatCurrency(0, currency) : t(position.netCents > 0 ? 'partyLinkPanel.owedToUs' : 'partyLinkPanel.owedByUs', { amount: formatCurrency(Math.abs(position.netCents), currency) })}
            </dd>
          </div>
        </dl>
      )}
    </section>
  );
}
