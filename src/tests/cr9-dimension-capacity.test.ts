import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { createCommandRouter } from '../server/routes/commandRoutes';
import { Firestore } from '../server/db/firestore';
import { workspaceUsage } from '../server/middleware/planCapacity';
import { sandboxFixture } from './helpers/floSandbox';

const url = process.env.LF_TEST_DATABASE_URL;
describe('CR9: dimension values are not commercial billing units', { skip: !url && 'LF_TEST_DATABASE_URL not set' }, () => {
  let db: Firestore;
  before(() => { db = new Firestore({ connectionString: url, max: 4 }); });
  after(() => db.terminate());

  test('legacy label migration preserves values and usage without charging by dimension', async t => {
    const nodes = Array.from({ length: 60 }, (_, i) => ({ id: `legacy${i}`, dimensionId: 'vehicle', description: `Vehicle ${i}` }));
    const f = await sandboxFixture(db, t, { prefix: 'cr9-migration', tables: ['dimensionNodes'],
      workspace: { plan: 'free', maxRentalUnits: 1, rentalUnitCount: 300, dimensionNodes: nodes, dimensions: [{ id: 'vehicle', name: 'Vehicle', isWorld: true }] } });
    const beforeUsage = await workspaceUsage(db, f.workspaceId);
    assert.ok(beforeUsage);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { user: { uid: req.header('x-test-uid') } }); next(); });
    app.use('/commands', createCommandRouter(undefined, { getDb: () => db }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/commands/workspace.dimensionnodesmigrate`;
    const move = (uid: string, input: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': uid },
      body: JSON.stringify({ workspaceId: f.workspaceId, input }) });
    assert.equal((await move('outsider', { nodes })).status, 403);
    assert.equal(await f.count('dimensionNodes'), 0);
    assert.equal((await move(f.owner.uid, { nodes: nodes.slice(0, 30), clearLegacy: false })).status, 200);
    assert.equal(await f.count('dimensionNodes'), 30);
    assert.deepEqual((await f.data(`workspaces/${f.workspaceId}`))?.dimensionNodes, nodes, 'legacy source remains until last chunk');
    assert.equal((await move(f.owner.uid, { nodes: nodes.slice(30) })).status, 200);
    assert.equal(await f.count('dimensionNodes'), 60);
    assert.equal((await f.data(`workspaces/${f.workspaceId}`))?.dimensionNodes, undefined);
    for (const node of nodes) assert.equal((await f.data(`dimensionNodes/${f.workspaceId}_vehicle_${node.id}`))?.description, node.description);
    const afterUsage = await workspaceUsage(db, f.workspaceId);
    assert.ok(afterUsage);
    assert.deepEqual(afterUsage.entities, beforeUsage.entities);
    assert.deepEqual(afterUsage.firmClients, beforeUsage.firmClients);
    assert.deepEqual(afterUsage.rentalUnits, beforeUsage.rentalUnits);
  });

  test('different world-axis names and 30 values do not change book or rental usage, including Flo acceptance', async t => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { user: { uid: req.header('x-test-uid') } }); next(); });
    app.use('/commands', createCommandRouter(undefined, { getDb: () => db }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server.once('listening', resolve));
    t.after(() => new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const [axis, name] of [['property', 'Property'], ['custom', 'Vehicles']]) {
      const f = await sandboxFixture(db, t, { prefix: `cr9-${axis}`, tables: ['dimensionNodes'],
        workspace: { plan: 'free', maxRentalUnits: 1, rentalUnitCount: 500, dimensions: [{ id: axis, name, isWorld: true }] } });
      const beforeUsage = await workspaceUsage(db, f.workspaceId);
      assert.ok(beforeUsage);
      const nodes = Array.from({ length: 30 }, (_, i) => ({ id: `value${i}`, dimensionId: axis, description: `${name} ${i}` }));
      const draft = await f.add('workspace.dimensionnodes', { nodes });
      assert.equal(await f.count('dimensionNodes'), 0, 'review does not write live');
      assert.equal((await f.change({ kind: 'accept', revision: draft.revision })).outcome, 'accepted');
      assert.equal(await f.count('dimensionNodes'), 30);
      // Distinct API creates race after the Flo batch; old rental fields must not turn customer
      // coordinates into a per-unit commercial limit under concurrent writes.
      const creates = await Promise.all(Array.from({ length: 20 }, (_, i) => fetch(`${base}/commands/workspace.dimensionnode`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': f.owner.uid },
        body: JSON.stringify({ workspaceId: f.workspaceId, input: { createOnly: true, node: { id: `parallel${i}`, dimensionId: axis, description: `${name} parallel ${i}` } } }),
      })));
      assert.deepEqual(creates.map(response => response.status), Array(20).fill(200));
      assert.equal(await f.count('dimensionNodes'), 50);
      // The label batch-save endpoint must stay industry-neutral and atomic.
      const batch = (uid: string, batchNodes: unknown[]) => fetch(`${base}/commands/workspace.dimensionnodes`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': uid },
        body: JSON.stringify({ workspaceId: f.workspaceId, input: { nodes: batchNodes } }),
      });
      const imported = Array.from({ length: 100 }, (_, i) => ({ id: `import${i}`, dimensionId: axis, description: `${name} import ${i}` }));
      assert.equal((await batch('outsider', imported)).status, 403);
      assert.equal(await f.count('dimensionNodes'), 50);
      assert.equal((await batch(f.owner.uid, [...imported, { id: '', dimensionId: axis, description: 'invalid' }])).status, 400);
      assert.equal(await f.count('dimensionNodes'), 50, 'invalid batch must not partially write');
      assert.equal((await batch(f.owner.uid, imported)).status, 200);
      assert.equal(await f.count('dimensionNodes'), 150);
      const rename = async (uid: string) => fetch(`${base}/commands/workspace.dimensionnode`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-test-uid': uid },
        body: JSON.stringify({ workspaceId: f.workspaceId, input: { dimensionId: axis, nodeId: 'value0', fields: { description: 'Renamed' } } }),
      });
      assert.equal((await rename('outsider')).status, 403);
      assert.equal((await rename(f.owner.uid)).status, 200);
      assert.equal((await f.data(`dimensionNodes/${f.workspaceId}_${axis}_value0`))?.description, 'Renamed');
      const afterUsage = await workspaceUsage(db, f.workspaceId);
      assert.ok(afterUsage);
      assert.deepEqual(afterUsage.entities, beforeUsage.entities);
      assert.deepEqual(afterUsage.firmClients, beforeUsage.firmClients);
      assert.deepEqual(afterUsage.rentalUnits, beforeUsage.rentalUnits);
      assert.equal(afterUsage.rentalUnits.limit, null);
      assert.equal(afterUsage.entities.used, 1, 'world values are not separate workspaces');
    }
  });
});
