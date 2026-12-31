import { booksCurrency } from '../../../lib/bookCurrency';
import PDFDocument from 'pdfkit';
import { currencyDigits } from '../../../lib/currencyMinorUnits';
import { fonts } from '../../../server/services/pdfService';
import { FRAME_FOOTER_SPACE, FRAME_INK, drawReportFooters, drawReportHeader, frameText } from '../../../server/services/pdfFrame';
import { taxCapabilityPdfLine } from '../../../lib/tax/capability';
import { yearToDate, type PayRunEmployeeLine } from '../domain/payRunPosting';

import { BRAND_NAME } from '../../../config/brand';
/**
 * Payslips (U-01): one employee's pay for one posted pay run, as a PDF: gross pay, pre-tax
 * deductions, each kind of tax withheld, garnishments and after-tax deductions (U-05, U-06, each by
 * name), net pay, and the year to date up to and including this run.
 * Laid out first (`layoutPayslip`, tested), then drawn. Only what the run kept is shown; nothing is
 * worked out again, so a later change to the employee's salary does not change an old payslip.
 */
export interface PayslipLayout {
  company: string;
  employee: string;
  payDate: string;
  rows: Array<{ label: string; amount: string; strong?: boolean }>;
  ytd: Array<{ label: string; amount: string }>;
  note: string;
  /** C-55: the honest level of its tax figures (src/lib/tax/capability.ts), printed in the footer of every page */
  capability: string;
}

/** US Letter, as payslips have always printed, with their 54 pt margin. */
const PAYSLIP_PAGE = { width: 612, height: 792, margin: 54 };

const money = (cents: number, currency: string) => {
  const digits = currencyDigits(currency);
  const value = (Math.round(cents) || 0) / 10 ** digits;
  return `${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${currency}`;
};
const clean = (value: unknown, max = 120) => [...String(value ?? '')].map(ch => { const code = ch.charCodeAt(0); return code < 32 || code === 127 ? ' ' : ch; }).join('').trim().slice(0, max);

export function layoutPayslip(
  run: { date: string },
  line: PayRunEmployeeLine,
  runsOfYear: Array<{ date: string; status: string; employees?: PayRunEmployeeLine[] }>,
  workspace: { name?: string; currency?: string },
): PayslipLayout {
  const currency = clean(booksCurrency(workspace), 3).toUpperCase();
  const m = (cents: number) => money(cents, currency);
  const rows: PayslipLayout['rows'] = [{ label: 'Gross pay', amount: m(line.grossCents), strong: true }];
  const named = line.deductions || [];
  const deduct = (kind: string) => { for (const d of named.filter(x => x.kind === kind)) rows.push({ label: kind === 'garnishment' ? `${clean(d.name, 60)} (garnishment)` : clean(d.name, 60), amount: `−${m(d.cents)}` }); };
  if (named.length) deduct('pre_tax');
  else if (line.deductionsCents) rows.push({ label: 'Pre-tax deductions (retirement, health)', amount: `−${m(line.deductionsCents)}` });
  const t = line.taxes;
  if (t) {
    for (const [label, cents] of [['Federal income tax', t.federalCents], ['State income tax', t.stateCents], ['Local income tax', t.localCents], ['Social Security', t.socialSecurityCents], ['Medicare', t.medicareCents]] as const) {
      if (cents) rows.push({ label, amount: `−${m(cents)}` });
    }
  } else if (line.withheldCents) {
    rows.push({ label: 'Taxes withheld', amount: `−${m(line.withheldCents)}` });
  }
  deduct('garnishment');
  deduct('post_tax');
  rows.push({ label: 'Net pay', amount: m(line.netCents), strong: true });
  const year = run.date.slice(0, 4);
  const upTo = runsOfYear.filter(r => r.date <= run.date);
  const total = yearToDate(upTo, year).get(line.employeeId);
  return {
    company: clean(workspace.name || ''),
    employee: clean(line.name),
    payDate: clean(run.date, 10),
    rows,
    ytd: total ? [
      { label: `Gross pay in ${year}`, amount: m(total.grossCents) },
      { label: 'Taxes withheld', amount: m(total.withheldCents) },
      { label: 'Deductions', amount: m(total.deductionsCents) },
      { label: 'Net pay', amount: m(total.netCents) },
    ] : [],
    note: `Tax amounts are estimates worked out by ${BRAND_NAME}; check them against the tax tables before filing.`,
    capability: taxCapabilityPdfLine('payslip'),
  };
}

export async function generatePayslipPdf(layout: PayslipLayout): Promise<Buffer> {
  const files = fonts();
  // C-88: the shared report frame (pdfFrame.ts) needs the pages kept, so "Page x of y" is known on each
  const pdf = new PDFDocument({ size: 'LETTER', margin: 54, bufferPages: true, font: files?.body || 'Helvetica', info: { Title: `Payslip ${layout.employee} ${layout.payDate}`, Author: layout.company } });
  if (files) { pdf.registerFont('body', files.body); pdf.registerFont('bold', files.bold); }
  const body = files ? 'body' : 'Helvetica';
  const bold = files ? 'bold' : 'Helvetica-Bold';
  const latin = (s: string) => (files ? s : s.replace(/[^\x20-\xFF]/g, '?'));
  const frameFonts = { body, bold, latin };
  const page = PAYSLIP_PAGE;
  const text = frameText(pdf, page, frameFonts);
  const done = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });
  const left = page.margin;
  const right = page.width - page.margin;
  // C-88: the same header as every report PDF — the company on the left, "Payslip" and its details on the right
  let y = drawReportHeader(pdf, page, frameFonts, {
    company: layout.company, title: 'Payslip', meta: [['Employee', layout.employee], ['Pay date', layout.payDate]],
    color: FRAME_INK, style: 'minimal',
  });
  // nit 5 (AI #1 audit of #1293): rows stop above the footer, so a long payslip never overprints the C-55 line
  const bottom = page.height - page.margin - FRAME_FOOTER_SPACE;
  const room = (height: number) => { if (y + height > bottom) { pdf.addPage(); y = page.margin; } };
  for (const row of layout.rows) {
    room(row.strong ? 22 : 16);
    pdf.font(row.strong ? bold : body).fontSize(10).fillColor('#111827');
    text(row.label, left, y, 340);
    text(row.amount, 360, y, right - 360, 'right');
    y += row.strong ? 22 : 16;
  }
  if (layout.ytd.length) {
    y += 10;
    room(34);
    pdf.font(bold).fontSize(10);
    text('Year to date', left, y, 340);
    y += 18;
    pdf.font(body).fontSize(10).fillColor('#374151');
    for (const row of layout.ytd) {
      room(16);
      pdf.font(body).fontSize(10).fillColor('#374151');
      text(row.label, left, y, 340);
      text(row.amount, 360, y, right - 360, 'right');
      y += 16;
    }
  }
  y += 18;
  room(12);
  pdf.font(body).fontSize(8).fillColor('#6B7280');
  text(layout.note, left, y, right - left);
  // C-88's footer on every page; C-55: the payslip's tax figures are a calculation, and it says so on each page
  drawReportFooters(pdf, page, frameFonts, { capability: layout.capability, page: (n, of) => `Page ${n} of ${of}` });
  pdf.end();
  return done;
}
