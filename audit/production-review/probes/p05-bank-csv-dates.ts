// P-05-2: POST /api/upload-bank-csv (BankFeedImport.tsx) reads every a/b/yyyy date as month/day/year.
// A day-first (UK, IL, EU, CA-en) statement either fails as a whole (any day > 12) or, when every day is <= 12,
// is accepted with every date silently moved to another month. Real route, real auth (HS256 test secret).
import express from 'express';
import type { AddressInfo } from 'node:net';
import { SignJWT } from 'jose';
process.env.SUPABASE_URL = 'https://example-project.supabase.co';
process.env.SUPABASE_JWT_SECRET = 'test-jwt-secret-with-at-least-32-characters-long';
process.env.DATABASE_URL = 'postgresql://postgres@127.0.0.1:55439/lf_review';
const { registerLogsUploadRoutes } = await import('../../../src/server/routes/logsUploadRoutes');
const { getDb } = await import('../../../src/server/db/firestore');
const UID = '5a1e0b52-0000-4000-8000-000000000052';
await getDb().pool.query(`insert into auth.users (id, email, email_confirmed_at) values ($1, 'p052@example.com', now()) on conflict (id) do update set email_confirmed_at = now()`, [UID]);
const token = await new SignJWT({ role: 'authenticated', app_metadata: { provider: 'email' }, sub: '5a1e0b52-0000-4000-8000-00000000p052'.replace('p052','0052'), email: 'p052@example.com', email_verified: true, user_metadata: { email_verified: true }, aal: 'aal2' })
  .setProtectedHeader({ alg: 'HS256' }).setIssuer('https://example-project.supabase.co/auth/v1').setAudience('authenticated')
  .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET));
const app = express(); registerLogsUploadRoutes(app, { apiLogs: [] } as never);
const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r));
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/upload-bank-csv`;
async function upload(label: string, csv: string) {
  const form = new FormData(); form.append('file', new Blob([csv], { type: 'text/csv' }), 'statement.csv');
  const r = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: form });
  const body = await r.json() as unknown;
  const shown = Array.isArray(body) ? body.map((t: { date: string; description: string }) => `${t.description} → ${t.date}`).join(' | ') : JSON.stringify(body).slice(0, 160);
  console.log(`${label}: HTTP ${r.status} ${shown}`);
}
await upload('UK statement, 3-12 Oct 2026 (day-first)', 'Date,Description,Amount\n03/10/2026,Rent,-1200.00\n07/10/2026,Client receipt,4000.00\n12/10/2026,Card fee,-15.00\n');
await upload('UK statement, 3-28 Oct 2026 (day-first)', 'Date,Description,Amount\n03/10/2026,Rent,-1200.00\n28/10/2026,Payroll,-3000.00\n');
server.close(); await getDb().pool.query('delete from auth.users where id = $1', [UID]); await getDb().terminate?.();
