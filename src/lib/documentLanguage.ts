/**
 * Documents in the customer's language (P-11): the printed words on a PDF (its title, the labels,
 * the totals, the page numbers) in English or Hebrew. The workspace chooses its documents' language
 * (Settings → Branding, `branding.language`) and a customer can have their own (`documentLanguage`
 * in the customer's `metadata`). A customer can also have their own terms printed on their documents
 * in place of the workspace's (P-12, `documentTerms` in their `metadata`). What people typed (names, lines, terms, footer) prints as typed;
 * amounts and dates print the same in both.
 */
import { documentsRows, documentsWords } from '../locales/both/documents';
export const DOCUMENT_LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'he', label: 'עברית (Hebrew)' },
] as const;
export type DocumentLanguage = typeof DOCUMENT_LANGUAGES[number]['value'];

const isLanguage = (v: unknown): v is DocumentLanguage => DOCUMENT_LANGUAGES.some(l => l.value === v);

/** The contact's own language, else the workspace's, else English. */
export function documentLanguage(branding: { language?: unknown } | null | undefined, contact?: { metadata?: unknown } | null): DocumentLanguage {
  const own = (contact?.metadata as { documentLanguage?: unknown } | undefined)?.documentLanguage;
  if (isLanguage(own)) return own;
  return isLanguage(branding?.language) ? branding.language : 'en';
}

export const MAX_CONTACT_TERMS = 2000;

/** The contact's own terms for their documents (P-12), or undefined to print the workspace's. */
export function contactTerms(contact?: { metadata?: unknown } | null): string | undefined {
  const own = (contact?.metadata as { documentTerms?: unknown } | undefined)?.documentTerms;
  return typeof own === 'string' && own.trim() ? own.trim().slice(0, MAX_CONTACT_TERMS) : undefined;
}

export type DocumentKind = 'invoice' | 'estimate' | 'creditNote' | 'payment' | 'statement' | 'purchaseOrder' | 'bill' | 'vendorCredit';

export interface DocumentWords {
  titles: Record<DocumentKind | 'saleReceipt' | 'salesOrder', string>;
  recipient: Record<DocumentKind, string>;
  number: string; date: string; signedBy: string; validUntil: string; deliverBy: string; due: string; terms: string; yourReference: string; period: string;
  paymentTerms: (code: string) => string | undefined;
  subtotal: string; discount: string; tax: string; included: string; total: string; balance: string; deposit: string; amountDue: string;
  description: string; quantity: string; amount: string; item: string; client: string;
  scanToPay: string; termsHeading: string;
  page: (n: number, of: number) => string;
  watermark: Record<'DRAFT' | 'VOID' | 'PAID', string>;
  /** IL-2: Israeli documents say whether this print is the original or a copy */
  copyMark: Record<'original' | 'copy', string>;
  /** IL-6 */
  allocationNumber: string;
  /** #890 (J-6): the seller's VAT registration printed under its address */
  vatNumber: string;
  /** C-78: a by-entity statement names its entity; the unlabelled documents' statement says so */
  entity: string;
  noEntityLabel: string;
  /** #1293 audit B1: an entity statement that leaves out payments prints the whole account's balance */
  accountBalance: string;
  /** what a by-entity statement leaves out, printed under it (the screen's note on paper); amounts arrive formatted */
  entityNoteHeading: string;
  entityElsewhere: (amount: string) => string;
  entityUnapplied: (amount: string) => string;
  entityMixed: (count: number) => string;
  /** J-16: the reading direction of the language; a statement in a right-to-left language is laid out mirrored */
  direction: 'ltr' | 'rtl';
  /** J-16: a statement row's kind ("Invoice", "Credit note (refunded)" …, computeStatement's words) in this language */
  statementEntry: (type: string) => string;
}

/** J-16: computeStatement's row kinds, as it writes them, to their row; a kind not listed is printed as it is. */
const STATEMENT_ENTRIES = {
  'Opening balance': 'statementEntry.openingBalance', Payment: 'statementEntry.payment', Invoice: 'statementEntry.invoice', Bill: 'statementEntry.bill',
  'Credit note': 'statementEntry.creditNote', 'Vendor credit': 'statementEntry.vendorCredit',
} as const;
const REFUNDS = { ' (refunded)': 'statementEntry.refunded', ' (part refunded)': 'statementEntry.partRefunded' } as const;

function hebrewStatementEntry(type: string): string {
  const suffix = (Object.keys(REFUNDS) as (keyof typeof REFUNDS)[]).find(end => type.endsWith(end));
  const row = STATEMENT_ENTRIES[(suffix ? type.slice(0, -suffix.length) : type) as keyof typeof STATEMENT_ENTRIES];
  if (!row) return type;
  const kind = documentsRows[row].he;
  return suffix ? documentsWords.t(REFUNDS[suffix], { kind }, 'he') : kind;
}

const NET = /^net_(\d{1,3})$/;

export const DOCUMENT_WORDS: Record<DocumentLanguage, DocumentWords> = {
  en: {
    titles: {
      invoice: documentsRows['documentLanguage.titles.invoice'].en, estimate: documentsRows['documentLanguage.titles.estimate'].en, creditNote: documentsRows['documentLanguage.titles.creditNote'].en, payment: documentsRows['documentLanguage.titles.payment'].en, statement: documentsRows['documentLanguage.titles.statement'].en,
      purchaseOrder: documentsRows['documentLanguage.titles.purchaseOrder'].en, bill: documentsRows['documentLanguage.titles.bill'].en, vendorCredit: documentsRows['documentLanguage.titles.vendorCredit'].en, saleReceipt: documentsRows['documentLanguage.titles.saleReceipt'].en, salesOrder: documentsRows['documentLanguage.titles.salesOrder'].en,
    },
    recipient: {
      invoice: documentsRows['documentLanguage.recipient.invoice'].en, estimate: documentsRows['documentLanguage.recipient.estimate'].en, creditNote: documentsRows['documentLanguage.recipient.creditNote'].en, payment: documentsRows['documentLanguage.recipient.payment'].en, statement: documentsRows['documentLanguage.recipient.statement'].en,
      purchaseOrder: documentsRows['documentLanguage.recipient.purchaseOrder'].en, bill: documentsRows['documentLanguage.recipient.bill'].en, vendorCredit: documentsRows['documentLanguage.recipient.vendorCredit'].en,
    },
    number: documentsRows['documentLanguage.number'].en, date: documentsRows['documentLanguage.date'].en, signedBy: documentsRows['documentLanguage.signedBy'].en, validUntil: documentsRows['documentLanguage.validUntil'].en, deliverBy: documentsRows['documentLanguage.deliverBy'].en, due: documentsRows['documentLanguage.due'].en, terms: documentsRows['documentLanguage.terms'].en, yourReference: documentsRows['documentLanguage.yourReference'].en, period: documentsRows['documentLanguage.period'].en,
    paymentTerms: code => (code === 'due_on_receipt' ? documentsRows['documentLanguage.paymentTerms'].en : NET.test(code) ? documentsWords.t('documentLanguage.paymentTerms2', { value: code.match(NET)![1] }, 'en') : undefined),
    subtotal: documentsRows['documentLanguage.subtotal'].en, discount: documentsRows['documentLanguage.discount'].en, tax: documentsRows['documentLanguage.tax'].en, included: documentsRows['documentLanguage.included'].en, total: documentsRows['documentLanguage.total'].en, balance: documentsRows['documentLanguage.balance'].en, deposit: documentsRows['documentLanguage.deposit'].en, amountDue: documentsRows['documentLanguage.amountDue'].en,
    description: documentsRows['documentLanguage.description'].en, quantity: documentsRows['documentLanguage.quantity'].en, amount: documentsRows['documentLanguage.amount'].en, item: documentsRows['documentLanguage.item'].en, client: documentsRows['documentLanguage.client'].en,
    scanToPay: documentsRows['documentLanguage.scanToPay'].en, termsHeading: documentsRows['documentLanguage.termsHeading'].en,
    page: (n, of) => documentsWords.t('documentLanguage.page', { n, of }, 'en'),
    watermark: { DRAFT: documentsRows['documentLanguage.watermark.DRAFT'].en, VOID: documentsRows['documentLanguage.watermark.VOID'].en, PAID: documentsRows['documentLanguage.watermark.PAID'].en },
    copyMark: { original: documentsRows['documentLanguage.copyMark.original'].en, copy: documentsRows['documentLanguage.copyMark.copy'].en },
    allocationNumber: documentsRows['documentLanguage.allocationNumber'].en,
    vatNumber: documentsRows['documentLanguage.vatNumber'].en,
    entity: documentsRows['documentLanguage.entity'].en,
    noEntityLabel: documentsRows['documentLanguage.noEntityLabel'].en,
    accountBalance: documentsRows['documentLanguage.accountBalance'].en,
    entityNoteHeading: documentsRows['documentLanguage.entityNoteHeading'].en,
    entityElsewhere: amount => documentsWords.t('documentLanguage.entityElsewhere', { amount }, 'en'),
    entityUnapplied: amount => documentsWords.t('documentLanguage.entityUnapplied', { amount }, 'en'),
    entityMixed: count => (count === 1 ? documentsRows['documentLanguage.entityMixed'].en : documentsWords.t('documentLanguage.entityMixed2', { count }, 'en')),
    direction: 'ltr',
    statementEntry: type => type,
  },
  he: {
    titles: {
      invoice: documentsRows['documentLanguage.titles.invoice'].he, estimate: documentsRows['documentLanguage.titles.estimate'].he, creditNote: documentsRows['documentLanguage.titles.creditNote'].he, payment: documentsRows['documentLanguage.titles.payment'].he, statement: documentsRows['documentLanguage.titles.statement'].he,
      purchaseOrder: documentsRows['documentLanguage.titles.purchaseOrder'].he, bill: documentsRows['documentLanguage.titles.bill'].he, vendorCredit: documentsRows['documentLanguage.titles.vendorCredit'].he, saleReceipt: documentsRows['documentLanguage.titles.saleReceipt'].he, salesOrder: documentsRows['documentLanguage.titles.salesOrder'].he,
    },
    recipient: {
      invoice: documentsRows['documentLanguage.recipient.invoice'].he, estimate: documentsRows['documentLanguage.recipient.estimate'].he, creditNote: documentsRows['documentLanguage.recipient.creditNote'].he, payment: documentsRows['documentLanguage.recipient.payment'].he, statement: documentsRows['documentLanguage.recipient.statement'].he,
      purchaseOrder: documentsRows['documentLanguage.recipient.purchaseOrder'].he, bill: documentsRows['documentLanguage.recipient.bill'].he, vendorCredit: documentsRows['documentLanguage.recipient.vendorCredit'].he,
    },
    number: documentsRows['documentLanguage.number'].he, date: documentsRows['documentLanguage.date'].he, signedBy: documentsRows['documentLanguage.signedBy'].he, validUntil: documentsRows['documentLanguage.validUntil'].he, deliverBy: documentsRows['documentLanguage.deliverBy'].he, due: documentsRows['documentLanguage.due'].he, terms: documentsRows['documentLanguage.terms'].he, yourReference: documentsRows['documentLanguage.yourReference'].he, period: documentsRows['documentLanguage.period'].he,
    paymentTerms: code => (code === 'due_on_receipt' ? documentsRows['documentLanguage.paymentTerms'].he : NET.test(code) ? documentsWords.t('documentLanguage.paymentTerms2', { value: code.match(NET)![1] }, 'he') : undefined),
    subtotal: documentsRows['documentLanguage.subtotal'].he, discount: documentsRows['documentLanguage.discount'].he, tax: documentsRows['documentLanguage.tax'].he, included: documentsRows['documentLanguage.included'].he, total: documentsRows['documentLanguage.total'].he, balance: documentsRows['documentLanguage.balance'].he, deposit: documentsRows['documentLanguage.deposit'].he, amountDue: documentsRows['documentLanguage.amountDue'].he,
    description: documentsRows['documentLanguage.description'].he, quantity: documentsRows['documentLanguage.quantity'].he, amount: documentsRows['documentLanguage.amount'].he, item: documentsRows['documentLanguage.item'].he, client: documentsRows['documentLanguage.client'].he,
    scanToPay: documentsRows['documentLanguage.scanToPay'].he, termsHeading: documentsRows['documentLanguage.termsHeading'].he,
    page: (n, of) => documentsWords.t('documentLanguage.page', { n, of }, 'he'),
    watermark: { DRAFT: documentsRows['documentLanguage.watermark.DRAFT'].he, VOID: documentsRows['documentLanguage.watermark.VOID'].he, PAID: documentsRows['documentLanguage.watermark.PAID'].he },
    copyMark: { original: documentsRows['documentLanguage.copyMark.original'].he, copy: documentsRows['documentLanguage.copyMark.copy'].he },
    allocationNumber: documentsRows['documentLanguage.allocationNumber'].he,
    vatNumber: documentsRows['documentLanguage.vatNumber'].he,
    entity: documentsRows['documentLanguage.entity'].he,
    noEntityLabel: documentsRows['documentLanguage.noEntityLabel'].he,
    accountBalance: documentsRows['documentLanguage.accountBalance'].he,
    entityNoteHeading: documentsRows['documentLanguage.entityNoteHeading'].he,
    entityElsewhere: amount => documentsWords.t('documentLanguage.entityElsewhere', { amount }, 'he'),
    entityUnapplied: amount => documentsWords.t('documentLanguage.entityUnapplied', { amount }, 'he'),
    entityMixed: count => (count === 1 ? documentsRows['documentLanguage.entityMixed'].he : documentsWords.t('documentLanguage.entityMixed2', { count }, 'he')),
    direction: 'rtl',
    statementEntry: hebrewStatementEntry,
  },
};
