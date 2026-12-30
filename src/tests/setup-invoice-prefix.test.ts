import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceSettingsForPlan } from '../areas/setup/server/setupInvoiceSettings';

test('a prefix numbering would refuse is left out, so the save cannot stop halfway', () => {
  const bad = invoiceSettingsForPlan({ invoicePrefix: 'INV:', defaultNotes: 'Thanks' });
  assert.equal(bad.invoicePrefix, undefined);
  assert.equal(bad.prefixLeftOut, true);
  assert.equal(bad.settings.invoicePrefix, undefined);
  assert.equal(bad.settings.defaultNotes, 'Thanks');
  assert.equal(invoiceSettingsForPlan({ invoicePrefix: 'INV-' }).invoicePrefix, 'INV-');
});
