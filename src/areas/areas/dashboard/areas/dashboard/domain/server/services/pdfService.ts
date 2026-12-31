import { documentCurrency, booksCurrency } from '../../lib/bookCurrency';
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { getDateInTimezoneISO } from '../../lib/calendarDate';
import { depositAppliedCents } from '../../lib/documentMath';
import { brandColor, LOGO_DATA_URL, MAX_LOGO_BYTES } from '../../lib/branding';
import { companyNameOf, howToPayFor } from '../../lib/brandingConstants';
import type { BrandedDocument, WorkspaceBranding } from '../../lib/branding';
import { brandingForLabels, type BrandingProfiles } from '../../lib/entityBranding';
import { documentEntityLabels } from '../../areas/tax/domain/tax/ilVatReturn';
import type { LabelFamily } from '../../areas/accounting/domain/labelFamily';
import { drawLine, placeOnPage, wrapText } from './pdfText';
import { FRAME_FOOTER_SPACE, drawReportFooters, drawReportHeader } from './pdfFrame';
import { documentLanguage, documentWords, type DocumentLanguage, type DocumentWords } from '../../lib/documentLanguage';
import { splitTrimmedLines } from '../../lib/textShape';
import { registrationsOn, type TaxProfile } from '../../areas/tax/domain/tax/profile';
import { currencyDigits } from '../../lib/currencyMinorUnits';

import { BRAND_NAME } from '../../config/brand';
/**
 * Document PDFs (invoices, estimates, credit notes, payment receipts, statements) with pdfkit:
 * every line on as many pages as needed with "Page x of y" (Y-17), the workspace's logo, colour,
 * address, footer and default terms (Y-12…Y-14, Y-33, Y-34), a QR code to the invoice's payment
 * page (Y-15), and text in any script, Hebrew included (DejaVu Sans, embedded). The old PDF was
 * written by hand: one page, only the first 15 lines, Latin letters only.
 * The printed words are in the customer's or the workspace's language (P-11, src/lib/documentLanguage.ts).
 * layoutDocumentPdf decides what is printed (pure, tested); generateDocumentPdf draws it.
 */
/** Branded documents (sent to customers and vendors) plus bills and vendor credits, printed as records (BA-08). */
export type PdfDocumentType = BrandedDocument | 'bill' | 'vendorCredit';

/** One printed row: invoice items, estimate lines or statement entries. */
export interface PdfLine { description?: string; name?: string; quantity?: number; amountCents?: number | string; /** AUD-01: a statement row's balance after it */ balanceCents?: number;
  /** J-16: a statement row's parts (statementService), printed in the statement's language in place of `description` */
  entry?: { date?: string; type?: string; reference?: string } }

/** What a document PDF prints. Any saved invoice, estimate, credit note, payment or statement fits. */
export interface PdfDocument {
  id?: string;
  /** the document's labels (`{ property: 'A' }`); a line's own labels win (documentEntityLabels), for AUP-01 branding */
  dimensions?: Record<string, string>;
  number?: string;
  date?: string;
  /** draft / void / paid … decides the watermark (Y-16) */
  status?: string;
  dueDate?: string;
  /** an estimate's last day to say yes */
  expiryDate?: string;
  /** CC-03: an estimate's letter, and the extras it offers beside its lines */
  coverLetter?: string;
  optionalLines?: PdfLine[];
  paymentTerms?: string;
  customerName?: string;
  vendorName?: string;
  contactName?: string;
  amountCents?: number;
  currency?: string;
  items?: PdfLine[];
  lines?: PdfLine[];
  transactions?: PdfLine[];
  taxAmountCents?: number;
  discountCents?: number;
  lineSumCents?: number;
  taxRate?: number;
  taxBreakdown?: Array<{ name?: string; rate?: number; taxCents?: number }>;
  pricesIncludeTax?: boolean;
  depositCents?: number;
  /** AUD-01: the period a statement covers, printed with it */
  period?: { startDate: string; endDate: string };
  /** TB-3: why a statement with a customer currency stayed in the books' currency (no rate is known) */
  currencyNote?: string;
  /** C-78: a statement for one entity prints its name; no name = the documents that carry no entity label */
  entity?: {
    name?: string; /** #1293 audit B1: printed when the entity statement leaves out payments */ accountBalanceCents?: number;
    /** what it leaves out, printed under it as "Not in this statement" (statementService.ts) */
    allocatedElsewhereCents?: number; unappliedCents?: number; mixedLabelDocuments?: number;
  };
  /** `saleReceipt` (K-03): an invoice paid on the spot, titled as a receipt */
  metadata?: { saleReceipt?: boolean; /** IL-6 */ ilAllocationNumber?: string };
  /** K-04: an estimate the customer accepted prints as a sales order, with their reference */
  orderedAt?: string;
  customerReference?: string;
  /** Y-20: the customer signed the estimate online */
  signature?: { name?: string; signedAt?: string };
}

export interface PdfWorkspace { name?: string; companyName?: string; currency?: string; timezone?: string; branding?: WorkspaceBranding;
  /** AUP-01: per-label overrides (workspace.brandingProfiles) and the label order they are looked up in */
  brandingProfiles?: BrandingProfiles; dimensions?: Array<{ id?: string }>; /** #890: the books' VAT registration is printed */ taxProfiles?: { family?: LabelFamily; books?: TaxProfile } }

export interface PdfOptions {
  /** The invoice's public payment page; printed as a QR code on invoices. */
  paymentUrl?: string;
  /** P-11: the language of the printed words; the workspace's (branding.language) when left out */
  language?: DocumentLanguage;
  /** P-12: the customer's own terms, printed in place of the workspace's */
  terms?: string;
  /** IL-2: an Israeli tax document's first print is the original, later ones are copies */
  copyMark?: 'original' | 'copy';
  /** #890 (J-6): the customer's (or vendor's) address, printed under their name */
  recipientAddress?: string;
  /**
   * H-11/H-12: the paper the document is printed on. A4 (210 × 297 mm) is the default and the only size
   * before this option existed; `letter` (8.5 × 11 in, US/Canada) is the same layout on a shorter, wider
   * page. Every measurement is read from the chosen page (`pageSize`), so columns, pagination, the footer
   * and the page count follow the paper instead of a fixed A4 constant.
   */
  paper?: PaperSize;
}

/** The printed paper: A4 (210 × 297 mm) or US Letter (8.5 × 11 in), in points. */
export type PaperSize = 'a4' | 'letter';

interface PageGeometry { width: number; height: number; margin: number; label: 'A4' | 'LETTER' }

/** A4 and US Letter in points (1 pt = 1/72 in). Letter is 51.61 pt shorter and 16.72 pt wider than A4. */
export const PAGE_SIZES: Readonly<Record<PaperSize, PageGeometry>> = {
  a4: { width: 595.28, height: 841.89, margin: 50, label: 'A4' },
  letter: { width: 612, height: 792, margin: 50, label: 'LETTER' },
};

/** The page the document prints on: the chosen paper, A4 when none is named. */
export function pageGeometry(paper: PaperSize | undefined): PageGeometry {
  return PAGE_SIZES[paper === 'letter' ? 'letter' : 'a4'];
}

export interface PdfLayout {
  title: string;
  company: { name: string; addressLines: string[] };
  meta: Array<[string, string]>;
  recipientLabel: string;
  recipient: string;
  /** #890 (J-6): the recipient's address, up to five lines */
  recipientAddressLines: string[];
  rows: Array<{ description: string; quantity: string; amount: string; balance?: string }>;
  summary: Array<{ label: string; value: string; strong?: boolean }>;
  /** a by-entity statement's "not in this statement" lines, full width under the totals */
  entityNote?: string[];
  noteHeading?: string;
  /** a statement's currency note, printed under the totals before any entity note */
  statementNote?: string;
  /** a quote's words to the customer, above the lines */
  letter?: string;
  /** EASE P-16: on an invoice still owed */
  howToPay?: { heading: string; lines: string[] };
  terms?: string;
  footer?: string;
  qrUrl?: string;
  /** #RRGGBB */
  color: string;
  /** Y-16: DRAFT, PAID or VOID across every page, so a draft or a cancelled document isn't mistaken for a live one. */
  watermark?: string;
  logo?: Buffer;
  /** P-11: the printed words (headers, page numbers, the watermark) */
  words: DocumentWords;
  /** Y-11: the page's look (Settings → Branding) */
  style: 'classic' | 'bold' | 'minimal';
  /** Y-11: whether the quantity column is printed */
  quantityColumn: boolean;
  /** AUD-01: a statement prints each row's running balance, as the screen and the JSON give it */
  balanceColumn: boolean;
  /**
   * J-16: 'rtl' lays the page out mirrored — company and logo on the right, the details on the left, the
   * description column on the right and the amounts to its left — for a statement in Hebrew. Text inside each
   * cell keeps its own order (pdfText.ts): numbers, dates and English read left to right.
   */
  direction: 'ltr' | 'rtl';
}

/** Text without control characters (tabs and new lines kept), trimmed and cut to `max`. */
const clean = (value: unknown, max = 200) => [...String(value ?? '')].map(ch => {
  const code = ch.charCodeAt(0);
  return (code < 32 && ch !== '\n' && ch !== '\t') || code === 127 ? ' ' : ch;
}).join('').trim().slice(0, max);

/** The image bytes of a valid logo, else undefined. */
function logoBytes(dataUrl?: string): Buffer | undefined {
  if (!dataUrl || !LOGO_DATA_URL.test(dataUrl)) return undefined;
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  return bytes.length > 0 && bytes.length <= MAX_LOGO_BYTES ? bytes : undefined;
}


const STAMPED: ReadonlySet<PdfDocumentType> = new Set(['invoice', 'estimate', 'creditNote', 'purchaseOrder', 'bill', 'vendorCredit']);

/** The word stamped across a document by its status (statements and receipts are never stamped). */
export function watermarkFor(type: PdfDocumentType, status: unknown): string | undefined {
  if (!STAMPED.has(type)) return undefined;
  const s = String(status || '').toLowerCase();
  if (s === 'draft') return 'DRAFT';
  if (s === 'void' || s === 'cancelled') return 'VOID';
  if (s === 'paid' && (type === 'invoice' || type === 'bill')) return 'PAID';
  return undefined;
}

/**
 * #890 (J-6): the seller's VAT numbers in force on the document's date, from the books' tax profile
 * (validFrom/validTo, so a number that ended or had not started is not printed on that document).
 */
export function sellerVatLines(workspace: PdfWorkspace | null | undefined, date: unknown): string[] {
  const books = workspace?.taxProfiles?.books;
  if (!books || !Array.isArray(books.registrations)) return [];
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : new Date().toISOString().slice(0, 10);
  return [...new Set(registrationsOn(books, 'vat', day).map(r => clean(r.number, 40)).filter(Boolean))].slice(0, 2);
}

/** #890 (J-6): a contact's saved address for the PDF, when it has one. */
export function contactAddress(contact: unknown): { recipientAddress?: string } {
  const address = (contact as { address?: unknown } | null | undefined)?.address;
  return typeof address === 'string' && address.trim() ? { recipientAddress: address } : {};
}

/** AUP-01: the branding a document prints with: its label's profile, the books' branding filling the blanks.
 * Callers pick the document language from this too, so a label's own language reaches the PDF. */
export function labelBranding(doc: PdfDocument | null | undefined, workspace: PdfWorkspace | null | undefined) {
  return brandingForLabels(workspace?.branding || {}, workspace?.brandingProfiles,
    documentEntityLabels(doc || {}),
    (workspace?.dimensions || []).map(d => String(d?.id || '')).filter(Boolean), workspace?.taxProfiles?.family);
}

/** The company a document comes from: its label's name when it has one. Without a document: the books' own. */
export const documentCompany = (doc: unknown, workspace: unknown): string =>
  companyNameOf(labelBranding(doc as PdfDocument, workspace as PdfWorkspace), workspace as PdfWorkspace);

export function layoutDocumentPdf(
  type: PdfDocumentType,
  docData: PdfDocument | null | undefined,
  workspace: PdfWorkspace | null | undefined,
  options: PdfOptions = {}
): PdfLayout {
  const doc = docData || {};
  // AUP-01: the document's label (first line's, else the document's own) picks its branding profile; the
  // books' branding fills in whatever the label leaves blank
  const branding = labelBranding(doc, workspace);
  const words = documentWords(options.language || documentLanguage(branding));
  // amounts in the document's own currency, as a code (unambiguous on paper)
  const currency = documentCurrency(doc, workspace).replace(/[^A-Z]/g, '').slice(0, 3) || booksCurrency(workspace);
  const money = (cents: number) => {
    const digits = currencyDigits(currency);
    const value = Math.abs(Math.round(cents)) / 10 ** digits;
    const text = `${currency} ${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
    return cents < 0 ? `-${text}` : text;
  };
  const totalCents = Number(doc.amountCents) || 0;

  const meta: Array<[string, string]> = [[words.number, clean(doc.number || doc.id || 'N/A', 60)], [words.date, clean(doc.date || getDateInTimezoneISO(new Date(), workspace?.timezone), 10)]];
  if ((type === 'invoice' || type === 'estimate' || type === 'bill' || type === 'purchaseOrder') && (doc.dueDate || (type === 'estimate' && doc.expiryDate))) {
    meta.push([type === 'estimate' ? words.validUntil : type === 'purchaseOrder' ? words.deliverBy : words.due, clean(doc.dueDate || doc.expiryDate, 10)]);
  }
  if (type === 'statement' && doc.period) meta.push([words.period, `${clean(doc.period.startDate, 10)} – ${clean(doc.period.endDate, 10)}`]);
  if (type === 'statement' && doc.entity) meta.push([words.entity, clean(doc.entity.name, 120) || words.noEntityLabel]);
  // #1293 audit B1: payments not applied to this entity's documents are not on it, so say what the whole account owes
  if (type === 'statement' && Number.isFinite(doc.entity?.accountBalanceCents)) meta.push([words.accountBalance, money(Number(doc.entity?.accountBalanceCents))]);
  if (type === 'invoice' && doc.paymentTerms) meta.push([words.terms, words.paymentTerms(doc.paymentTerms) || clean(doc.paymentTerms, 40)]);
  if (type === 'invoice' && doc.metadata?.ilAllocationNumber) meta.push([words.allocationNumber, clean(doc.metadata.ilAllocationNumber, 12)]);
  const salesOrder = type === 'estimate' && Boolean(doc.orderedAt);
  if (salesOrder && doc.customerReference) meta.push([words.yourReference, clean(doc.customerReference, 60)]);
  if (type === 'estimate' && doc.signature?.name) meta.push([words.signedBy, `${clean(doc.signature.name, 120)}, ${clean(doc.signature.signedAt, 10)}`]);

  // invoices keep `items`, estimates `lines`, statements `transactions`; every one is printed
  const items = doc.items || doc.lines || doc.transactions || [];
  const quantityColumn = type !== 'statement' && branding.hideQuantity !== true;
  const rows = (Array.isArray(items) && items.length > 0 ? items : [{ description: `${words.titles[type][0]}${words.titles[type].slice(1).toLowerCase()} ${clean(doc.number || '', 60)}`.trim(), quantity: 1, amountCents: totalCents }])
    .map(item => ({
      description: clean(statementEntryText(item.entry, words) || item.description || item.name || words.item, 500),
      quantity: quantityColumn ? String(item.quantity ?? 1) : '',
      amount: money(Number(item.amountCents) || 0),
      ...(typeof item.balanceCents === 'number' ? { balance: money(item.balanceCents) } : {}),
    }));
  const balanceColumn = type === 'statement' && rows.some(r => r.balance !== undefined);

  // subtotal, discount and each tax part above the total (documents saved with the tax-code forms)
  const summary: PdfLayout['summary'] = [];
  const taxCents = Number(doc.taxAmountCents) || 0;
  const discountCents = Number(doc.discountCents) || 0;
  if (taxCents > 0 || discountCents > 0) {
    if (typeof doc.lineSumCents === 'number') summary.push({ label: words.subtotal, value: money(doc.lineSumCents) });
    if (discountCents > 0) summary.push({ label: words.discount, value: money(-discountCents) });
    const parts = Array.isArray(doc.taxBreakdown) && doc.taxBreakdown.length ? doc.taxBreakdown : [{ name: words.tax, rate: doc.taxRate, taxCents }];
    for (const p of parts) {
      summary.push({ label: `${clean(p.name || words.tax, 30)}${p.rate ? ` ${p.rate}%` : ''}${doc.pricesIncludeTax ? ` ${words.included}` : ''}`, value: money(Number(p.taxCents) || 0) });
    }
  }
  summary.push({ label: type === 'statement' ? words.balance : words.total, value: money(totalCents), strong: true });
  // a deposit is a payment in advance: the total keeps its tax, the deposit lowers what is due (AF-03)
  const depositCents = type === 'invoice' ? depositAppliedCents(doc) : 0;
  if (depositCents > 0) {
    summary.push({ label: words.deposit, value: money(-depositCents) });
    summary.push({ label: words.amountDue, value: money(totalCents - depositCents), strong: true });
  }

  // a by-entity statement says what it leaves out (the whole account's balance is already in the details above)
  const entityNote: string[] = [];
  if (type === 'statement' && doc.entity) {
    const cents = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const e = doc.entity;
    if (cents(e.allocatedElsewhereCents) > 0) entityNote.push(words.entityElsewhere(money(cents(e.allocatedElsewhereCents))));
    if (cents(e.unappliedCents) > 0) entityNote.push(words.entityUnapplied(money(cents(e.unappliedCents))));
    if (cents(e.mixedLabelDocuments) > 0) entityNote.push(words.entityMixed(Math.trunc(cents(e.mixedLabelDocuments))));
  }

  // CC-03: extras still open on a quote; an order has only what the customer took
  if (type === 'estimate' && !salesOrder && Array.isArray(doc.optionalLines)) {
    for (const extra of doc.optionalLines) entityNote.push(`${clean(extra.description || words.item, 300)}${Number(extra.quantity) === 1 ? '' : ` × ${extra.quantity}`} · ${money(Number(extra.amountCents) || 0)}`);
  }

  // a sale receipt (K-03) is an invoice paid on the spot: titled as a receipt, nothing to pay
  const saleReceipt = type === 'invoice' && Boolean(doc.metadata?.saleReceipt);
  const qrWanted = type === 'invoice' && !saleReceipt && branding.showPaymentQr !== false && /^https?:\/\//.test(options.paymentUrl || '') && totalCents - depositCents > 0;
  const owed = type === 'invoice' && !saleReceipt && !['paid', 'void', 'cancelled', 'rejected'].includes(String(doc.status || '')) && totalCents - depositCents > 0;
  const pay = owed ? howToPayFor(branding, documentCurrency(doc, workspace)) : null;
  return {
    title: `${saleReceipt ? words.titles.saleReceipt : salesOrder ? words.titles.salesOrder : words.titles[type]}${options.copyMark ? ` · ${words.copyMark[options.copyMark]}` : ''}`,
    company: {
      name: clean(companyNameOf(branding, workspace) || workspace?.companyName || `${BRAND_NAME} Workspace`, 120),
      addressLines: [
        ...splitTrimmedLines(clean(branding.address, 300)).slice(0, 5),
        ...sellerVatLines(workspace, doc.date).map(n => `${words.vatNumber} ${n}`),
      ],
    },
    meta,
    recipientLabel: words.recipient[type],
    recipient: clean(doc.customerName || doc.vendorName || doc.contactName || words.client, 120),
    // the address saved on the document when it has one (what was issued), else the one passed in
    recipientAddressLines: splitTrimmedLines(clean((doc as { recipientAddress?: unknown }).recipientAddress || options.recipientAddress, 300)).slice(0, 5),
    rows,
    summary,
    ...(type === 'estimate' && doc.coverLetter ? { letter: clean(doc.coverLetter, 4000) } : {}),
    ...(entityNote.length ? { entityNote, noteHeading: type === 'estimate' ? words.optionalExtras : words.entityNoteHeading } : {}),
    ...(type === 'statement' && doc.currencyNote ? { statementNote: clean(doc.currencyNote, 500) } : {}),
    ...(pay ? { howToPay: { heading: words.howToPay(clean(doc.number, 60)), lines: [...splitTrimmedLines(clean(pay.text, 600)), ...(pay.link ? [pay.link] : [])] } } : {}),
    terms: clean(options.terms || (branding.terms as Partial<Record<PdfDocumentType, string>> | undefined)?.[type], 2000) || undefined,
    footer: clean(branding.footer, 300) || undefined,
    qrUrl: qrWanted ? options.paymentUrl : undefined,
    watermark: watermarkFor(type, doc.status),
    color: brandColor(branding.color),
    logo: logoBytes(branding.logoDataUrl),
    words,
    style: branding.style === 'bold' || branding.style === 'minimal' ? branding.style : 'classic',
    quantityColumn,
    balanceColumn,
    // J-16: statements only for now (owner question in the PR): invoices and the rest keep their layout
    direction: type === 'statement' ? words.direction : 'ltr',
  };
}

/** J-16: "2026-09-05 Invoice INV-1" in the document's language, from a statement row's parts. */
function statementEntryText(entry: PdfLine['entry'], words: DocumentWords): string {
  if (!entry?.type) return '';
  return [clean(entry.date, 10), words.statementEntry(clean(entry.type, 60)), clean(entry.reference, 60)].filter(Boolean).join(' ');
}

/** J-16: mirrors a block for a right-to-left page (pdfText.ts; shared with the report frame, C-88). */
export { placeOnPage };

const FONT_DIR = path.join(process.cwd(), 'src/server/assets/fonts');

export function fonts(): { body: string; bold: string } | null {
  const body = path.join(FONT_DIR, 'DejaVuSans.ttf');
  const bold = path.join(FONT_DIR, 'DejaVuSans-Bold.ttf');
  return fs.existsSync(body) && fs.existsSync(bold) ? { body, bold } : null;
}

export async function generateDocumentPdf(
  type: PdfDocumentType,
  docData: PdfDocument | null | undefined,
  workspace: PdfWorkspace | null | undefined,
  options: PdfOptions = {}
): Promise<Buffer> {
  const layout = layoutDocumentPdf(type, docData, workspace, options);
  const files = fonts();
  // H-11/H-12: the chosen paper decides the page box; every block below reads its width, height and right
  // margin from `PAGE`, so nothing is placed with A4 coordinates on a Letter page (or the other way round)
  const PAGE = pageGeometry(options.paper);
  const RIGHT = PAGE.width - PAGE.margin;
  // without the embedded fonts (should not happen) the built-in one prints Latin letters only
  const pdf = new PDFDocument({ size: PAGE.label, margin: PAGE.margin, bufferPages: true, font: files?.body || 'Helvetica', info: { Title: `${layout.title} ${layout.meta[0][1]}`, Author: layout.company.name } });
  if (files) { pdf.registerFont('body', files.body); pdf.registerFont('bold', files.bold); }
  const body = files ? 'body' : 'Helvetica';
  const bold = files ? 'bold' : 'Helvetica-Bold';
  const latin = (s: string) => (files ? s : s.replace(/[^\x20-\xFF]/g, '?'));
  // every block is placed as on a left-to-right page; a right-to-left layout mirrors it here (J-16)
  const text = (s: string, x: number, y: number, width: number, align: 'left' | 'right' | 'center' = 'left') => {
    const at = placeOnPage(layout.direction, x, width, align, PAGE.width);
    drawLine(pdf, latin(s), at.x, y, width, at.align);
  };
  const muted = () => pdf.fillColor('#6B7280');
  const ink = () => pdf.fillColor('#111827');
  const brand = () => pdf.fillColor(layout.color);
  const done = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });

  // --- header: logo, company and address on the left; title and document details on the right (C-88: the one
  // report frame every server PDF shares, pdfFrame.ts)
  const frameFonts = { body, bold, latin };
  let y = drawReportHeader(pdf, PAGE, frameFonts, {
    company: layout.company.name, companyLines: layout.company.addressLines, title: layout.title, meta: layout.meta,
    color: layout.color, style: layout.style, logo: layout.logo, direction: layout.direction,
  });
  // J-16 / Codex on #973 / H-11: the recipient block is measured at the size and face it is drawn in, so a
  // long name or address wraps inside the column instead of running on. (Measured in the body face on purpose:
  // the subsetted bold face has no single-byte encoding, and measuring in it returned a nonsense width, which
  // silently cut the table off.)
  const RECIPIENT_WIDTH = 400;
  pdf.font(body).fontSize(8); muted(); text(layout.recipientLabel, PAGE.margin, y, RECIPIENT_WIDTH); y += 12;
  // Each block is wrapped at the size it is drawn in: the address at the 9pt it is printed at, and the name at
  // 12pt. The name is measured in the body face (the bold face's own metrics are unusable here) at 12pt, so it
  // is measured at its real size, and with a small allowance because the bold glyphs are a little wider.
  pdf.font(body).fontSize(9);
  const addressParts = layout.recipientAddressLines.flatMap(line => wrapText(pdf, latin(line), RECIPIENT_WIDTH));
  pdf.font(body).fontSize(12);
  const nameParts = wrapText(pdf, latin(layout.recipient), RECIPIENT_WIDTH * 0.92);
  pdf.font(bold).fontSize(12); ink();
  for (const part of nameParts) { text(part, PAGE.margin, y, RECIPIENT_WIDTH); y += 16; }
  pdf.font(body).fontSize(9);
  for (const part of addressParts) { text(part, PAGE.margin, y, RECIPIENT_WIDTH); y += 12; }
  y += 10;

  // --- the lines, over as many pages as needed
  const bottom = PAGE.height - PAGE.margin - FRAME_FOOTER_SPACE;
  const descWidth = layout.balanceColumn ? 230 : 300;
  // a statement's amount moves left to make room for the balance after each row
  const amountX = layout.balanceColumn ? 290 : 420;
  const amountWidth = layout.balanceColumn ? 120 : RIGHT - 428;
  const tableHeader = () => {
    // Y-11: "minimal" has no coloured fill, only a thin line under the headings
    if (layout.style === 'minimal') {
      pdf.moveTo(PAGE.margin, y + 20).lineTo(RIGHT, y + 20).lineWidth(0.8).strokeColor('#111827').stroke();
      pdf.font(bold).fontSize(9); ink();
    } else {
      pdf.rect(PAGE.margin, y, RIGHT - PAGE.margin, 20).fill(layout.color);
      pdf.font(bold).fontSize(9).fillColor('#FFFFFF');
    }
    text(layout.words.description, PAGE.margin + 8, y + 6, descWidth);
    if (layout.quantityColumn) text(layout.words.quantity, 360, y + 6, 50, 'right');
    text(layout.words.amount, amountX, y + 6, amountWidth, 'right');
    if (layout.balanceColumn) text(layout.words.balance, 420, y + 6, RIGHT - 428, 'right');
    y += 26;
  };
  const newPage = () => { pdf.addPage(); y = PAGE.margin; };
  if (layout.letter) {
    pdf.font(body).fontSize(10); ink();
    for (const line of wrapText(pdf, latin(layout.letter), RIGHT - PAGE.margin)) {
      if (y + 13 > bottom) { newPage(); pdf.font(body).fontSize(10); ink(); }
      text(line, PAGE.margin, y, RIGHT - PAGE.margin); y += 13;
    }
    y += 10;
    if (y + 46 > bottom) newPage();
  }
  tableHeader();
  pdf.font(body).fontSize(10);
  for (const row of layout.rows) {
    pdf.font(body).fontSize(10);
    const lines = wrapText(pdf, latin(row.description), descWidth);
    const height = lines.length * 13 + 6;
    if (y + height > bottom) { newPage(); tableHeader(); pdf.font(body).fontSize(10); }
    ink();
    lines.forEach((line, i) => text(line, PAGE.margin + 8, y + i * 13, descWidth));
    if (row.quantity) text(row.quantity, 360, y, 50, 'right');
    text(row.amount, amountX, y, amountWidth, 'right');
    if (row.balance) text(row.balance, 420, y, RIGHT - 428, 'right');
    y += height;
    pdf.moveTo(PAGE.margin, y - 3).lineTo(RIGHT, y - 3).lineWidth(0.5).strokeColor('#E5E7EB').stroke();
  }

  // --- totals on the right, the payment QR code beside them
  const summaryHeight = layout.summary.length * 18 + 10;
  const qrSize = 84;
  const blockHeight = Math.max(summaryHeight, layout.qrUrl ? qrSize + 18 : 0);
  if (y + blockHeight > bottom) newPage();
  const blockTop = y + 8;
  y = blockTop;
  for (const line of layout.summary) {
    pdf.font(line.strong ? bold : body).fontSize(line.strong ? 11 : 10);
    if (line.strong) brand(); else ink();
    text(line.label, 330, y, 110);
    text(line.value, 440, y, RIGHT - 440, 'right');
    y += 18;
  }
  if (layout.qrUrl) {
    const qr = QRCode.create(layout.qrUrl, { errorCorrectionLevel: 'M' });
    const cells = qr.modules.size;
    const cell = qrSize / cells;
    pdf.fillColor('#000000');
    for (let r = 0; r < cells; r++) {
      for (let c = 0; c < cells; c++) {
        if (qr.modules.get(r, c)) pdf.rect(placeOnPage(layout.direction, PAGE.margin, qrSize, 'left', PAGE.width).x + c * cell, blockTop + r * cell, cell, cell).fill();
      }
    }
    pdf.font(body).fontSize(8); muted();
    text(layout.words.scanToPay, PAGE.margin, blockTop + qrSize + 4, 160);
  }
  y = blockTop + blockHeight + 10;

  // --- a statement's currency note: why it stayed in the books' currency
  if (layout.statementNote) {
    pdf.font(body).fontSize(9);
    const lines = wrapText(pdf, latin(layout.statementNote), RIGHT - PAGE.margin);
    if (y + 12 + lines.length * 12 > bottom) newPage();
    pdf.font(body).fontSize(9); muted();
    for (const line of lines) {
      if (y + 12 > bottom) { newPage(); pdf.font(body).fontSize(9); muted(); }
      text(line, PAGE.margin, y, RIGHT - PAGE.margin); y += 12;
    }
    y += 8;
  }

  // --- what a by-entity statement leaves out, full width, before the terms
  if (layout.entityNote?.length) {
    pdf.font(body).fontSize(9);
    const lines = layout.entityNote.flatMap(line => wrapText(pdf, latin(line), RIGHT - PAGE.margin));
    if (y + 26 > bottom) newPage();
    pdf.font(bold).fontSize(9); ink(); text(layout.noteHeading || layout.words.entityNoteHeading, PAGE.margin, y, 260); y += 14;
    pdf.font(body).fontSize(9); ink();
    for (const line of lines) {
      if (y + 12 > bottom) { newPage(); pdf.font(body).fontSize(9); ink(); }
      text(line, PAGE.margin, y, RIGHT - PAGE.margin); y += 12;
    }
    y += 8;
  }

  // --- how to pay
  if (layout.howToPay) {
    pdf.font(body).fontSize(10);
    const lines = layout.howToPay.lines.flatMap(line => wrapText(pdf, latin(line), RIGHT - PAGE.margin));
    // account numbers are not cut in two by a page's end
    if (y + 16 + Math.min(lines.length, 20) * 13 > bottom) newPage();
    pdf.font(bold).fontSize(10); ink(); text(layout.howToPay.heading, PAGE.margin, y, RIGHT - PAGE.margin); y += 16;
    pdf.font(body).fontSize(10);
    for (const line of lines) {
      if (y + 13 > bottom) { newPage(); pdf.font(body).fontSize(10); ink(); }
      text(line, PAGE.margin, y, RIGHT - PAGE.margin); y += 13;
    }
    y += 10;
  }

  // --- terms
  if (layout.terms) {
    pdf.font(body).fontSize(9);
    const lines = wrapText(pdf, latin(layout.terms), RIGHT - PAGE.margin);
    if (y + 26 > bottom) newPage();
    pdf.font(bold).fontSize(9); ink(); text(layout.words.termsHeading, PAGE.margin, y, 200); y += 14;
    pdf.font(body).fontSize(9); muted();
    for (const line of lines) {
      if (y + 12 > bottom) { newPage(); pdf.font(body).fontSize(9); muted(); }
      text(line, PAGE.margin, y, RIGHT - PAGE.margin); y += 12;
    }
  }

  // --- footer and page numbers on every page (C-88: the shared frame), the watermark across each
  drawReportFooters(pdf, PAGE, frameFonts, { footer: layout.footer, page: layout.words.page, direction: layout.direction }, () => {
    if (!layout.watermark) return;
    pdf.save();
    pdf.rotate(-30, { origin: [PAGE.width / 2, PAGE.height / 2] });
    pdf.font(bold).fontSize(110).fillColor(layout.watermark === 'PAID' ? '#047857' : '#B91C1C').fillOpacity(0.1);
    pdf.text(latin(layout.words.watermark[layout.watermark as 'DRAFT' | 'VOID' | 'PAID'] || layout.watermark), 0, PAGE.height / 2 - 60, { width: PAGE.width, align: 'center', lineBreak: false });
    pdf.restore();
  });
  pdf.end();
  return done;
}
