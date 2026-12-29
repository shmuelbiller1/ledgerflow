/**
 * K-35 email inbox, pure rules: threading by Message-ID headers only (never subject), sender-auth parsing,
 * bank-detail warnings, attachment policy, the Svix signature check, and HTML cleaning for the sandboxed
 * viewer. Service-level behaviour lives in `email-inbox-service.test.ts`; the real-database journey in
 * `email-inbox-postgres.test.ts`. All mail here is fake.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ancestorIdsOf, authFromResend, claimsKnownIdentity, decideAttachment, decideAttachmentBytes, hasProviderAuth, mentionsBankDetails,
  normalizeMessageId, parseAuthResults, parseReferences, replySubjectOf, sniffAttachmentMime,
  authWarningsOf, MAX_ATTACHMENTS_PER_MESSAGE, MAX_ATTACHMENT_BYTES,
  type SenderAuthResults,
} from '../areas/email/domain/emailThreading';
import { emailHtmlDocument, extractEmailLinks, restoreExternalImages, sanitizeEmailHtml } from '../areas/email/domain/emailHtml';
import { signSvixPayload, verifySvixSignature } from '../areas/email/domain/resendInboundSignature';

const SECRET = `whsec_${Buffer.from('test-signing-key-for-inbox-0123456789').toString('base64')}`;

test('message ids normalize brackets and junk, references dedupe and cap', () => {
  assert.equal(normalizeMessageId(' <AbC123@Example.com> '), 'AbC123@Example.com');
  assert.equal(normalizeMessageId(''), '');
  assert.equal(normalizeMessageId(42), '');
  assert.deepEqual(parseReferences('<a@x> <b@x> <a@x>'), ['a@x', 'b@x']);
  assert.equal(parseReferences(Array.from({ length: 120 }, (_, i) => `<m${i}@x>`).join(' ')).length, 80);
});

test('ancestors are nearest first: In-Reply-To, then References backwards', () => {
  assert.deepEqual(ancestorIdsOf('<c@x>', '<a@x> <b@x> <c@x>'), ['c@x', 'b@x', 'a@x']);
  assert.deepEqual(ancestorIdsOf('', '<a@x>'), ['a@x']);
  assert.deepEqual(ancestorIdsOf(undefined, undefined), []);
});

test('reply subjects keep exactly one Re:', () => {
  assert.equal(replySubjectOf('Invoice 42'), 'Re: Invoice 42');
  assert.equal(replySubjectOf('Re: Invoice 42'), 'Re: Invoice 42');
  assert.equal(replySubjectOf(''), 'Re: (no subject)');
});

test('authentication results parse and warn only when the sender did not pass', () => {
  const pass = parseAuthResults('mx.google.com; spf=pass smtp.mailfrom=a@b.c; dkim=pass header.d=b.c; dmarc=pass header.from=b.c');
  assert.deepEqual(pass, { spf: 'pass', dkim: 'pass', dmarc: 'pass' });
  assert.deepEqual(authWarningsOf(pass), []);

  const failed = parseAuthResults('spf=fail smtp.mailfrom=a@b.c; dmarc=none header.from=b.c');
  assert.equal(failed.spf, 'fail');
  assert.deepEqual(authWarningsOf(failed), ['sender_auth_failed']);

  assert.deepEqual(authWarningsOf(parseAuthResults('received from somewhere')), ['sender_unverified']);
  // Anything but a clear pass on all three warns (AI #1, point 3) — a neutral SPF is "not verified", not a pass.
  assert.deepEqual(authWarningsOf(parseAuthResults('spf=neutral smtp.mailfrom=a@b.c; dkim=pass; dmarc=pass')), ['sender_unverified']);
});

test("the provider's own verdicts map to the same warnings, gray included", () => {
  assert.deepEqual(authFromResend({ spf: 'pass', dkim: 'pass', dmarc: 'pass' }), { spf: 'pass', dkim: 'pass', dmarc: 'pass' });
  assert.deepEqual(authFromResend({ spf: 'gray', dkim: 'fail', dmarc: 'gray' }), { spf: 'neutral', dkim: 'fail', dmarc: 'neutral' });
  assert.deepEqual(authWarningsOf(authFromResend({ spf: 'gray', dkim: 'gray', dmarc: 'gray' })), ['sender_unverified']);
  assert.deepEqual(authWarningsOf(authFromResend({ spf: 'pass', dkim: 'pass', dmarc: 'fail' })), ['sender_auth_failed']);
  assert.deepEqual(authFromResend({ spf: 'processing_failed' }), { spf: 'temperror', dkim: 'unknown', dmarc: 'unknown' });
  assert.deepEqual(authFromResend(null), { spf: 'unknown', dkim: 'unknown', dmarc: 'unknown' });
  assert.equal(hasProviderAuth({ spf: 'pass' }), true);
  assert.equal(hasProviderAuth(null), false);
  assert.equal(hasProviderAuth(undefined), false);
});

test('bank-detail talk is flagged, ordinary money talk is not', () => {
  assert.ok(mentionsBankDetails('Please update your bank details for future payments'));
  assert.ok(mentionsBankDetails('Our new IBAN is GB29 NWBK 6016 1331 9268 19'));
  assert.ok(mentionsBankDetails('wire transfer to our new account'));
  assert.equal(mentionsBankDetails('Your invoice INV-1 for 120 dollars is due Friday'), false);
  assert.equal(mentionsBankDetails('The bank reconciliation for March is finished'), false);
});

test('bank-detail talk is caught in Hebrew and Spanish, hidden letters removed, numbers validated', () => {
  assert.ok(mentionsBankDetails('נא העבירו את התשלום לחשבון בנק חדש'));
  assert.ok(mentionsBankDetails('שינוי פרטי התשלום שלנו החל מהיום'));
  assert.ok(mentionsBankDetails('Por favor transfiera a nuestra nueva cuenta bancaria'));
  assert.ok(mentionsBankDetails('Hemos cambiado de banco; el número de cuenta es el mismo de siempre'));
  // A zero-width letter hidden inside the phrase cannot hide it.
  assert.ok(mentionsBankDetails('Please pay into our new bank\u200B account'));
  // Validated number shapes: a real IBAN (mod-97) and a BIC with a real country, an ABA routing number.
  assert.ok(mentionsBankDetails('DE89 3704 0044 0532 0130 00'));
  assert.ok(mentionsBankDetails('Send to BIC DEUTDEFFXXX please'));
  assert.ok(mentionsBankDetails('routing number 021000021'));
  // Look-alikes that are not bank details: a broken IBAN checksum, a nine-digit order number, a date.
  assert.equal(mentionsBankDetails('Our reference GB00 NWBK 6016 1331 9268 19 is quoted on the remittance'), false);
  assert.equal(mentionsBankDetails('Order 123456789 shipped on 12-03-24'), false);
});

test('attachment policy keeps PDFs and pictures, refuses the rest with a named reason', () => {
  assert.deepEqual(decideAttachment({ filename: 'bill.pdf', declaredType: 'application/pdf', sizeBytes: 1000, index: 0 }), { keep: true, mimeType: 'application/pdf' });
  assert.equal(decideAttachment({ filename: 'photo.JPG', sizeBytes: 1000, index: 0 }).mimeType, 'image/jpeg');
  assert.equal(decideAttachment({ filename: 'page.html', declaredType: 'text/html', sizeBytes: 10, index: 0 }).refusal, 'html_or_svg_never_kept');
  assert.equal(decideAttachment({ filename: 'logo.svg', sizeBytes: 10, index: 0 }).refusal, 'html_or_svg_never_kept');
  assert.equal(decideAttachment({ filename: 'book.xlsx', declaredType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sizeBytes: 10, index: 0 }).refusal, 'type_not_kept');
  assert.equal(decideAttachment({ filename: 'big.png', declaredType: 'image/png', sizeBytes: MAX_ATTACHMENT_BYTES + 1, index: 0 }).refusal, 'too_large');
  assert.equal(decideAttachment({ filename: 'a.pdf', sizeBytes: 1, index: MAX_ATTACHMENTS_PER_MESSAGE }).refusal, 'too_many_files');
});

test('the first bytes, not the name, decide what a file is', () => {
  const pdf = Buffer.from('%PDF-1.7\nfake bytes');
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
  const gif = Buffer.from('GIF89a....');
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')]);
  assert.equal(sniffAttachmentMime(pdf), 'application/pdf');
  assert.equal(sniffAttachmentMime(png), 'image/png');
  assert.equal(sniffAttachmentMime(jpeg), 'image/jpeg');
  assert.equal(sniffAttachmentMime(gif), 'image/gif');
  assert.equal(sniffAttachmentMime(webp), 'image/webp');
  assert.equal(sniffAttachmentMime(Buffer.from('<html>not a pdf</html>')), null);
  assert.equal(sniffAttachmentMime(Buffer.from('<svg xmlns="x"></svg>')), null);
  assert.equal(sniffAttachmentMime(Buffer.from('')), null);

  // Bytes win over a lying name and declared type, both ways.
  assert.deepEqual(decideAttachmentBytes({ sniffedMimeType: 'application/pdf', actualBytes: pdf.length, declaredMimeType: 'text/html' }), { keep: true, mimeType: 'application/pdf' });
  assert.equal(decideAttachmentBytes({ sniffedMimeType: null, actualBytes: 12, declaredMimeType: 'text/html' }).refusal, 'html_or_svg_never_kept');
  assert.equal(decideAttachmentBytes({ sniffedMimeType: null, actualBytes: 12, declaredMimeType: 'application/pdf' }).refusal, 'type_not_kept');
  assert.equal(decideAttachmentBytes({ sniffedMimeType: 'image/png', actualBytes: MAX_ATTACHMENT_BYTES + 1, declaredMimeType: 'image/png' }).refusal, 'too_large');
});

test('links are extracted from cleaned mail for showing outside the frame', () => {
  const cleaned = sanitizeEmailHtml(
    `<p>See <a href="https://supplier.example.test/invoice/42?a=1&amp;b=2">the invoice</a> and
     <a href='https://supplier.example.test/invoice/42?a=1&amp;b=2'>again</a>,
     <a href="javascript:alert(1)">bad</a> and <a href="#top">anchor</a>.</p>`,
  );
  assert.deepEqual(extractEmailLinks(cleaned), ['https://supplier.example.test/invoice/42?a=1&b=2']);
  assert.deepEqual(extractEmailLinks('<p>no links</p>'), []);
  assert.equal(extractEmailLinks(cleaned, 0).length, 0);
});

test('the served document is a light card, readable in a dark app', () => {
  const doc = emailHtmlDocument('<p>hi</p>', { allowExternalImages: false });
  assert.ok(doc.includes('background:#ffffff'), doc);
  assert.ok(doc.includes('color:#161616'), doc);
});

test('svix signatures verify over the raw body and expire', () => {
  const body = Buffer.from(JSON.stringify({ type: 'email.received', data: { email_id: 'e1' } }));
  const ts = 1_700_000_000;
  const signature = signSvixPayload(SECRET, 'svix-1', ts, body);
  assert.ok(verifySvixSignature({ secret: SECRET, svixId: 'svix-1', timestampHeader: String(ts), signatureHeader: signature, rawBody: body, nowSeconds: ts + 60 }));
  assert.equal(verifySvixSignature({ secret: SECRET, svixId: 'svix-1', timestampHeader: String(ts), signatureHeader: signature, rawBody: Buffer.from('tampered'), nowSeconds: ts + 60 }), false);
  assert.equal(verifySvixSignature({ secret: SECRET, svixId: 'svix-1', timestampHeader: String(ts), signatureHeader: signature, rawBody: body, nowSeconds: ts + 3600 }), false);
  assert.equal(verifySvixSignature({ secret: SECRET, svixId: 'svix-2', timestampHeader: String(ts), signatureHeader: signature, rawBody: body, nowSeconds: ts + 60 }), false);
  assert.equal(verifySvixSignature({ secret: '', svixId: 'svix-1', timestampHeader: String(ts), signatureHeader: signature, rawBody: body, nowSeconds: ts }), false);
  assert.equal(verifySvixSignature({ secret: 'whsec_not-base64!!', svixId: 'svix-1', timestampHeader: String(ts), signatureHeader: signature, rawBody: body, nowSeconds: ts }), false);
});

test('cleaning removes scripts, handlers and active addresses, and blocks outside pictures by default', () => {
  const dirty = `<p onclick="steal()">Hello</p>
    <script>alert(1)</script>
    <a href="javascript:alert(1)">click</a>
    <img src="https://tracker.example.test/pixel.png" alt="logo">
    <iframe src="https://evil.example.test"></iframe>
    <form action="https://evil.example.test"><input></form>
    <div style="background-image:url(https://tracker.example.test/bg.png)">x</div>`;
  const cleaned = sanitizeEmailHtml(dirty);
  assert.ok(!cleaned.includes('<script'), cleaned);
  assert.ok(!cleaned.includes('onclick'), cleaned);
  assert.ok(!cleaned.includes('javascript:'), cleaned);
  assert.ok(!cleaned.includes('<iframe'), cleaned);
  assert.ok(!cleaned.includes('<form'), cleaned);
  assert.ok(!cleaned.includes(' src="https://tracker.example.test/pixel.png"'), cleaned);
  assert.ok(cleaned.includes('data-lf-src="https://tracker.example.test/pixel.png"'), cleaned);
  assert.ok(cleaned.includes('Hello'), cleaned);
  assert.ok(!/url\(https:/.test(cleaned), cleaned);

  const restored = restoreExternalImages(cleaned);
  assert.ok(restored.includes('src="https://tracker.example.test/pixel.png"'), restored);
  assert.ok(!restored.includes('data-lf-src'), restored);
});

test('cleaning is stable under nesting tricks and svg drops with its content', () => {
  const nested = `<scr<script>ipt>alert(1)</scr</script>ipt><svg onload="x()"><circle/></svg><p>ok</p>`;
  const cleaned = sanitizeEmailHtml(nested);
  assert.ok(!/<script/i.test(cleaned), cleaned);
  assert.ok(!/<svg/i.test(cleaned), cleaned);
  assert.ok(cleaned.includes('<p>ok</p>'), cleaned);
});

test('the served document carries its own strict CSP and only restores pictures on request', () => {
  const cleaned = sanitizeEmailHtml('<img src="https://x.test/a.png" alt="a"><p>hi</p>');
  const blocked = emailHtmlDocument(cleaned, { allowExternalImages: false });
  assert.ok(blocked.includes(`http-equiv="Content-Security-Policy"`), blocked);
  assert.ok(blocked.includes(`default-src 'none'`), blocked);
  assert.ok(!blocked.includes(' src="https://x.test/a.png"'), blocked);
  const shown = emailHtmlDocument(cleaned, { allowExternalImages: true });
  assert.ok(shown.includes('src="https://x.test/a.png"'), shown);
  assert.ok(shown.includes('img-src https:'), shown);
});

test('impostor claims: a known name or domain without a pass is pretending; a pass or the real address is not', () => {
  const known = {
    names: ['Northwind Studio', 'Olivia Owner', 'North Paper'],
    addresses: ['olivia@northwind.example', 'ap@northpaper.example.test', 'someone@gmail.com'],
  };
  const failed: SenderAuthResults = { spf: 'fail', dkim: 'fail', dmarc: 'fail' };
  const unverified: SenderAuthResults = { spf: 'neutral', dkim: 'neutral', dmarc: 'neutral' };
  const passed: SenderAuthResults = { spf: 'pass', dkim: 'pass', dmarc: 'pass' };
  const claim = (fromName: string, fromAddress: string, auth: SenderAuthResults) => claimsKnownIdentity({ fromName, fromAddress, auth, known });

  assert.equal(claim('Northwind Studio', 'ceo@evil.example.test', failed), true, 'the business\u2019s name from a stranger\u2019s address');
  assert.equal(claim('northwind studio.', 'ceo@evil.example.test', unverified), true, 'punctuation and case do not hide the claim');
  assert.equal(claim('Anyone', 'other@northwind.example', unverified), true, 'a stranger on the business\u2019s own domain');
  assert.equal(claim('North Paper', 'payments@northpaper.example.test', failed), true, 'a known supplier\u2019s domain, another address');
  assert.equal(claim('Northwind Studio', 'ceo@evil.example.test', passed), false, 'a clear pass proves the claim');
  assert.equal(claim('Olivia Owner', 'olivia@northwind.example', failed), false, 'really that address: a failed check, not pretending');
  assert.equal(claim('Random Person', 'random@elsewhere.example.test', failed), false, 'nobody claimed, nothing pretended');
  assert.equal(claim('Random Person', 'random@gmail.com', failed), false, 'a shared freemail domain alone proves nothing');
  assert.equal(claim('Someone', 'someone@gmail.com', failed), false, 'the known freemail address itself');
  assert.equal(claim('', 'random@northpaper.example.test', unverified), true, 'the supplier domain alone, no name needed');
});

test('the tokenizer escapes unknown tags as text and keeps allow-listed markup', () => {
  const cleaned = sanitizeEmailHtml('<foo onclick="x()">bar</foo><custom-el a="1">t</custom-el><p class="keep" onclick="x()">hi</p>');
  assert.ok(cleaned.includes('&lt;foo'), cleaned);
  assert.ok(cleaned.includes('&lt;/foo&gt;'), cleaned);
  assert.ok(cleaned.includes('&lt;custom-el'), cleaned);
  assert.ok(cleaned.includes('<p class="keep">hi</p>'), cleaned);
  assert.ok(!cleaned.includes('onclick="x()"><p'), cleaned);
});

test('an entity-hidden scheme is still an active address', () => {
  const cleaned = sanitizeEmailHtml('<a href="javascript&#58;alert(1)">x</a> <a href="&#106;avascript:alert(1)">y</a>');
  assert.ok(cleaned.includes('href="#"'), cleaned);
  assert.ok(!cleaned.includes('javascript:'), cleaned);
});

test('unterminated tags and comments cannot smuggle markup through', () => {
  const cleaned = sanitizeEmailHtml('<p>ok</p><div class="x <script>alert(1)</script>');
  assert.ok(!/<script/i.test(cleaned), cleaned);
  const commented = sanitizeEmailHtml('<p>a</p><!-- never closed <script>alert(1)');
  assert.equal(commented, '<p>a</p>');
});

test('cleaning stays linear on hostile input (no rescanning per tag)', () => {
  const adversarial = '<script'.repeat(30_000) + '<div'.repeat(30_000) + '<'.repeat(60_000) + '<!--'.repeat(15_000);
  const started = Date.now();
  const cleaned = sanitizeEmailHtml(adversarial);
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1_000, `cleaning ${adversarial.length} hostile chars took ${elapsed}ms`);
  assert.ok(!/<script/i.test(cleaned), 'no script tag survives');
});
