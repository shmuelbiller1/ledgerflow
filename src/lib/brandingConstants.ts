import { tradeWords } from '../locales/areas/trade-words';
import type { Language } from '../locales/config';
/**
 * Pure document branding constants, types, and colour helper without Zod runtime overhead,
 * keeping client settings surfaces lightweight while server routes validate via BrandingSchema.
 */
export const BRANDED_DOCUMENTS = ['invoice', 'estimate', 'creditNote', 'statement', 'payment', 'purchaseOrder'] as const;
export type BrandedDocument = typeof BRANDED_DOCUMENTS[number];

export const BRANDED_DOCUMENT_LABELS: Record<BrandedDocument, string> = {
  get invoice() { return tradeWords.t('brandingConstants.invoices'); }, get estimate() { return tradeWords.t('brandingConstants.estimates'); }, get creditNote() { return tradeWords.t('brandingConstants.creditNotes'); }, get statement() { return tradeWords.t('brandingConstants.statements'); }, get payment() { return tradeWords.t('brandingConstants.paymentReceipts'); }, get purchaseOrder() { return tradeWords.t('brandingConstants.purchaseOrders'); },
};

/** Largest logo kept (as a data URL): logos are small, and the workspace row is read often. */
export const MAX_LOGO_BYTES = 200_000;
export const LOGO_DATA_URL = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/]+=*$/;

export const DOCUMENT_STYLES = [
  { value: 'classic', get label() { return tradeWords.t('brandingConstants.classic'); } },
  { value: 'bold', get label() { return tradeWords.t('brandingConstants.boldHeaderBand'); } },
  { value: 'minimal', get label() { return tradeWords.t('brandingConstants.minimalNoColouredFills'); } },
] as const;

/** Bank details in the business's own words, others for invoices in another currency, and a payment link. */
export interface HowToPay { text?: string; link?: string; currencies?: Record<string, string> }

/** A link that cannot be printed for a customer: only a plain https address, without a user name or password in it. */
export function payLinkProblem(link: string | undefined): boolean {
  const text = (link ?? '').trim();
  if (!text) return false;
  try {
    const url = new URL(text);
    return url.protocol !== 'https:' || url.username !== '' || url.password !== '' || /\s/.test(text);
  } catch {
    return true;
  }
}

/** What one invoice says about paying: the words for its own currency when there are some, else the general ones. */
export function howToPayFor(branding: WorkspaceBranding | undefined, currency: string): { text: string; link: string } | null {
  const pay = branding?.howToPay;
  const text = (pay?.currencies?.[currency]?.trim() || pay?.text?.trim() || '').slice(0, 600);
  const link = pay?.link && !payLinkProblem(pay.link) ? pay.link.trim().replace(/^https:/i, 'https:') : '';
  return text || link ? { text, link } : null;
}

export interface WorkspaceBranding {
  /** the company's name on documents, emails and customer pages, when it is not the name of the books */
  companyName?: string;
  /** where replies to invoices and reminders go; empty uses the books' owner sign-in email */
  replyToEmail?: string;
  logoDataUrl?: string;
  color?: string;
  address?: string;
  footer?: string;
  terms?: Partial<Record<BrandedDocument, string>>;
  /** EASE P-16: how to pay, on invoices still owed */
  howToPay?: HowToPay;
  /** Print a QR code to the invoice's payment page (default on). */
  showPaymentQr?: boolean;
  /** P-11: the language of the printed words on documents (a customer can have their own; src/lib/documentLanguage.ts) */
  language?: Language;
  /** Y-11: the page's look: classic (the default), a bold coloured band across the top, or minimal (no coloured fills) */
  style?: 'classic' | 'bold' | 'minimal';
  /** Y-11: leave out the quantity column (a service business billing amounts) */
  hideQuantity?: boolean;
  /** EU-I2: leave out the small "Sent with …" line on the customer portal */
  hidePoweredBy?: boolean;
}

/** The company a customer or vendor sees: the one of the label or the books' own, else the name of the books. */
export const companyNameOf = (branding: WorkspaceBranding | undefined, books: { name?: unknown } | null | undefined): string =>
  branding?.companyName?.trim() || String(books?.name || '');

export const DEFAULT_BRAND_COLOR = '#1F2937';

/** The brand colour as #RRGGBB, or the default when missing or invalid. */
export function brandColor(color?: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color || '') ? color!.toUpperCase() : DEFAULT_BRAND_COLOR;
}
