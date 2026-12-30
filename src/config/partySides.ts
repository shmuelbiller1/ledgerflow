import { partyWords } from '../locales/areas/party-words';
export type PartySide = 'customer' | 'vendor';

export interface PartySideConfig {
  side: PartySide;
  partySingular: string;
  partyPlural: string;
  documentSingular: string;
  documentPlural: string;
  creditSingular: string;
  creditPlural: string;
  paymentDirection: 'received' | 'made';
  paymentRole: 'customer' | 'vendor';
  accountRole: 'ar' | 'ap';
  /** Presentation and wording for the shared customer/vendor detail screen (A-211). */
  detail: {
    accent: 'indigo' | 'emerald';
    outstandingLabel: string;
    overdueLabel: string;
    lifetimeLabel: string;
    paymentsLabel: string;
    creditLabel: string;
    paymentsHeading: string;
    paymentSign: '+' | '-';
    emptyDocuments: string;
    emptyPayments: string;
  };
}

export const PARTY_SIDES: Record<PartySide, PartySideConfig> = {
  customer: {
    side: 'customer',
    partySingular: 'Customer',
    partyPlural: 'Customers',
    documentSingular: 'Invoice',
    documentPlural: 'Invoices',
    get creditSingular() { return partyWords.t('partySides.creditMemo'); },
    get creditPlural() { return partyWords.t('partySides.creditMemos'); },
    paymentDirection: 'received',
    paymentRole: 'customer',
    accountRole: 'ar',
    detail: {
      accent: 'indigo',
      get outstandingLabel() { return partyWords.t('partySides.outstandingBalance'); },
      get overdueLabel() { return partyWords.t('partySides.overdueAmount'); },
      get lifetimeLabel() { return partyWords.t('partySides.lifetimeSales'); },
      get paymentsLabel() { return partyWords.t('partySides.totalReceivedPayments'); },
      get creditLabel() { return partyWords.t('partySides.customerCreditBalance'); },
      get paymentsHeading() { return partyWords.t('partySides.paymentsReceived'); },
      paymentSign: '+',
      get emptyDocuments() { return partyWords.t('partySides.noInvoicesRecordedCustomerYet'); },
      get emptyPayments() { return partyWords.t('partySides.noPaymentsReceivedFromCustomer'); },
    },
  },
  vendor: {
    side: 'vendor',
    partySingular: 'Vendor',
    partyPlural: 'Vendors',
    documentSingular: 'Bill',
    documentPlural: 'Bills',
    get creditSingular() { return partyWords.t('partySides.vendorCredit'); },
    get creditPlural() { return partyWords.t('partySides.vendorCredits'); },
    paymentDirection: 'made',
    paymentRole: 'vendor',
    accountRole: 'ap',
    detail: {
      accent: 'emerald',
      get outstandingLabel() { return partyWords.t('partySides.outstandingPayable'); },
      get overdueLabel() { return partyWords.t('partySides.overdueBalance'); },
      get lifetimeLabel() { return partyWords.t('partySides.lifetimePurchases'); },
      get paymentsLabel() { return partyWords.t('partySides.totalDisbursements'); },
      get creditLabel() { return partyWords.t('partySides.customerCreditBalance'); },
      get paymentsHeading() { return partyWords.t('partySides.paymentsMade'); },
      paymentSign: '-',
      get emptyDocuments() { return partyWords.t('partySides.noBillsRecordedVendorYet'); },
      get emptyPayments() { return partyWords.t('partySides.noPaymentsMadeVendorYet'); },
    },
  },
};
