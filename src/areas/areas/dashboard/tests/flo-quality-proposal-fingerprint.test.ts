/**
 * FLO-Q (#1456): a drafted step is fingerprinted from the input that was *stored*, not from the model's
 * raw arguments.
 *
 * A command schema fills defaults and drops unknown keys before the step is saved (`payment.receive`
 * gains `allocations: []`, for example). If the draft fingerprint is taken from the raw arguments while
 * `recordStepOutcomes` fingerprints the stored input, an acceptance with no human edit is classified as
 * `edited` — a false edit that lowers the acceptance rate and hides a real regression behind noise.
 *
 * The first test shows the two inputs really do diverge for a real command. The second pins the call
 * sites: both the single-step and the batch path must fingerprint the stored step's input.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { proposalInputFingerprint } from '../lib/floQuality/fingerprint';
import { paymentReceiveInput } from '../server/commands/payments';

test('a command schema normalises its input, so raw arguments and stored input hash differently', () => {
  const raw = { workspaceId: 'w', amountCents: 12_500, cashAccountId: 'acc_bank', customerId: 'cust_1' };
  const stored = paymentReceiveInput.parse(raw);
  assert.deepEqual(stored.allocations, [], 'the schema adds a default the model never sent');
  assert.notEqual(proposalInputFingerprint(raw), proposalInputFingerprint(stored),
    'this is why the draft must fingerprint the stored input');
  assert.equal(proposalInputFingerprint(stored), proposalInputFingerprint(paymentReceiveInput.parse(stored)),
    'and why the stored input is stable when the outcome is recorded from it');
});

test('the assistant fingerprints the drafted step’s stored input on both the single and batch paths', () => {
  const source = fs.readFileSync('src/server/services/assistantTurnHandler.ts', 'utf8');
  assert.match(source, /inputHash: proposalInputFingerprint\(step\.input \?\? args\)/,
    'the single-step path hashes the stored input');
  assert.match(source, /inputHash: proposalInputFingerprint\(drafted\[index\]\?\.input \?\? requested\?\.input \?\? null\)/,
    'the batch path hashes each stored step input');
  assert.doesNotMatch(source, /inputHash: proposalInputFingerprint\(args\)/,
    'never the raw tool arguments');
});
