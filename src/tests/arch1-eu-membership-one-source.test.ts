/**
 * ARCH-1: one source for EU membership. The line resolver keeps its own list (so its chunk stays free of the
 * rule packs), and this test holds it to the rule packs' list, which is derived from the EU VAT table.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EU_MEMBER_STATE_CODES } from '../lib/rules/packs/euReverseChargePack';
import { RESOLVER_EU_MEMBERS } from '../areas/tax/domain/tax/resolveLineTax';

test('the resolver and the rule packs name the same EU member states (GR accepted beside EL)', () => {
  const resolver = [...RESOLVER_EU_MEMBERS].filter(c => c !== 'GR').sort();
  assert.deepEqual(resolver, [...EU_MEMBER_STATE_CODES].sort());
  assert.ok(RESOLVER_EU_MEMBERS.has('GR') && RESOLVER_EU_MEMBERS.has('EL'));
});
