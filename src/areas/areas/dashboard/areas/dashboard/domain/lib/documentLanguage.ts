/**
 * Documents in the customer's language (P-11): the printed words on a PDF (its title, the labels,
 * the totals, the page numbers) in any language in `LANGUAGES`. The workspace chooses its documents'
 * language (Settings → Branding, `branding.language`) and a customer can have their own
 * (`documentLanguage` in the customer's `metadata`). A customer can also have their own terms printed
 * on their documents in place of the workspace's (P-12, `documentTerms` in their `metadata`). What
 * people typed (names, lines, terms, footer) prints as typed; amounts and dates print the same in
 * every language.
 */
import { documentsWords } from '../locales/both/documents';
import { BASE_LANGUAGE, isLanguage, isMenuLanguage, LANGUAGES, LANGUAGE_LABELS, type Language } from '../locales/config';
import { directionOf } from './i18n/uiLanguage';

/** Every language a document can be printed in, with its label. */
export const DOCUMENT_LANGUAGES = LANGUAGES.map(value => ({ value, label: LANGUAGE_LABELS[value] }));
/** The languages a picker offers today (the menu languages). */
export const DOCUMENT_LANGUAGE_CHOICES = DOCUMENT_LANGUAGES.filter(language => isMenuLanguage(language.value));
export type DocumentLanguage = Language;

/** The contact's own language, else the workspace's, else English. */
export function documentLanguage(branding: { language?: unknown } | null | undefined, contact?: { metadata?: unknown } | null): DocumentLanguage {
  const own = (contact?.metadata as { documentLanguage?: unknown } | undefined)?.documentLanguage;
  if (isLanguage(own)) return own;
  return isLanguage(branding?.language) ? branding.language : BASE_LANGUAGE;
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
  /** EASE P-16 */
  howToPay: (number: string) => string;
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
  /** CC-03: the extras a quote offers, which are not in its total */
  optionalExtras: string;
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

function statementEntryIn(type: string, language: DocumentLanguage): string {
  const suffix = (Object.keys(REFUNDS) as (keyof typeof REFUNDS)[]).find(end => type.endsWith(end));
  const row = STATEMENT_ENTRIES[(suffix ? type.slice(0, -suffix.length) : type) as keyof typeof STATEMENT_ENTRIES];
  if (!row) return type;
  const kind = documentsWords.t(row, undefined, language);
  return suffix ? documentsWords.t(REFUNDS[suffix], { kind }, language) : kind;
}

const NET = /^net_(\d{1,3})$/;

/** The printed words of a document in one language, read from the `documents` rows (blank falls back to English). */
export function documentWords(language: DocumentLanguage): DocumentWords {
  const t: typeof documentsWords.t = (id, values) => documentsWords.t(id, values, language);
  return {
    titles: {
      invoice: t('documentLanguage.titles.invoice'), estimate: t('documentLanguage.titles.estimate'), creditNote: t('documentLanguage.titles.creditNote'), payment: t('documentLanguage.titles.payment'), statement: t('documentLanguage.titles.statement'),
      purchaseOrder: t('documentLanguage.titles.purchaseOrder'), bill: t('documentLanguage.titles.bill'), vendorCredit: t('documentLanguage.titles.vendorCredit'), saleReceipt: t('documentLanguage.titles.saleReceipt'), salesOrder: t('documentLanguage.titles.salesOrder'),
    },
    recipient: {
      invoice: t('documentLanguage.recipient.invoice'), estimate: t('documentLanguage.recipient.estimate'), creditNote: t('documentLanguage.recipient.creditNote'), payment: t('documentLanguage.recipient.payment'), statement: t('documentLanguage.recipient.statement'),
      purchaseOrder: t('documentLanguage.recipient.purchaseOrder'), bill: t('documentLanguage.recipient.bill'), vendorCredit: t('documentLanguage.recipient.vendorCredit'),
    },
    number: t('documentLanguage.number'), date: t('documentLanguage.date'), signedBy: t('documentLanguage.signedBy'), validUntil: t('documentLanguage.validUntil'), deliverBy: t('documentLanguage.deliverBy'), due: t('documentLanguage.due'), terms: t('documentLanguage.terms'), yourReference: t('documentLanguage.yourReference'), period: t('documentLanguage.period'),
    paymentTerms: code => (code === 'due_on_receipt' ? t('documentLanguage.paymentTerms') : NET.test(code) ? t('documentLanguage.paymentTerms2', { value: code.match(NET)![1] }) : undefined),
    subtotal: t('documentLanguage.subtotal'), discount: t('documentLanguage.discount'), tax: t('documentLanguage.tax'), included: t('documentLanguage.included'), total: t('documentLanguage.total'), balance: t('documentLanguage.balance'), deposit: t('documentLanguage.deposit'), amountDue: t('documentLanguage.amountDue'),
    description: t('documentLanguage.description'), quantity: t('documentLanguage.quantity'), amount: t('documentLanguage.amount'), item: t('documentLanguage.item'), client: t('documentLanguage.client'),
    scanToPay: t('documentLanguage.scanToPay'), termsHeading: t('documentLanguage.termsHeading'),
    howToPay: number => (number ? t('documentLanguage.howToPayNamed', { number }) : t('documentLanguage.howToPay')),
    page: (n, of) => t('documentLanguage.page', { n, of }),
    watermark: { DRAFT: t('documentLanguage.watermark.DRAFT'), VOID: t('documentLanguage.watermark.VOID'), PAID: t('documentLanguage.watermark.PAID') },
    copyMark: { original: t('documentLanguage.copyMark.original'), copy: t('documentLanguage.copyMark.copy') },
    allocationNumber: t('documentLanguage.allocationNumber'),
    vatNumber: t('documentLanguage.vatNumber'),
    entity: t('documentLanguage.entity'),
    noEntityLabel: t('documentLanguage.noEntityLabel'),
    accountBalance: t('documentLanguage.accountBalance'),
    entityNoteHeading: t('documentLanguage.entityNoteHeading'),
    optionalExtras: t('documentLanguage.optionalExtras'),
    entityElsewhere: amount => t('documentLanguage.entityElsewhere', { amount }),
    entityUnapplied: amount => t('documentLanguage.entityUnapplied', { amount }),
    entityMixed: count => (count === 1 ? t('documentLanguage.entityMixed') : t('documentLanguage.entityMixed2', { count })),
    direction: directionOf(language),
    statementEntry: type => statementEntryIn(type, language),
  };
}

/** Every language's printed words, built when read so a column that arrives later is picked up. */
export const DOCUMENT_WORDS: Readonly<Record<DocumentLanguage, DocumentWords>> = new Proxy({} as Record<DocumentLanguage, DocumentWords>, {
  get(_target, prop) {
    return typeof prop === 'string' && isLanguage(prop) ? documentWords(prop) : undefined;
  },
});
