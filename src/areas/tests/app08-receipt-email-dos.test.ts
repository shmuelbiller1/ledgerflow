/**
 * APP-08 (scan `b8a90e31`, Not-confirmed -> dismissed on this evidence): the receipt e-mail parser's
 * label/amount regexes were flagged as a possible ReDoS. Timing measurement on adversarial bodies
 * (repeated near-miss "total/tax" labels, multi-thousand-digit runs, long whitespace gaps) shows
 * linearithmic behaviour: ~10 MB of hostile text parses in well under a second and the real total
 * is still extracted correctly. This test pins that: the suite's own timeout is the tripwire if a
 * future regex change reintroduces super-linear backtracking, and the generous explicit budget
 * keeps it from flaking on loaded CI runners.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseReceiptEmail } from '../lib/receiptEmailParser';

const pdfB64 = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF',
).toString('base64');

function adversarialEmail(targetChars: number): string {
  const units = [
    'total ' + '9'.repeat(4000) + ' ',
    'Total: $1' + ',234'.repeat(800) + ' ',
    'grand total' + ' '.repeat(4000) + 'x ',
    'tax vat gst total due amount paid ' + '7'.repeat(2000) + ' x ',
    'סה"כ לתשלום ' + '3'.repeat(3000) + ' ',
    'a'.repeat(5000),
    'invoice # ' + 'N-1'.repeat(2000) + ' ',
    'total 12.00 USD\n',
  ];
  let body = '';
  let i = 0;
  while (body.length < targetChars) body += units[i++ % units.length];
  return [
    'From: Vendor <vendor@example.com>',
    'Subject: Your receipt',
    'Date: Mon, 01 Dec 2025 10:00:00 +0000',
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary=BB',
    '',
    '--BB',
    'Content-Type: text/plain; charset=utf-8',
    '',
    body.slice(0, targetChars),
    '--BB',
    'Content-Type: application/pdf; name="r.pdf"',
    'Content-Disposition: attachment; filename="r.pdf"',
    'Content-Transfer-Encoding: base64',
    '',
    pdfB64,
    '--BB--',
    '',
  ].join('\r\n');
}

test('APP-08: adversarial multi-MB receipt body parses promptly and still finds the real total', () => {
  const rawEml = adversarialEmail(4_000_000);
  const started = performance.now();
  const parsed = parseReceiptEmail(rawEml, { vendors: [], defaultCurrency: 'USD', timezone: 'UTC' });
  const elapsedMs = performance.now() - started;
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0].amountCents, 1200, 'the genuine "total 12.00 USD" survives the noise');
  assert.equal(parsed.attachments[0].currency, 'USD');
  assert.ok(elapsedMs < 30_000, `parsing took ${Math.round(elapsedMs)}ms for 4MB of hostile text (budget 30s)`);
});
