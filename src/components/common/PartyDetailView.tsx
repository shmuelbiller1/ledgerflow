import { directionOf } from '../../lib/i18n/uiLanguage';
import { useMemo } from 'react';
import { DollarSign, FileText } from 'lucide-react';
import { PARTY_SIDES, type PartySide } from '../../config/partySides';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import { useScopedRecord } from '../../hooks/useScopedRecord';
import { daysOverdue, outstandingBaseCents, partyStats } from '../../lib/aging';
import { calculateAmountDue } from '../../lib/documentMath';
import { offeredSteps } from '../../hooks/useCommand';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { roleMayRun } from '../../lib/paletteRoleFilter';
import { COMMAND_MANIFEST } from '../../generated/commands';
import { isArchivedParty } from '../../lib/contacts';
import { useUIStore } from '../../stores/useUIStore';
import { RecordPage, type RecordMetric } from './RecordPage';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { formatCurrency, formatDate, getLocalDateISO } from '../../lib/utils';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import type { Bill, Customer, Invoice, Vendor } from '../../types';
import { customerCreditBalance } from '../../areas/reports/domain/customerCredit';
import CustomerTaxCertificatesButton from '../sales/CustomerTaxCertificatesButton';
import CustomerPortalLink from '../sales/CustomerPortalLink';
import CustomerActivityTimeline from '../sales/CustomerActivityTimeline';
import VendorTaxRecordsButton from '../purchases/VendorTaxRecordsButton';
import AttachmentsPanel from './AttachmentsPanel';
import PartyProfilePanel from './PartyProfilePanel';
import PartyLinkPanel from './PartyLinkPanel';
import UnappliedPayments from './UnappliedPayments';
import { contactsWords } from '../../locales/areas/contacts';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { stateWord } from '../../lib/stateWord';
import { STATEMENT_CONTACT, STATEMENT_SIDE } from '../../lib/keptLists';
import { useKeptState } from '../../hooks/useKeptState';

export interface PartyDetailViewProps {
  partyId: string;
  side: PartySide;
  onBack: () => void;
  /** A link must not show records retained from a different workspace. */
  scopedLink?: boolean;
  /** Open the existing invoice/bill form, prefilled with this party. */
  onNewDocument?: (party: Customer | Vendor) => void;
}

/**
 * The one customer/vendor detail implementation (A-211). Both sides deliberately share the same
 * balance, overdue, document and payment rules; PARTY_SIDES supplies only their wording and direction.
 */
export function PartyDetailView({ partyId, side, onBack, onNewDocument, scopedLink = false }: PartyDetailViewProps) {
  const t = useArea(contactsWords);
  const config = PARTY_SIDES[side];
  const language = useUIStore(s => s.language);
  const role = useCurrentRole();
  const parties = useLedgerStore(s => side === 'customer' ? s.customers : s.vendors);
  const invoices = useLedgerStore(s => s.invoices);
  const bills = useLedgerStore(s => s.bills);
  const payments = useLedgerStore(s => s.payments);
  const creditNotes = useLedgerStore(s => s.creditNotes);
  const baseCurrency = useBookCurrency();
  const [, setStatementSide] = useKeptState<PartySide>(STATEMENT_SIDE, 'customer');
  const [, setStatementContact] = useKeptState(STATEMENT_CONTACT, '');
  // Literal keys keep the collection-loading guard able to audit this shared, two-sided screen.
  const { loading } = useLedgerCollections('bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendors');
  const dataHealth = useScreenDataHealth(['bills', 'creditNotes', 'customers', 'invoices', 'payments', 'vendors']);
  const partyKey = side === 'customer' ? 'customers' : 'vendors';
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const userId = useAuthStore(s => s.user?.uid || '');
  const partyLoaded = useDataNeedsStore(s => s.loaded[partyKey]);
  const loadedWorkspace = useDataNeedsStore(s => s.loadedWorkspaceId);
  const truncated = useLedgerStore(s => s.truncatedCollections);
  const capped = Boolean(truncated?.[partyKey]);
  const current = !scopedLink || (!!workspaceId && loadedWorkspace === workspaceId && (guest || !!userId));
  const docKey = side === 'customer' ? 'invoices' : 'bills';
  const totalsReady = !dataHealth.loadingKeys.some(key => key === docKey || key === 'payments' || key === 'creditNotes')
    && !dataHealth.failedKeys.some(key => key === docKey || key === 'payments' || key === 'creditNotes')
    && !truncated?.[docKey] && !truncated?.payments && !truncated?.creditNotes;
  const dataNotice = <ScreenDataNotice failedKeys={dataHealth.failedKeys} message={dataHealth.message}
    onRetry={dataHealth.retry} what={t('partyDetailView.this', { partySingular: config.partySingular.toLowerCase() })} />;

  const listedParty = useMemo(() => current ? parties.find(p => p.id === partyId && (!scopedLink || p.workspaceId === workspaceId)) : undefined, [parties, partyId, current, scopedLink, workspaceId]);
  const direct = useScopedRecord<Customer | Vendor>({ enabled: scopedLink && current && !!partyLoaded && capped && !listedParty,
    collection: partyKey, id: partyId, workspaceId, sessionKey: guest ? 'guest' : userId });
  const party = listedParty || direct.record;
  const documents = useMemo<Array<Invoice | Bill>>(() => {
    if (side === 'customer') return invoices.filter(invoice => invoice.customerId === partyId && (!scopedLink || invoice.workspaceId === workspaceId));
    return bills.filter(bill => bill.vendorId === partyId && (!scopedLink || bill.workspaceId === workspaceId));
  }, [bills, invoices, partyId, side, scopedLink, workspaceId]);
  const partyPayments = useMemo(() => payments.filter(payment =>
    payment.contactId === partyId &&
    (!scopedLink || payment.workspaceId === workspaceId) &&
    payment.direction === config.paymentDirection &&
    payment.status !== 'void'
  ), [config.paymentDirection, partyId, payments, scopedLink, workspaceId]);

  // Still owed, overdue, lifetime and payments are in the base currency (src/lib/aging.ts).
  const today = getLocalDateISO();
  const stats = useMemo(
    () => partyStats(documents, partyPayments, side, today, baseCurrency),
    [documents, partyPayments, side, today, baseCurrency],
  );
  const partyCreditNotes = useMemo(() => creditNotes.filter(note =>
    note.customerId === partyId && (!scopedLink || note.workspaceId === workspaceId)
  ), [creditNotes, partyId, scopedLink, workspaceId]);
  // F-4: a customer's credit balance — unapplied posted payments and open credit notes only.
  const credit = useMemo(
    () => side === 'customer' ? customerCreditBalance({ customerId: partyId, payments: partyPayments, creditNotes: partyCreditNotes, baseCurrency }) : null,
    [side, partyId, partyPayments, partyCreditNotes, baseCurrency],
  );

  // A deep link can arrive before the on-demand contact list: distinguish loading, a failed
  // collection (with a working retry), and an actually absent record.
  if (!current || (scopedLink && guest && !partyLoaded)) return <div className="p-4 sm:p-6"><LoadingState what={config.partySingular.toLowerCase()} /></div>;
  if (!party && dataHealth.failedKeys.includes(partyKey)) {
    return <div className="p-4 sm:p-6 space-y-4">{dataNotice}<EmptyState title={t('partyDetailView.unavailable', { partySingular: config.partySingular })}
      description={t('partyDetailView.contactListCouldNotBe')} actionLabel={t('partyDetailView.back', { partyPlural: config.partyPlural })} onAction={onBack} /></div>;
  }
  if (loading && !party && dataHealth.loadingKeys.includes(partyKey)) {
    return <div className="p-4 sm:p-6"><LoadingState what={config.partySingular.toLowerCase()} /></div>;
  }
  if (!party && capped && scopedLink && direct.status === 'loading') {
    return <div className="p-4 sm:p-6"><LoadingState what={config.partySingular.toLowerCase()} /></div>;
  }
  if (!party && capped && scopedLink && direct.status === 'error') {
    return <div className="p-4 sm:p-6 space-y-3"><EmptyState title={t('partyDetailView.unavailable', { partySingular: config.partySingular })} description={t('partyDetailView.recordCouldNotBeChecked')} actionLabel={t('partyDetailView.back', { partyPlural: config.partyPlural })} onAction={onBack} /><button type="button" onClick={direct.retry}>{t('partyDetailView.tryAgain')}</button></div>;
  }
  if (!party && capped && (!scopedLink || direct.status === 'idle')) {
    return <div className="p-4 sm:p-6"><EmptyState title={t(side === 'vendor' ? 'partyDetailView.vendorNotInList' : 'partyDetailView.customerNotInList')} description={t('partyDetailView.contactListIncomplete')} actionLabel={t('partyDetailView.back', { partyPlural: config.partyPlural })} onAction={onBack} /></div>;
  }
  if (!party) {
    return <div className="p-4 sm:p-6"><EmptyState title={t('partyDetailView.notFound', { partySingular: config.partySingular })} description={t('partyDetailView.recordMayHaveBeenDeleted')} actionLabel={t('partyDetailView.back', { partyPlural: config.partyPlural })} onAction={onBack} /></div>;
  }

  // A party is an ongoing relationship, not a document with a terminal 'Paid' state. The shared
  // page supplies the shell; only documents get a linear RecordStep[] path. The next document is
  // offered by the profile command's manifest, not by a label kept in this view.
  const nextCommand = side === 'customer' ? 'invoice.create' : 'bill.create';
  const next = offeredSteps(side === 'customer' ? 'customer.update' : 'vendor.update')
    .find(step => step.command === nextCommand);
  const target = COMMAND_MANIFEST.find(command => command.name === nextCommand);
  const nextStepAction = onNewDocument && next && !isArchivedParty(party) && roleMayRun(target?.roles, role)
    ? { label: next.label, onClick: () => onNewDocument(party) }
    : undefined;
  const metrics: RecordMetric[] = ([
    { id: 'outstanding', label: config.detail.outstandingLabel, value: formatCurrency(stats.outstandingCents, baseCurrency) },
    { id: 'overdue', label: config.detail.overdueLabel, value: formatCurrency(stats.overdueCents, baseCurrency), tone: stats.overdueCents > 0 ? 'danger' : 'default' },
    { id: 'lifetime', label: config.detail.lifetimeLabel, value: formatCurrency(stats.lifetimeCents, baseCurrency), tone: side === 'customer' ? 'positive' : 'default' },
    { id: 'payments', label: config.detail.paymentsLabel, value: formatCurrency(stats.paymentsCents, baseCurrency), tone: 'positive' },
    ...(credit ? [{ id: 'credit', label: config.detail.creditLabel, value: formatCurrency(credit.creditCents, baseCurrency), tone: credit.creditCents > 0 ? 'positive' as const : 'default' as const, hint: t('partyDetailView.creditBalanceHint') }] : []),
  ] satisfies RecordMetric[]).map(metric => totalsReady ? metric : { ...metric, value: t('partyDetailView.notAvailable'), tone: 'default', hint: t('partyDetailView.relatedListsIncomplete') });

  return (
    <RecordPage
      backLabel={t('partyDetailView.back', { partyPlural: config.partyPlural })}
      onBack={onBack}
      focusKey={`${side}:${partyId}`}
      dir={directionOf(language)}
      lang={language}
      title={party.name}
      subtitle={<>{party.email || t('partyDetailView.noEmail')} | {party.phone || t('partyDetailView.noPhone')}{side === 'vendor' ? ` | ${(party as Vendor).category || t('partyDetailView.standardVendorCategory')}` : ''}</>}
      metrics={metrics}
      nextStepAction={nextStepAction}
      banner={<>{dataNotice}{!totalsReady && <p role="status" className="rounded-xl border border-[var(--line)] p-3 text-sm">{t('partyDetailView.relatedDocumentsPaymentsStillLoading')}</p>}</>}
      related={
        <>
        <div className="bg-[var(--panel)] rounded-xl border border-[var(--line)] overflow-hidden flex flex-col">
          <div className="p-4 border-b border-[var(--line)] flex items-center justify-between">
            <h2 className="font-bold text-[var(--text)] flex items-center gap-2 text-sm">
              <FileText className="w-4 h-4 text-[var(--brass-text)] dark:text-[var(--brass-text)]" aria-hidden="true" />
              {config.documentPlural} ({documents.length})
            </h2>
          </div>
          <div role="region" aria-label={config.documentPlural} tabIndex={0} className="divide-y divide-[var(--line)] overflow-y-auto max-h-[380px]">
            {documents.map(document => {
              const isOverdue = outstandingBaseCents(document, side, baseCurrency) > 0 && daysOverdue(document, today) > 0;
              // calculateAmountDue is in the document's own currency; the cards above use base currency.
              const outstanding = outstandingBaseCents(document, side, baseCurrency) > 0 ? calculateAmountDue(document) : 0;
              return (
                <div key={document.id} className="p-4 hover:bg-[var(--elevated)]/30 transition-colors flex items-center justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-[var(--text)] text-sm">
                        #{document.number || document.id.slice(0, 8).toUpperCase()}
                      </span>
                      <span className={`px-2 py-0.5 rounded-full text-xs font-bold uppercase tracking-wider ${
                        document.status === 'paid'
                          ? 'bg-[var(--pos)]/10 text-[var(--pos)]'
                          : isOverdue
                            ? 'bg-[var(--neg)]/10 text-[var(--neg)]'
                            : 'bg-[var(--warn-soft)] text-[var(--warn)]'
                      }`}>
                        {stateWord(document.status) || t('partyDetailView.pending')}
                      </span>
                    </div>
                    <div className="text-xs text-[var(--muted)] dark:text-[var(--faint)] mt-1">
                      {t('partyDetailView.dateDue', { date: formatDate(document.date?.slice(0, 10)), dueDate: formatDate(document.dueDate?.slice(0, 10)) || 'N/A' })}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-mono font-bold text-[var(--text)] text-sm">
                      {formatCurrency(document.amountCents || 0, document.currency)}
                    </div>
                    <div className="text-xs text-[var(--muted)] mt-0.5">
                      {t('partyDetailView.open', { amount: formatCurrency(outstanding, document.currency) })}
                    </div>
                  </div>
                </div>
              );
            })}
            {documents.length === 0 && (
              <div className="p-8 text-center text-[var(--muted)] dark:text-[var(--faint)]">{totalsReady ? config.detail.emptyDocuments : t('partyDetailView.noDocumentsLoadedPreview')}</div>
            )}
          </div>
        </div>

        <div className="bg-[var(--panel)] rounded-xl border border-[var(--line)] overflow-hidden flex flex-col">
          <div className="p-4 border-b border-[var(--line)]">
            <h2 className="font-bold text-[var(--text)] flex items-center gap-2 text-sm">
              <DollarSign className="w-4 h-4 text-[var(--pos)]" aria-hidden="true" />
              {config.detail.paymentsHeading} ({partyPayments.length})
            </h2>
          </div>
          <div role="region" aria-label={config.detail.paymentsHeading} tabIndex={0} className="divide-y divide-[var(--line)] overflow-y-auto max-h-[380px]">
            {partyPayments.map(payment => (
              <div key={payment.id} className="p-4 hover:bg-[var(--elevated)]/30 transition-colors flex items-center justify-between">
                <div>
                  <div className="font-semibold text-[var(--text)] text-sm">
                    {payment.reference ? t('partyDetailView.ref', { reference: payment.reference }) : t('partyDetailView.payment', { id: payment.id.slice(0, 8).toUpperCase() })}
                  </div>
                  <div className="text-xs text-[var(--muted)] dark:text-[var(--faint)] mt-1">
                    {t('partyDetailView.dateMethod', { date: formatDate(payment.date?.slice(0, 10)), method: payment.method ? payment.method.replace('_', ' ') : t('partyDetailView.notRecorded') })}
                  </div>
                </div>
                <div className="text-right">
                  <div className="font-mono font-bold text-[var(--pos)] text-sm">
                    {config.detail.paymentSign}{formatCurrency(payment.amountCents || 0, payment.currency)}
                  </div>
                </div>
              </div>
            ))}
            {partyPayments.length === 0 && (
              <div className="p-8 text-center text-[var(--muted)] dark:text-[var(--faint)]">{totalsReady ? config.detail.emptyPayments : t('partyDetailView.noPaymentsLoadedPreview')}</div>
            )}
          </div>
        </div>
        </>
      }
      attachments={<AttachmentsPanel target={{ collection: side === 'customer' ? 'customers' : 'vendors', id: partyId, label: party.name }} />}
    >
      {/* the statement's list is the loaded one: a party read on its own is not in it, and another's statement must not open instead */}
      {listedParty && (
        <button type="button" className="btn-tonal min-h-11 inline-flex items-center gap-2"
          onClick={() => { setStatementSide(side); setStatementContact(partyId); useUIStore.getState().goToPage({ tab: 'reports', sub: 'statement' }); }}>
          <FileText aria-hidden="true" size={16} />{t('partyDetailView.openStatement')}
        </button>
      )}
      {side === 'customer' ? <CustomerTaxCertificatesButton /> : <VendorTaxRecordsButton />}
      <PartyProfilePanel side={side} party={party} />
      <PartyLinkPanel side={side} partyId={partyId} directParty={!listedParty ? party : undefined} scopedWorkspaceId={scopedLink ? workspaceId : undefined} />
      <UnappliedPayments side={side} partyId={partyId} scopedWorkspaceId={scopedLink ? workspaceId : undefined} />
      {side === 'customer' && <CustomerPortalLink customer={party as Customer} />}
      {side === 'customer' && (
        <CustomerActivityTimeline
          customer={party as Customer}
          invoices={documents as Invoice[]}
          payments={partyPayments}
          baseCurrency={baseCurrency}
        />
      )}
    </RecordPage>
  );
}
