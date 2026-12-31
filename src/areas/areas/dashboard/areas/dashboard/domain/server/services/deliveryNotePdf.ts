import PDFDocument from 'pdfkit';
import { fonts } from './pdfService';
import { FRAME_FOOTER_SPACE, FRAME_INK, drawReportFooters, drawReportHeader, frameText } from './pdfFrame';
import { orderDeliveries } from '../../lib/deliveries';
import type { Estimate, Transaction } from '../../types';

/**
 * The delivery note (M-12, BF-08): what left on one delivery of an order, to go with the goods:
 * the company, the customer, the order and its customer reference, the date, each item and how
 * many, and a line to sign on receipt. No prices (it travels with the goods). Laid out first
 * (`layoutDeliveryNote`, tested), then drawn; only what the delivery's entries kept is shown.
 */
export interface DeliveryNoteLayout {
  company: string;
  customer: string;
  order: string;
  customerReference: string;
  date: string;
  number: string;
  rows: Array<{ item: string; quantity: string }>;
}

/** A4 with the delivery note's 54 pt margin. */
const DELIVERY_NOTE_PAGE = { width: 595.28, height: 841.89, margin: 54 };

const clean = (value: unknown, max = 120) => [...String(value ?? '')].map(ch => { const code = ch.charCodeAt(0); return code < 32 || code === 127 ? ' ' : ch; }).join('').trim().slice(0, max);

/** null when the delivery is not on the order (or was undone). */
export function layoutDeliveryNote(order: Estimate, entries: Transaction[], deliveryId: string, workspace: { name?: string }): DeliveryNoteLayout | null {
  const delivery = orderDeliveries(entries, order.id).find(d => d.deliveryId === deliveryId);
  if (!delivery) return null;
  const lines = order.lines || [];
  return {
    company: clean(workspace.name || ''),
    customer: clean((order as Estimate & { customerName?: string }).customerName || ''),
    order: clean(order.number || order.id, 60),
    customerReference: clean((order as Estimate & { customerReference?: string }).customerReference || '', 60),
    date: clean(delivery.date, 10),
    number: clean(deliveryId.replace(/^dlv_/, '').slice(0, 8).toUpperCase(), 20),
    rows: delivery.lines.sort((a, b) => a.position - b.position).map(l => ({ item: clean(lines[l.position]?.description || 'Item', 200), quantity: String(l.quantity) })),
  };
}

export async function generateDeliveryNotePdf(layout: DeliveryNoteLayout): Promise<Buffer> {
  const files = fonts();
  // C-88: the shared report frame (pdfFrame.ts) needs the pages kept, so "Page x of y" is known on each
  const pdf = new PDFDocument({ size: 'A4', margin: 54, bufferPages: true, font: files?.body || 'Helvetica', info: { Title: `Delivery note ${layout.number}`, Author: layout.company } });
  if (files) { pdf.registerFont('body', files.body); pdf.registerFont('bold', files.bold); }
  const body = files ? 'body' : 'Helvetica';
  const bold = files ? 'bold' : 'Helvetica-Bold';
  const latin = (s: string) => (files ? s : s.replace(/[^\x20-\xFF]/g, '?'));
  const frameFonts = { body, bold, latin };
  const page = DELIVERY_NOTE_PAGE;
  const text = frameText(pdf, page, frameFonts);
  const done = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });
  const left = page.margin;
  const right = page.width - page.margin;
  const bottom = page.height - page.margin - FRAME_FOOTER_SPACE;
  // C-88: the same header as every report PDF — the company on the left, "Delivery note" and its details on the right
  const meta: Array<[string, string]> = [['To', layout.customer], ['Order', layout.order], ...(layout.customerReference ? [['Your reference', layout.customerReference] as [string, string]] : []), ['Date', layout.date], ['Note', layout.number]];
  let y = drawReportHeader(pdf, page, frameFonts, { company: layout.company, title: 'Delivery note', meta, color: FRAME_INK, style: 'minimal' });
  const tableHeader = () => {
    pdf.font(bold).fontSize(10).fillColor('#111827');
    text('Item', left, y, 380);
    text('Quantity', 440, y, right - 440, 'right');
    y += 18;
    pdf.font(body);
  };
  tableHeader();
  for (const row of layout.rows) {
    if (y + 16 > bottom) { pdf.addPage(); y = page.margin; tableHeader(); }
    text(row.item, left, y, 380);
    text(row.quantity, 440, y, right - 440, 'right');
    y += 16;
  }
  // the signature block stays together, above the footer
  if (y + 40 + 34 > bottom) { pdf.addPage(); y = page.margin; }
  y = Math.max(y + 40, Math.min(680, bottom - 40));
  pdf.fontSize(10).fillColor('#374151');
  text('Received in good order by (name, signature, date):', left, y, right - left);
  pdf.moveTo(left, y + 34).lineTo(right, y + 34).lineWidth(0.5).strokeColor('#9CA3AF').stroke();
  drawReportFooters(pdf, page, frameFonts, { page: (n, of) => `Page ${n} of ${of}` });
  pdf.end();
  return done;
}
