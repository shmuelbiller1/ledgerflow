import test from 'node:test';
import assert from 'node:assert/strict';
import { invoiceMatchesPortalWorld, createPortalLink } from '../server/services/customerPortalService';
import type { Firestore } from '../server/db/firestore';

test('Path B customer portal world scope includes only explicitly matching world invoices', () => {
  assert.equal(invoiceMatchesPortalWorld({ worldId: 'north' }, 'north'), true);
  assert.equal(invoiceMatchesPortalWorld({ dimensions: { world: 'north' } }, 'north'), true);
  assert.equal(invoiceMatchesPortalWorld({ items: [{ dimensions: { world: 'north' } }] }, 'north'), true);
  assert.equal(invoiceMatchesPortalWorld({ items: [{ dimensions: { world: 'south' } }] }, 'north'), false);
  assert.equal(invoiceMatchesPortalWorld({ items: [{ dimensions: { world: 'north' } }, { dimensions: { world: 'south' } }] }, 'north'), false);
  assert.equal(invoiceMatchesPortalWorld({ items: [{ dimensions: { world: 'south' } }] }, 'north'), false);
  assert.equal(invoiceMatchesPortalWorld({ items: [{ description: 'no entity tag' }] }, 'north'), false);
  assert.equal(invoiceMatchesPortalWorld({}, undefined), true);
  // The public invoice view discloses lines, so portal admission gates lines as well as items.
  assert.equal(invoiceMatchesPortalWorld({ lines: [{ dimensions: { world: 'north' } }] }, 'north'), true);
  assert.equal(invoiceMatchesPortalWorld({ lines: [{ dimensions: { world: 'south' } }] }, 'north'), false);
  assert.equal(invoiceMatchesPortalWorld({ items: [{ dimensions: { world: 'north' } }], lines: [{ dimensions: { world: 'south' } }] }, 'north'), false);
  assert.equal(invoiceMatchesPortalWorld({ lines: [], items: [{ dimensions: { world: 'north' } }, { dimensions: { world: 'south' } }] }, 'north'), false);
  assert.equal(invoiceMatchesPortalWorld({ dimensions: { world: 'south' }, items: [{ dimensions: { world: 'north' } }] }, 'north'), false);
});

test('portal link creation resolves the world node by its workspace-scoped document key', async () => {
  const store: Record<string, Record<string, unknown>> = {
    'workspaces/ws_a': { uid: 'u_owner', roles: { u_owner: 'owner' }, members: ['u_owner'], dimensions: [{ id: 'world', isWorld: true }] },
    'customers/cust_a': { workspaceId: 'ws_a', name: 'Acme' },
    'dimensionNodes/ws_a_world_north': { workspaceId: 'ws_a', dimensionId: 'world', id: 'north' },
  };
  const writes: Array<{ path: string; patch: Record<string, unknown> }> = [];
  const ref = (path: string, id?: string) => ({
    id: id ?? 'audit_1', path,
    get: async () => ({ id: id ?? '', exists: path in store, data: () => store[path] }),
  });
  const db = {
    collection: (name: string) => ({
      doc: (id?: string) => ref(`${name}/${id ?? ''}`, id),
    }),
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => fn({
      get: async (r: ReturnType<typeof ref>) => r.get(),
      update: (r: ReturnType<typeof ref>, patch: Record<string, unknown>) => { writes.push({ path: r.path, patch }); },
      set: (r: ReturnType<typeof ref>, value: Record<string, unknown>) => { writes.push({ path: r.path, patch: value }); },
      nextAuditChainHead: async () => ({ seq: 1, prevHash: 'genesis' }),
    }),
  } as unknown as Firestore;
  const actor = { workspaceId: 'ws_a', uid: 'u_owner', email: 'owner@example.test', customerId: 'cust_a' };
  await assert.rejects(() => createPortalLink(db, { ...actor, worldId: 'south' }), /existing value on this workspace/);
  // A stray document keyed by only the logical id is not the composite row the dimension command writes.
  const composite = store['dimensionNodes/ws_a_world_north'];
  delete store['dimensionNodes/ws_a_world_north'];
  store['dimensionNodes/north'] = composite;
  await assert.rejects(() => createPortalLink(db, { ...actor, worldId: 'north' }), /existing value on this workspace/);
  store['dimensionNodes/ws_a_world_north'] = composite;
  const created = await createPortalLink(db, { ...actor, worldId: 'north' });
  assert.equal(created.worldId, 'north');
  assert.match(created.token, /^cp_[a-f0-9]{48}$/);
  assert.equal(writes.find(w => w.path === 'customers/cust_a')?.patch.portalWorldId, 'north');
});
