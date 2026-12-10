import type PDFDocument from 'pdfkit';
import { drawLine, placeOnPage, wrapText } from './pdfText';

/**
 * C-88 (⚠️ AI #1 lane — strong review): one header and one footer for every report PDF the server prints.
 *
 * The document PDFs (invoice, estimate, credit note, receipt, purchase order, bill, vendor credit and the
 * customer/vendor statement — pdfService.ts), the delivery note (deliveryNotePdf.ts) and the payslip
 * (payslipPdf.ts) all draw their top and their foot through these two functions, so every one of them has:
 *   - the header: the company (and its address lines) on the left, the title and the document's details on the
 *     right, then a rule — the logo and the brand colour band where the document has them (Y-11, Y-12);
 *   - the footer on every page: the footer text on the left, "Page x of y" on the right, and — on a PDF that
 *     prints tax figures — its capability line above them (C-55, src/lib/tax/capability.ts).
 * A right-to-left page (J-16, a Hebrew statement) is the same frame mirrored: the company on the right, the page
 * number on the left; the words inside each block keep their own order (pdfText.ts).
 *
 * Not framed, on purpose: the cheque (chequePdf.ts) prints at fixed positions on pre-printed cheque stock with no
 * margin, so a header or a footer would print across the cheque itself. `c88-pdf-frame.test.ts` pins this list.
 */

type Doc = InstanceType<typeof PDFDocument>;

/** The page a frame is drawn on, in points. */
export interface FramePage { width: number; height: number; margin: number }

/** The faces registered on the document and the fallback for text the built-in face cannot print. */
export interface FrameFonts { body: string; bold: string; latin: (s: string) => string }

export interface ReportHeader {
  company: string;
  /** address and registration lines under the company (at most what fits) */
  companyLines?: string[];
  title: string;
  /** label/value pairs printed under the title, one per line */
  meta: Array<[string, string]>;
  /** #RRGGBB: the title and the rule */
  color: string;
  /** Y-11: `bold` puts the header on a band of `color` in white; `minimal` keeps the title in ink and a thin grey rule */
  style?: 'classic' | 'bold' | 'minimal';
  logo?: Buffer;
  direction?: 'ltr' | 'rtl';
}

export interface ReportFooter {
  footer?: string;
  /** C-55: the honest capability of the tax figures on this PDF ("Calculation only — …"), on every page */
  capability?: string;
  page: (n: number, of: number) => string;
  direction?: 'ltr' | 'rtl';
}

/** The space kept free at the foot of each page for the footer (the content stops above it). */
export const FRAME_FOOTER_SPACE = 36;

export const FRAME_INK = '#111827';
export const FRAME_MUTED = '#6B7280';

/** A text drawer for this page and direction: every block is placed as on a left-to-right page and mirrored here. */
export function frameText(pdf: Doc, page: FramePage, fonts: FrameFonts, direction: 'ltr' | 'rtl' = 'ltr') {
  return (s: string, x: number, y: number, width: number, align: 'left' | 'right' | 'center' = 'left') => {
    const at = placeOnPage(direction, x, width, align, page.width);
    drawLine(pdf, fonts.latin(s), at.x, y, width, at.align);
  };
}

/**
 * The header: logo, company and address on the left; title and details on the right; a rule under both.
 * Returns where the content starts below it.
 */
export function drawReportHeader(pdf: Doc, page: FramePage, fonts: FrameFonts, header: ReportHeader): number {
  const direction = header.direction || 'ltr';
  const text = frameText(pdf, page, fonts, direction);
  const RIGHT = page.width - page.margin;
  const companyLines = header.companyLines || [];
  const ink = () => pdf.fillColor(FRAME_INK);
  const muted = () => pdf.fillColor(FRAME_MUTED);
  const brand = () => pdf.fillColor(header.color);
  // (Y-11: "bold" puts it on a band of the brand colour across the top, in white)
  const banded = header.style === 'bold';
  pdf.font(fonts.bold).fontSize(16);
  const nameLines = wrapText(pdf, fonts.latin(header.company), 260);
  // S3 (AI #1 audit of #1293): each detail line is wrapped to the right-hand column, so a long "To:" line or legal
  // name never runs left over the company name (nor, mirrored, right over it on a Hebrew page)
  const metaWidth = RIGHT - 320;
  pdf.font(fonts.body).fontSize(9);
  const metaLines = header.meta.flatMap(([label, value]) => wrapText(pdf, fonts.latin(`${label}: ${value}`), metaWidth));
  const headerBottom = Math.max(40 + (header.logo ? 68 : 0) + nameLines.length * 20 + companyLines.length * 12, 40 + 28 + metaLines.length * 13);
  if (banded) pdf.rect(0, 0, page.width, headerBottom + 10).fill(header.color);
  const onBand = (fallback: () => unknown) => (banded ? pdf.fillColor('#FFFFFF') : fallback());
  let left = 40;
  if (header.logo) {
    const at = placeOnPage(direction, page.margin, 150, 'left', page.width);
    try { pdf.image(header.logo, at.x, left, { fit: [150, 60], ...(at.align === 'right' ? { align: 'right' as const } : {}) }); left += 68; } catch { /* unreadable image: no logo */ }
  }
  pdf.font(fonts.bold).fontSize(16); onBand(ink);
  for (const line of nameLines) { text(line, page.margin, left, 260); left += 20; }
  pdf.font(fonts.body).fontSize(9); onBand(muted);
  for (const line of companyLines) { text(line, page.margin, left, 260); left += 12; }

  let right = 40;
  pdf.font(fonts.bold).fontSize(20); onBand(header.style === 'minimal' ? ink : brand);
  text(header.title, 320, right, RIGHT - 320, 'right'); right += 28;
  pdf.font(fonts.body).fontSize(9); onBand(ink);
  for (const line of metaLines) { text(line, 320, right, metaWidth, 'right'); right += 13; }

  let y = Math.max(left, right) + 12;
  if (banded) y += 8;
  else pdf.moveTo(page.margin, y).lineTo(RIGHT, y).lineWidth(1).strokeColor(header.style === 'minimal' ? '#D1D5DB' : header.color).stroke();
  return y + 12;
}

/**
 * The footer on every page: the capability line (C-55) when there is one, the footer text, "Page x of y". The
 * document must be created with `bufferPages: true`. `eachPage` runs on each page after its footer (the
 * document PDFs stamp their watermark there).
 */
export function drawReportFooters(pdf: Doc, page: FramePage, fonts: FrameFonts, footer: ReportFooter, eachPage?: () => void): void {
  const text = frameText(pdf, page, fonts, footer.direction || 'ltr');
  const RIGHT = page.width - page.margin;
  const range = pdf.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    pdf.switchToPage(i);
    pdf.page.margins.bottom = 0;
    const fy = page.height - page.margin + 10;
    pdf.font(fonts.body).fontSize(8).fillColor(FRAME_MUTED);
    if (footer.capability) text(footer.capability, page.margin, fy - 12, RIGHT - page.margin);
    if (footer.footer) text(footer.footer, page.margin, fy, 380);
    text(footer.page(i - range.start + 1, range.count), RIGHT - 100, fy, 100, 'right');
    eachPage?.();
  }
}
