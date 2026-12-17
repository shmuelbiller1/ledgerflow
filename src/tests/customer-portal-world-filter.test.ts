import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceMatchesPortalWorld } from '../server/services/customerPortalService';

test('Path B customer portal world scope includes only explicitly matching world invoices', () => {
  assert.equal(invoiceMatchesPortalWorld({ worldId: 'north' }, 'north'), true);
  assert.equal(invoiceMatchesPortalWorld({ dimensions: { world: 'north' } }, 'north'), true);
  assert.equal(invoiceMatchesPortalWorld({ items: [{ dimensions: { world: 'north' } }] }, 'north'), true);
  assert.equal(invoiceMatchesPortalWorld({ items: [{ dimensions: { world: 'south' } }] }, 'north'), false);
  assert.equal(invoiceMatchesPortalWorld({ items: [{ dimensions: { world: 'north' } }, { dimensions: { world: 'south' } }] }, 'north'), false);
  assert.equal(invoiceMatchesPortalWorld({ items: [{ dimensions: { world: 'south' } }] }, 'north'), false);
  assert.equal(invoiceMatchesPortalWorld({ items: [{ description: 'no entity tag' }] }, 'north'), false);
  assert.equal(invoiceMatchesPortalWorld({}, undefined), true);
});
