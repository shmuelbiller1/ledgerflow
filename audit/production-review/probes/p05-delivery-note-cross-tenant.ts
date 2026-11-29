// P-05-5: GET /api/v1/inventory/deliveries/:id/note. `stockGate` checks body.workspaceId first; the handler reads
// req.query.workspaceId. express.json parses a GET body, so a member of workspace A sends {"workspaceId":"A"} as the
// body and ?workspaceId=B&orderId=<B's order> in the query, and gets B's delivery note. requireWorkspaceRole
// refuses a request naming two workspaces (#375); stockGate does not. Real router, live lf_review; caller stubbed.
import express from 'express';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
const { getDb } = await import('../../../src/server/db/firestore');
const { createInventoryRouter } = await import('../../../src/server/routes/inventoryRoutes');
const db = getDb();
const run = randomUUID().slice(0, 6), A = `ws_p055a_${run}`, B = `ws_p055b_${run}`, intruder = `intr_${run}`;
await db.collection('workspaces').doc(A).set({ uid: intruder, name: 'Intruder Co', members: [intruder], roles: { [intruder]: 'owner' } });
await db.collection('workspaces').doc(B).set({ uid: `vict_${run}`, name: 'Victim Ltd', members: [`vict_${run}`], roles: { [`vict_${run}`]: 'owner' } });
const order = `${B}_so1`, dlv = 'dlv_3f9a0c1d2e4b5a6978';
await db.collection('estimates').doc(order).set({ id: order, workspaceId: B, number: 'SO-1042', customerName: 'Hospital Supplies Inc', customerReference: 'PO 88-311', lines: [{ description: 'Ventilator filters (case of 50)', quantity: 40, itemId: 'it1' }] });
await db.collection('transactions').doc(`${B}_tx1`).set({ id: `${B}_tx1`, workspaceId: B, date: '2026-11-02', status: 'posted', description: 'Delivery', lines: [{ accountId: 'cogs', amountCents: 100 }, { accountId: 'inv', amountCents: -100 }],
  metadata: { type: 'delivery-cogs-auto', orderId: order, deliveryId: dlv, orderLine: 0, inventoryItemId: 'it1', quantity: 40 } });
const app = express(); app.use(express.json());
app.use((req, _res, next) => { (req as unknown as { user: object }).user = { uid: intruder, email: 'i@test.local', email_verified: true }; next(); });
app.use('/api/v1/inventory', createInventoryRouter());
const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/inventory/deliveries/${dlv}/note?workspaceId=${B}&orderId=${order}`;
// fetch() refuses a GET body; curl and any raw HTTP client send one, so use node:http
const get = (body?: string) => new Promise<{ status: number; headers: http.IncomingHttpHeaders; buf: Buffer }>((resolve, reject) => {
  const req = http.request(base, { method: 'GET', headers: body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {} }, res => {
    const chunks: Buffer[] = []; res.on('data', c => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, buf: Buffer.concat(chunks) }));
  });
  req.on('error', reject); if (body) req.write(body); req.end();
});
const show = async (label: string, body?: string) => {
  const r = await get(body); const buf = r.buf;
  const kind = String(r.headers['content-type'] || ''); const text = kind.includes('pdf') ? buf.toString('latin1') : buf.toString('utf8');
  const leaked = ['Victim Ltd', 'SO-1042'].filter(s => text.includes(s));
  console.log(`${label}: HTTP ${r.status} ${kind.split(';')[0]} ${kind.includes('pdf') ? `${buf.length} bytes, header names "${r.headers['content-disposition']}"${leaked.length ? `, plain text in PDF: ${leaked.join(', ')}` : ''}` : text.slice(0, 120)}`);
};
await show('A. intruder, query names B only');
await show('B. intruder, GET body {"workspaceId":A} + query B', JSON.stringify({ workspaceId: A }));
server.close();
for (const t of ['transactions', 'estimates', 'workspaces']) for (const w of [A, B]) await db.pool.query(`delete from public."${t}" where workspace_id = $1 or id = $1`, [w]).catch(() => undefined);
await db.terminate?.();
