import test from 'node:test';
import assert from 'node:assert/strict';
import { firstEmail, proposePartyFromText } from '../areas/crm/domain/partyProposal';

test('email extraction keeps normal addresses and prefers a labelled email', () => {
  assert.equal(firstEmail('Write to Billing@Acme.CO.UK today'), 'Billing@Acme.CO.UK');
  assert.equal(firstEmail('a@b.c1.uk'), 'a@b.c1.uk');
  assert.equal(firstEmail('bad a@b..co then good@example.com'), 'good@example.com');
  const proposal = proposePartyFromText('Vendor: Acme Ltd\nEmail: Sales@Acme.co\nOther: other@example.com', 'vendor');
  assert.equal(proposal.email, 'sales@acme.co');
});

test('email extraction stays linear on a long adversarial line', () => {
  const n = 20_000;
  const adversarial = `${'a'.repeat(n)}@${'a.'.repeat(n)}x`;
  const started = performance.now();
  const proposal = proposePartyFromText(`Vendor: Acme Ltd\nEmail: ${adversarial}`, 'vendor');
  const elapsedMs = performance.now() - started;
  assert.equal(proposal.email, undefined);
  assert.ok(elapsedMs < 1000, `email scan took ${elapsedMs}ms`);
});
