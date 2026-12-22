import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { evidenceContentHash, proposeEvidenceBill } from '../server/integrations/evidenceIntake';

describe('Section D: evidence proposal parsing', () => {
  function propose(ocrText: string) {
    return proposeEvidenceBill(
      { name: 'scan.pdf', contentHash: 'a'.repeat(64) },
      { id: 'doc_parse', fileUrl: 'data:application/pdf;base64,AA==', metadata: { ocrText } },
      new Date('2026-12-22T00:00:00Z'),
    );
  }

  it('reads the final total, not the subtotal', () => {
    const proposal = propose('Subtotal 100.00 → Tax 20.00 → Total 120.00');
    assert.equal(proposal.amountCents, 12000);
  });

  it('keeps a decimal comma and the stated currency', () => {
    const proposal = propose('Total 12,50 EUR');
    assert.equal(proposal.amountCents, 1250);
    assert.equal(proposal.currency, 'EUR');
  });

  it('does not read a due date as an amount', () => {
    const proposal = propose('Due 2026-12-31 → Total 45.00');
    assert.equal(proposal.amountCents, 4500);
    assert.equal(proposal.dueDate, '2026-12-31');
  });

  it('keeps ILS when the currency is written as a code', () => {
    const proposal = propose('Amount 230.00 ILS');
    assert.equal(proposal.amountCents, 23000);
    assert.equal(proposal.currency, 'ILS');
  });

  it('reads the invoice number and does not use the word date', () => {
    const proposal = propose('Invoice date 2026-11-08 → Invoice No 5334');
    assert.equal(proposal.date, '2026-11-08');
    assert.equal(proposal.number, '5334');
  });

  it('reads complete amounts with thousands separators and no separator at all', () => {
    assert.equal(propose('Total 1250.00 USD').amountCents, 125000);
    assert.equal(propose('Total: $12500').amountCents, 1250000);
  });

  it('reads space, dot and comma thousands groups with the currency next to the amount', () => {
    const spaced = propose('Total 1 250,00 EUR');
    assert.equal(spaced.currency, 'EUR');
    assert.equal(spaced.amountCents, 125000);
    const dotted = propose('Total 1.250 EUR');
    assert.equal(dotted.currency, 'EUR');
    assert.equal(dotted.amountCents, 125000);
    const kwd = propose('Total 12.345 KWD');
    assert.equal(kwd.currency, 'KWD');
    assert.equal(kwd.amountCents, 12345);
  });

  it('keeps CAD and CHF next to the amount instead of using USD', () => {
    const cad = propose('Total 120.00 CAD');
    assert.equal(cad.currency, 'CAD');
    assert.equal(cad.amountCents, 12000);
    const chf = propose('Total CHF 99.50');
    assert.equal(chf.currency, 'CHF');
    assert.equal(chf.amountCents, 9950);
  });

  it('uses the currency next to the total and not an earlier currency word', () => {
    const proposal = propose('Price in ILS or USD, then Total USD 80.00');
    assert.equal(proposal.currency, 'USD');
    assert.equal(proposal.amountCents, 8000);
  });

  it('marks a negative, date-like or unknown-currency amount for review instead of guessing', () => {
    const negative = propose('Total -50.00');
    assert.equal(negative.amountCents, 0);
    assert.ok(negative.needsReview.includes('amount'));
    const slashDate = propose('Total 01/12/2026');
    assert.equal(slashDate.amountCents, 0);
    assert.ok(slashDate.needsReview.includes('amount'));
    const isoDate = propose('Amount 2026-11-08');
    assert.equal(isoDate.amountCents, 0);
    assert.ok(isoDate.needsReview.includes('amount'));
    const unknown = propose('Total 100.00 XYZ');
    assert.equal(unknown.currency, '');
    assert.ok(unknown.needsReview.includes('currency'));
  });

  it('marks text with no amount, a Hebrew total or ambiguous ALL for review', () => {
    const none = propose('Vendor: Foo Co\nInvoice #NA-1\nThank you for your business');
    assert.equal(none.amountCents, 0);
    assert.ok(none.needsReview.includes('amount'));
    const hebrew = propose('סה״כ 120.00 ₪');
    assert.equal(hebrew.amountCents, 0);
    assert.ok(hebrew.needsReview.includes('amount'));
    const all = propose('Total 45.00 ALL TAXES');
    assert.equal(all.currency, '');
    assert.ok(all.needsReview.includes('currency'));
  });
});

describe('Section D: trusted file identity', () => {
  it('hashes an https file by its trusted digest, not by rotating URL text', () => {
    const trusted = 'b'.repeat(64);
    assert.equal(evidenceContentHash({ fileUrl: 'https://files.example/a.pdf' }, trusted), trusted);
    assert.equal(evidenceContentHash({ fileUrl: 'https://files.example/rotated/a.pdf?sig=2' }, trusted), trusted);
    assert.equal(evidenceContentHash({ fileUrl: 'https://files.example/a.pdf' }, 'c'.repeat(64)), 'c'.repeat(64));
    assert.throws(
      () => evidenceContentHash({ fileUrl: 'https://files.example/a.pdf' }),
      (err: { code?: string }) => err.code === 'SOURCE_VERSION_UNVERIFIED',
    );
  });
});
