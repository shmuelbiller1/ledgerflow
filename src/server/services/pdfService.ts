import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { getDateInTimezoneISO } from '../../lib/calendarDate';
import { depositAppliedCents } from '../../lib/documentMath';
import { brandColor, LOGO_DATA_URL, MAX_LOGO_BYTES } from '../../lib/branding';
import type { BrandedDocument, WorkspaceBranding } from '../../lib/branding';
import { brandingForLabels, type BrandingProfiles } from '../../lib/entityBranding';
import { documentEntityLabels } from '../../lib/tax/ilVatReturn';
import { drawLine, placeOnPage, wrapText } from './pdfText';
import { FRAME_FOOTER_SPACE, drawReportFooters, drawReportHeader } from './pdfFrame';
import { DOCUMENT_WORDS, type DocumentLanguage, type DocumentWords } from '../../lib/documentLanguage';
import { splitTrimmedLines } from '../../lib/textShape';
import { registrationsOn, type TaxProfile } from '../../lib/tax/profile';
import { currencyDigits } from '../../lib/currencyMinorUnits';

import { BRAND_NAME } from '../../config/brand';
export type PdfDocumentType = BrandedDocument | 'bill' | 'vendorCredit';

export interface PdfLine { description?: string; name?: string; quantity?: number; amountCents?: number | string; balanceCents?: number;
  entry?: { date?: string; type?: string; reference?: string } }

export interface PdfDocument {
  id?: string;
  dimensions?: Record<string, string>;
  number?: string;
  date?: string;
  status?: string;
  dueDate?: string;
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
  period?: { startDate: string; endDate: string };
  entity?: {
    name?: string; accountBalanceCents?: number;
    allocatedElsewhereCents?: number; unappliedCents?: number; mixedLabelDocuments?: number;
  };
  metadata?: { saleReceipt?: boolean; ilAllocationNumber?: string };
  orderedAt?: string;
  customerReference?: string;
  signature?: { name?: string; signedAt?: string };
}

export interface PdfWorkspace { name?: string; companyName?: string; currency?: string; timezone?: string; branding?: WorkspaceBranding;
  brandingProfiles?: BrandingProfiles; dimensions?: Array<{ id?: string }>; taxProfiles?: { books?: TaxProfile } }

export interface PdfOptions {
  paymentUrl?: string;
  language?: DocumentLanguage;
  terms?: string;
  copyMark?: 'original' | 'copy';
  recipientAddress?: string;
  paper?: PaperSize;
}

export type PaperSize = 'a4' | 'letter';

interface PageGeometry { width: number; height: number; margin: number; label: 'A4' | 'LETTER' }

export const PAGE_SIZES: Readonly<Record<PaperSize, PageGeometry>> = {
  a4: { width: 595.28, height: 841.89, margin: 50, label: 'A4' },
  letter: { width: 612, height: 792, margin: 50, label: 'LETTER' },
};

export function pageGeometry(paper: PaperSize | undefined): PageGeometry {
  return PAGE_SIZES[paper === 'letter' ? 'letter' : 'a4'];
}

export interface PdfLayout {
  title: string;
  company: { name: string; addressLines: string[] };
  meta: Array<[string, string]>;
  recipientLabel: string;
  recipient: string;
  recipientAddressLines: string[];
  rows: Array<{ description: string; quantity: string; amount: string; balance?: string }>;
  summary: Array<{ label: string; value: string; strong?: boolean }>;
  entityNote?: string[];
  terms?: string;
  footer?: string;
  qrUrl?: string;
  color: string;
  watermark?: string;
  logo?: Buffer;
  words: DocumentWords;
  style: 'classic' | 'bold' | 'minimal';
  quantityColumn: boolean;
  balanceColumn: boolean;
  direction: 'ltr' | 'rtl';
}

const clean = (value: unknown, max = 200) => [...String(value ?? '')].map(ch => {
  const code = ch.charCodeAt(0);
  return (code < 32 && ch !== '\n' && ch !== '\t') || code === 127 ? ' ' : ch;
}).join('').trim().slice(0, max);

function logoBytes(dataUrl?: string): Buffer | undefined {
  if (!dataUrl || !LOGO_DATA_URL.test(dataUrl)) return undefined;
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  return bytes.length > 0 && bytes.length <= MAX_LOGO_BYTES ? bytes : undefined;
}


const STAMPED: ReadonlySet<PdfDocumentType> = new Set(['invoice', 'estimate', 'creditNote', 'purchaseOrder', 'bill', 'vendorCredit']);

export function watermarkFor(type: PdfDocumentType, status: unknown): string | undefined {
  if (!STAMPED.has(type)) return undefined;
  const s = String(status || '').toLowerCase();
  if (s === 'draft') return 'DRAFT';
  if (s === 'void' || s === 'cancelled') return 'VOID';
  if (s === 'paid' && (type === 'invoice' || type === 'bill')) return 'PAID';
  return undefined;
}

export function sellerVatLines(workspace: PdfWorkspace | null | undefined, date: unknown): string[] {
  const books = workspace?.taxProfiles?.books;
  if (!books || !Array.isArray(books.registrations)) return [];
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : new Date().toISOString().slice(0, 10);
  return [...new Set(registrationsOn(books, 'vat', day).map(r => clean(r.number, 40)).filter(Boolean))].slice(0, 2);
}

export function contactAddress(contact: unknown): { recipientAddress?: string } {
  const address = (contact as { address?: unknown } | null | undefined)?.address;
  return typeof address === 'string' && address.trim() ? { recipientAddress: address } : {};
}

export function labelBranding(doc: PdfDocument | null | undefined, workspace: PdfWorkspace | null | undefined) {
  return brandingForLabels(workspace?.branding || {}, workspace?.brandingProfiles,
    documentEntityLabels(doc || {}),
    (workspace?.dimensions || []).map(d => String(d?.id || '')).filter(Boolean));
}

export function layoutDocumentPdf(
  type: PdfDocumentType,
  docData: PdfDocument | null | undefined,
  workspace: PdfWorkspace | null | undefined,
  options: PdfOptions = {}
): PdfLayout {
  const doc = docData || {};
  const branding = labelBranding(doc, workspace);
  const words = DOCUMENT_WORDS[options.language || (branding.language === 'he' ? 'he' : 'en')];
  const currency = String(doc.currency || workspace?.currency || 'USD').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || 'USD';
  const money = (cents: number) => {
    const digits = currencyDigits(currency);
    const value = Math.abs(Math.round(cents)) / 10 ** digits;
    const text = `${currency} ${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
    return cents < 0 ? `-${text}` : text;
  };
  const totalCents = Number(doc.amountCents) || 0;

  const meta: Array<[string, string]> = [[words.number, clean(doc.number || doc.id || 'N/A', 60)], [words.date, clean(doc.date || getDateInTimezoneISO(new Date(), workspace?.timezone), 10)]];
  if ((type === 'invoice' || type === 'estimate' || type === 'bill' || type === 'purchaseOrder') && doc.dueDate) {
    meta.push([type === 'estimate' ? words.validUntil : type === 'purchaseOrder' ? words.deliverBy : words.due, clean(doc.dueDate, 10)]);
  }
  if (type === 'statement' && doc.period) meta.push([words.period, `${clean(doc.period.startDate, 10)} – ${clean(doc.period.endDate, 10)}`]);
  if (type === 'statement' && doc.entity) meta.push([words.entity, clean(doc.entity.name, 120) || words.noEntityLabel]);
  if (type === 'statement' && Number.isFinite(doc.entity?.accountBalanceCents)) meta.push([words.accountBalance, money(Number(doc.entity?.accountBalanceCents))]);
  if (type === 'invoice' && doc.paymentTerms) meta.push([words.terms, words.paymentTerms(doc.paymentTerms) || clean(doc.paymentTerms, 40)]);
  if (type === 'invoice' && doc.metadata?.ilAllocationNumber) meta.push([words.allocationNumber, clean(doc.metadata.ilAllocationNumber, 12)]);
  const salesOrder = type === 'estimate' && Boolean(doc.orderedAt);
  if (salesOrder && doc.customerReference) meta.push([words.yourReference, clean(doc.customerReference, 60)]);
  if (type === 'estimate' && doc.signature?.name) meta.push([words.signedBy, `${clean(doc.signature.name, 120)}, ${clean(doc.signature.signedAt, 10)}`]);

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
  const depositCents = type === 'invoice' ? depositAppliedCents(doc) : 0;
  if (depositCents > 0) {
    summary.push({ label: words.deposit, value: money(-depositCents) });
    summary.push({ label: words.amountDue, value: money(totalCents - depositCents), strong: true });
  }

  const entityNote: string[] = [];
  if (type === 'statement' && doc.entity) {
    const cents = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const e = doc.entity;
    if (cents(e.allocatedElsewhereCents) > 0) entityNote.push(words.entityElsewhere(money(cents(e.allocatedElsewhereCents))));
    if (cents(e.unappliedCents) > 0) entityNote.push(words.entityUnapplied(money(cents(e.unappliedCents))));
    if (cents(e.mixedLabelDocuments) > 0) entityNote.push(words.entityMixed(Math.trunc(cents(e.mixedLabelDocuments))));
  }

  const saleReceipt = type === 'invoice' && Boolean(doc.metadata?.saleReceipt);
  const qrWanted = type === 'invoice' && !saleReceipt && branding.showPaymentQr !== false && /^https?:\/\//.test(options.paymentUrl || '') && totalCents - depositCents > 0;
  return {
    title: `${saleReceipt ? words.titles.saleReceipt : salesOrder ? words.titles.salesOrder : words.titles[type]}${options.copyMark ? ` · ${words.copyMark[options.copyMark]}` : ''}`,
    company: {
      name: clean(workspace?.name || workspace?.companyName || `${BRAND_NAME} Workspace`, 120),
      addressLines: [
        ...splitTrimmedLines(clean(branding.address, 300)).slice(0, 5),
        ...sellerVatLines(workspace, doc.date).map(n => `${words.vatNumber} ${n}`),
      ],
    },
    meta,
    recipientLabel: words.recipient[type],
    recipient: clean(doc.customerName || doc.vendorName || doc.contactName || words.client, 120),
    recipientAddressLines: splitTrimmedLines(clean((doc as { recipientAddress?: unknown }).recipientAddress || options.recipientAddress, 300)).slice(0, 5),
    rows,
    summary,
    ...(entityNote.length ? { entityNote } : {}),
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
    direction: type === 'statement' ? words.direction : 'ltr',
  };
}

function statementEntryText(entry: PdfLine['entry'], words: DocumentWords): string {
  if (!entry?.type) return '';
  return [clean(entry.date, 10), words.statementEntry(clean(entry.type, 60)), clean(entry.reference, 60)].filter(Boolean).join(' ');
}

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
  const PAGE = pageGeometry(options.paper);
  const RIGHT = PAGE.width - PAGE.margin;
  const pdf = new PDFDocument({ size: PAGE.label, margin: PAGE.margin, bufferPages: true, font: files?.body || 'Helvetica', info: { Title: `${layout.title} ${layout.meta[0][1]}`, Author: layout.company.name } });
  if (files) { pdf.registerFont('body', files.body); pdf.registerFont('bold', files.bold); }
  const body = files ? 'body' : 'Helvetica';
  const bold = files ? 'bold' : 'Helvetica-Bold';
  const latin = (s: string) => (files ? s : s.replace(/[^\x20-\xFF]/g, '?'));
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

  const frameFonts = { body, bold, latin };
  let y = drawReportHeader(pdf, PAGE, frameFonts, {
    company: layout.company.name, companyLines: layout.company.addressLines, title: layout.title, meta: layout.meta,
    color: layout.color, style: layout.style, logo: layout.logo, direction: layout.direction,
  });
  const RECIPIENT_WIDTH = 400;
  pdf.font(body).fontSize(8); muted(); text(layout.recipientLabel, PAGE.margin, y, RECIPIENT_WIDTH); y += 12;
  pdf.font(body).fontSize(9);
  const addressParts = layout.recipientAddressLines.flatMap(line => wrapText(pdf, latin(line), RECIPIENT_WIDTH));
  pdf.font(body).fontSize(12);
  const nameParts = wrapText(pdf, latin(layout.recipient), RECIPIENT_WIDTH * 0.92);
  pdf.font(bold).fontSize(12); ink();
  for (const part of nameParts) { text(part, PAGE.margin, y, RECIPIENT_WIDTH); y += 16; }
  pdf.font(body).fontSize(9);
  for (const part of addressParts) { text(part, PAGE.margin, y, RECIPIENT_WIDTH); y += 12; }
  y += 10;

  const bottom = PAGE.height - PAGE.margin - FRAME_FOOTER_SPACE;
  const descWidth = layout.balanceColumn ? 230 : 300;
  const amountX = layout.balanceColumn ? 290 : 420;
  const amountWidth = layout.balanceColumn ? 120 : RIGHT - 428;
  const tableHeader = () => {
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

  if (layout.entityNote?.length) {
    pdf.font(body).fontSize(9);
    const lines = layout.entityNote.flatMap(line => wrapText(pdf, latin(line), RIGHT - PAGE.margin));
    if (y + 26 > bottom) newPage();
    pdf.font(bold).fontSize(9); ink(); text(layout.words.entityNoteHeading, PAGE.margin, y, 260); y += 14;
    pdf.font(body).fontSize(9); ink();
    for (const line of lines) {
      if (y + 12 > bottom) { newPage(); pdf.font(body).fontSize(9); ink(); }
      text(line, PAGE.margin, y, RIGHT - PAGE.margin); y += 12;
    }
    y += 8;
  }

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
