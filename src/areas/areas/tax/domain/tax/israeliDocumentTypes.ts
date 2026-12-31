/**
 * E-12 — read-only Israeli sales-document classification (no issuance or numbering).
 *
 * Distinguish the *kind actually issued* from accounting state. Being paid does
 * not turn a tax invoice into a combined tax-invoice/receipt. No type here is
 * evidence that an invoice was legally issued, assigned a number, signed,
 * allocated by the Tax Authority, or accepted for a tax filing.
 *
 * Document nomenclature: Israel Tax Authority uniform file / software-house
 * document types, https://www.gov.il/BlobFolder/generalpage/hor-software-other/he/IncomeTax_software-houses-100923.pdf
 */
import { taxWordsRows } from '../../../../locales/both/tax-words';
import { taxWords } from '../../../../locales/areas/tax-words';
import { localized, type Language } from '../../../../locales/config';

export type IsraeliDocumentType = 'tax-invoice' | 'receipt' | 'tax-invoice-receipt' | 'credit';
export type IsraeliDocumentLifecycle = 'draft' | 'issued' | 'void';
export type IsraeliVatStatus = 'registered' | 'exempt' | 'unknown';

export interface IsraeliDocumentLabel {
  kind: IsraeliDocumentType;
  /** The Hebrew title to display on a reviewed, explicitly issued document. */
  titleHe: string;
  titleEn: string;
}

const LABELS: Readonly<Record<IsraeliDocumentType, Readonly<IsraeliDocumentLabel>>> = {
  'tax-invoice': {
    kind: 'tax-invoice', titleHe: taxWordsRows['israeliDocumentTypes.tax-invoice.tax-invoice.titleEn'].he, titleEn: taxWordsRows['israeliDocumentTypes.tax-invoice.tax-invoice.titleEn'].en,
  },
  receipt: {
    kind: 'receipt', titleHe: taxWordsRows['israeliDocumentTypes.receipt.receipt.titleEn'].he, titleEn: taxWordsRows['israeliDocumentTypes.receipt.receipt.titleEn'].en,
  },
  'tax-invoice-receipt': {
    kind: 'tax-invoice-receipt', titleHe: taxWordsRows['israeliDocumentTypes.tax-invoice-receipt.tax-invoice-receipt.titleEn'].he, titleEn: taxWordsRows['israeliDocumentTypes.tax-invoice-receipt.tax-invoice-receipt.titleEn'].en,
  },
  credit: {
    kind: 'credit', titleHe: taxWordsRows['israeliDocumentTypes.credit.credit.titleEn'].he, titleEn: taxWordsRows['israeliDocumentTypes.credit.credit.titleEn'].en,
  },
};

export type IsraeliDocumentEvidence =
  | {
      source: 'invoice';
      lifecycle: IsraeliDocumentLifecycle;
      /** Tax invoice must be an explicitly issued kind, not inferred from payment state. */
      issuedAs: 'tax-invoice' | 'tax-invoice-receipt' | 'transaction-invoice' | 'unknown';
      vatStatus: IsraeliVatStatus;
      /** True only when the receipt was issued in the SAME document at the same issuance. */
      receiptOnSameDocument?: boolean;
    }
  | {
      source: 'payment';
      lifecycle: IsraeliDocumentLifecycle;
      /** A made payment is not a customer receipt. */
      direction: 'received' | 'made';
      /** Payment posting alone is not evidence a receipt was issued. */
      receiptIssued: boolean;
    }
  | {
      source: 'credit-note';
      lifecycle: IsraeliDocumentLifecycle;
      /** Whether this is a tax-invoice credit or some other credit document. */
      credits: 'tax-invoice' | 'other' | 'unknown';
      vatStatus: IsraeliVatStatus;
      /** Required for an issued tax-invoice credit; does not verify the original. */
      originalInvoiceReference?: string;
    };

export type IsraeliDocumentClassification =
  | ({ status: 'classified' } & IsraeliDocumentLabel)
  | { status: 'needs-review' | 'not-issued'; kind: null; titleHe: null; titleEn: null; reason: string };

function unknown(reason: string, status: 'needs-review' | 'not-issued' = 'needs-review'): IsraeliDocumentClassification {
  return { status, kind: null, titleHe: null, titleEn: null, reason };
}

function labelled(kind: IsraeliDocumentType): IsraeliDocumentClassification {
  return { status: 'classified', ...LABELS[kind] };
}

/** Pure classification from verified issuance facts; never modifies the record. */
export function classifyIsraeliDocument(evidence: IsraeliDocumentEvidence): IsraeliDocumentClassification {
  if (evidence.lifecycle === 'draft') return unknown(taxWords.t('israeliDocumentTypes.draftNoIssuedDocumentHas'), 'not-issued');
  if (evidence.lifecycle === 'void') {
    return unknown(taxWords.t('israeliDocumentTypes.voidedDocumentInspectOriginalIssuance'));
  }
  if (evidence.lifecycle !== 'issued') return unknown(taxWords.t('israeliDocumentTypes.unknownIssuanceState'));

  if (evidence.source === 'payment') {
    if (evidence.direction !== 'received') return unknown(taxWords.t('israeliDocumentTypes.outgoingPaymentsNotCustomerReceipts'));
    if (!evidence.receiptIssued) return unknown(taxWords.t('israeliDocumentTypes.paymentRecordedButNoReceipt'));
    return labelled('receipt');
  }

  if (evidence.source === 'credit-note') {
    if (evidence.credits === 'unknown') return unknown(taxWords.t('israeliDocumentTypes.creditDocumentDoesNotIdentify'));
    if (evidence.credits === 'tax-invoice') {
      if (evidence.vatStatus !== 'registered') {
        return unknown(taxWords.t('israeliDocumentTypes.taxInvoiceCreditRequiresVerified'));
      }
      if (!evidence.originalInvoiceReference?.trim()) {
        return unknown(taxWords.t('israeliDocumentTypes.taxInvoiceCreditNeedsReference'));
      }
      return {
        status: 'classified', kind: 'credit',
        titleHe: taxWordsRows['israeliDocumentTypes.credit.titleEn'].he, titleEn: taxWordsRows['israeliDocumentTypes.credit.titleEn'].en,
      };
    }
    return labelled('credit');
  }

  if (evidence.source === 'invoice') {
    if (evidence.issuedAs === 'transaction-invoice') {
      return unknown(taxWords.t('israeliDocumentTypes.transactionInvoiceDistinctFromTax'));
    }
    if (evidence.issuedAs === 'unknown') return unknown(taxWords.t('israeliDocumentTypes.issuedDocumentTypeNotRecorded'));
    if (evidence.vatStatus !== 'registered') {
      return unknown(taxWords.t('israeliDocumentTypes.taxInvoicesRequireVerifiedVat'));
    }
    if (evidence.issuedAs === 'tax-invoice-receipt') {
      if (evidence.receiptOnSameDocument !== true) {
        return unknown(taxWords.t('israeliDocumentTypes.combinedDocumentRequiresEvidenceReceipt'));
      }
      return labelled('tax-invoice-receipt');
    }
    if (evidence.receiptOnSameDocument === true) {
      return unknown(taxWords.t('israeliDocumentTypes.conflictingInvoiceTypeSameDocument'));
    }
    return labelled('tax-invoice');
  }
  return unknown(taxWords.t('israeliDocumentTypes.unsupportedDocumentSource'));
}

/** Titles only — no new numbering scheme and no authority-approved file type codes. */
export function israeliDocumentTitle(kind: IsraeliDocumentType, language: Language = 'he'): string {
  return localized({ en: LABELS[kind].titleEn, he: LABELS[kind].titleHe }, language);
}
