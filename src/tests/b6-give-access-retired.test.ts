/** B6/C7 (#1335): legacy give-access path is retired with a clear compatibility refusal. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { LEGACY_GIVE_ACCESS_CODE, LEGACY_GIVE_ACCESS_STATUS, legacyGiveAccessRefusal } from '../server/services/legacyGiveAccessCompat';

test('B6/C7: the retired route answers 410 with canonical replacements and no success shape', () => {
  const refusal = legacyGiveAccessRefusal();
  assert.equal(refusal.status, 410);
  assert.equal(LEGACY_GIVE_ACCESS_STATUS, 410);
  assert.equal(refusal.body.code, LEGACY_GIVE_ACCESS_CODE);
  assert.equal(refusal.body.status, 'error');
  assert.deepEqual(refusal.body.replacements, {
    grants: 'POST /api/v1/admin/platform-grants',
    preview: 'POST /api/v1/admin/platform-grants/preview',
    revoke: 'POST /api/v1/admin/platform-grants/:grantId/revoke',
    extend: 'POST /api/v1/admin/platform-grants/:grantId/extend',
    planOverride: 'POST /api/v1/admin/plan-overrides',
    adminRole: 'PUT /api/v1/admin/users/:userId/role',
  });
});

test('B6/C7: no UI or non-compat server route calls the legacy give-access endpoint', () => {
  const root = process.cwd();
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
  const offenders = walk(path.join(root, 'src'))
    .filter(file => !file.includes(`${path.sep}tests${path.sep}`))
    .filter(file => !file.endsWith(`${path.sep}giveAccessRoutes.ts`))
    .filter(file => !file.endsWith(`${path.sep}legacyGiveAccessCompat.ts`))
    .filter(file => fs.readFileSync(file, 'utf8').includes('/api/v1/admin/give-access'));
  assert.deepEqual(offenders, [], 'only the compatibility route itself may name the retired endpoint');
  const routes = fs.readFileSync(path.join(root, 'src/server/routes/giveAccessRoutes.ts'), 'utf8');
  assert.ok(routes.includes('legacyGiveAccessRefusal()'), 'the route returns the canonical 410 refusal');
  assert.equal(routes.includes('giveAccess(\n        getDb()'), false, 'the route no longer invokes the legacy write adapter');
});
