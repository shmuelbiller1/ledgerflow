// P-05-4: GET /api/v1/workspaces/:id/export (JSON backup) only checks membership (authorizeWorkspace), so a VIEWER
// downloads every employee (salary, garnishments, bank routing + account number) and every pay run, which RLS
// (employee_read / payrun_read = lf_can_write) and the payslip route (owner/accountant) keep from viewers.
// Real route, real apiAuthenticate (HS256 test secret), live lf_review.
import express from 'express';
import type { AddressInfo } from 'node:net';
import { SignJWT } from 'jose';
import { randomUUID } from 'node:crypto';
process.env.SUPABASE_URL = 'https://example-project.supabase.co';
process.env.SUPABASE_JWT_SECRET = 'test-jwt-secret-with-at-least-32-characters-long';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
const { registerWorkspaceApiRoutes } = await import('../../../src/server/routes/workspaceApiRoutes');
const { getDb } = await import('../../../src/server/db/firestore');
const db = getDb();
const VIEWER = '5a1e0b52-0000-4000-8000-000000000054';
const ws = `ws_p054_${randomUUID().slice(0, 6)}`;
await db.pool.query(`insert into auth.users (id, email, email_confirmed_at) values ($1, 'p054@example.com', now()) on conflict (id) do update set email_confirmed_at = now()`, [VIEWER]);
await db.collection('workspaces').doc(ws).set({ uid: 'owner_p054', name: 'P054', currency: 'USD', members: ['owner_p054', VIEWER], roles: { owner_p054: 'owner', [VIEWER]: 'viewer' } });
await db.collection('employees').doc(`${ws}_e1`).set({ id: `${ws}_e1`, workspaceId: ws, name: 'Dana Cohen', salaryCents: 14500000, payFrequency: 'Monthly', status: 'Active',
  bankRouting: '021000021', bankAccount: '000123456789', deductions: [{ kind: 'garnishment', name: 'Child support order 22-1187', amountCents: 85000 }] });
await db.collection('payRuns').doc(`${ws}_r1`).set({ id: `${ws}_r1`, workspaceId: ws, date: '2026-10-31', status: 'processed', employees: [{ employeeId: `${ws}_e1`, name: 'Dana Cohen', grossCents: 1208333, netCents: 801200 }] });
const token = await new SignJWT({ role: 'authenticated', app_metadata: { provider: 'email' }, email: 'p054@example.com', email_verified: true })
  .setSubject(VIEWER).setProtectedHeader({ alg: 'HS256' }).setIssuer('https://example-project.supabase.co/auth/v1').setAudience('authenticated')
  .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET));
const app = express(); app.use(express.json()); registerWorkspaceApiRoutes(app, {} as never);
const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
const r = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/workspaces/${ws}/export`, { headers: { authorization: `Bearer ${token}` } });
const body = await r.json() as { employees?: Array<Record<string, unknown>>; payRuns?: Array<{ employees: Array<Record<string, unknown>> }>; message?: string };
console.log(`viewer GET /export: HTTP ${r.status}${body.message ? ' ' + body.message : ''}`);
for (const e of body.employees ?? []) console.log(`  employee: ${e.name} salaryCents=${e.salaryCents} bankRouting=${e.bankRouting} bankAccount=${e.bankAccount} deductions=${JSON.stringify(e.deductions)}`);
for (const p of body.payRuns ?? []) console.log(`  payRun: ${JSON.stringify(p.employees)}`);
// the same viewer through RLS (what the browser's direct reads get)
const rls = await db.pool.connect();
try {
  await rls.query('begin'); await rls.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: VIEWER, role: 'authenticated', aal: 'aal1' })]); await rls.query('set local role authenticated');
  const e = await rls.query(`select count(*)::int n from public."employees" where workspace_id = $1`, [ws]);
  const p = await rls.query(`select count(*)::int n from public."payRuns" where workspace_id = $1`, [ws]);
  const w = await rls.query(`select count(*)::int n from public."workspaces" where id = $1`, [ws]);
  console.log(`same viewer under RLS: workspace row visible=${w.rows[0].n} (claims work), employees visible=${e.rows[0].n}, payRuns visible=${p.rows[0].n}`);
  await rls.query('rollback');
} catch (err) { await rls.query('rollback'); console.log('RLS check failed:', (err as Error).message); } finally { rls.release(); }
server.close();
for (const t of ['employees', 'payRuns', 'workspaces']) await db.pool.query(`delete from public."${t}" where workspace_id = $1 or id = $1`, [ws]).catch(() => undefined);
await db.pool.query('delete from auth.users where id = $1', [VIEWER]); await db.terminate?.();
