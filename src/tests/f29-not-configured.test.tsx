/**
 * F-29: a server missing a required setting says which one, by name, on every API call and on /api/health, instead
 * of crashing; the app shows that on one clear page.
 */
import './helpers/dom';
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import { missingStartupSettings, setStartupProblems } from '../server/config/assertStartupConfig';
import { notConfiguredGuard } from '../server/http/securityMiddleware';
import { statusRouter } from '../server/routes/statusRoutes';
import NotConfiguredPage from '../components/system/NotConfiguredPage';

test('the missing settings are listed by name in production', () => {
  const env = { NODE_ENV: 'production', INVITE_SECRET: 'x'.repeat(40), SESSION_SECRET: 's' } as NodeJS.ProcessEnv;
  const missing = missingStartupSettings(env);
  assert.ok(missing.includes('SYSTEM_SALT'));
  assert.ok(missing.includes('DATABASE_URL (or POSTGRES_URL)'));
  assert.ok(missing.includes('SESSION_SECRET'), 'a one-character session secret counts as missing (S-02 strength)');
  const strongEnv = { NODE_ENV: 'production', INVITE_SECRET: 'x'.repeat(40), SESSION_SECRET: 'K9#mP2$vL8@xQ4!zR7^wN5&bT3*yH6%cJ1', SYSTEM_SALT: 'K9#mP2$vL8@xQ4!zR7^wN5&bT3*yH6%cJ1', DATABASE_URL: 'postgresql://u:p@db.internal:5432/db' } as NodeJS.ProcessEnv;
  const strongMissing = missingStartupSettings(strongEnv);
  assert.ok(!strongMissing.includes('SESSION_SECRET') && !strongMissing.includes('SYSTEM_SALT') && !strongMissing.includes('DATABASE_URL (or POSTGRES_URL)'), JSON.stringify(strongMissing));
});

async function call(app: express.Express, path: string) {
  const server = app.listen(0);
  try {
    const { port } = server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  } finally { server.close(); }
}

test('every API call answers SERVER_NOT_CONFIGURED naming the settings; health says not-configured', async () => {
  setStartupProblems(['SYSTEM_SALT']);
  try {
    const app = express();
    app.use(notConfiguredGuard());
    app.use('/api', statusRouter);
    app.get('/api/v1/anything', (_req, res) => { res.json({ reached: true }); });
    const refused = await call(app, '/api/v1/anything');
    assert.equal(refused.status, 503);
    assert.equal(refused.body.code, 'SERVER_NOT_CONFIGURED');
    assert.deepEqual(refused.body.missing, ['SYSTEM_SALT']);
    assert.match(String(refused.body.message), /SYSTEM_SALT.*Environment Variables/);
    const health = await call(app, '/api/health');
    assert.equal(health.status, 503);
    assert.equal(health.body.status, 'not-configured');
    assert.deepEqual(health.body.missing, ['SYSTEM_SALT']);
  } finally { setStartupProblems([]); }
});

test('a fully set-up server is not affected', async () => {
  const app = express();
  app.use(notConfiguredGuard(() => []));
  app.get('/api/v1/anything', (_req, res) => { res.json({ reached: true }); });
  assert.deepEqual((await call(app, '/api/v1/anything')).body, { reached: true });
});

test('the page names each missing setting and says nothing was saved', () => {
  render(<NotConfiguredPage missing={['SYSTEM_SALT', 'DATABASE_URL (or POSTGRES_URL)']} />);
  assert.match(screen.getByRole('alert').textContent ?? '', /not fully set up.*nothing was saved.*SYSTEM_SALT.*DATABASE_URL/is);
  cleanup();
});

test('on Vercel, settings the env schema refuses are recorded by name instead of ending the process (Codex on #1125)', async () => {
  const { loadServerEnv } = await import('../server/config/env');
  const { getStartupProblems } = await import('../server/config/assertStartupConfig');
  const saved = { ...process.env };
  const realExit = process.exit;
  let exited = false;
  process.exit = ((() => { exited = true; }) as unknown) as typeof process.exit;
  try {
    process.env.NODE_ENV = 'production';
    process.env.VERCEL = '1';
    delete process.env.SESSION_SECRET;
    delete process.env.SYSTEM_SALT;
    loadServerEnv();
    assert.equal(exited, false, 'the function keeps serving');
    const missing = getStartupProblems();
    assert.ok(missing.includes('SESSION_SECRET') && missing.includes('SYSTEM_SALT'), JSON.stringify(missing));
  } finally {
    process.exit = realExit;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    setStartupProblems([]);
  }
});

test('off Vercel, a setting the env schema refuses still ends the process (CodeRabbit on #1125)', async () => {
  const { loadServerEnv } = await import('../server/config/env');
  const saved = { ...process.env };
  const realExit = process.exit;
  const codes: unknown[] = [];
  process.exit = (((code?: number) => { codes.push(code); throw new Error('exit'); }) as unknown) as typeof process.exit;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.VERCEL;
    delete process.env.SESSION_SECRET;
    assert.throws(() => loadServerEnv(), /exit/);
    assert.deepEqual(codes, [1], 'a local server stops with exit code 1');
  } finally {
    process.exit = realExit;
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
    setStartupProblems([]);
  }
});
