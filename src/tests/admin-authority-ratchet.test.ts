import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Phase 4 ratchet: a platform admin is not a member of any workspace. A new old-style admin check
 * (`user.admin` or `hasPlatformAdminOverride`) outside the admin directory fails this test, and
 * the baseline count can only go down.
 */
const BASELINE = JSON.parse(
  fs.readFileSync(path.resolve(process.cwd(), 'src/tests/fixtures/admin-authority-baseline.json'), 'utf8'),
) as { count: number };

const EXEMPT_PREFIXES = [
  'src/areas/platform/server/platformAdminDirectory.ts',
  'src/areas/platform/server/authz/',
  'src/areas/platform/server.ts',
  'src/server/http/serverKit.ts',
  'src/server/services/adminStepUpService.ts',
  'src/server/routes/adminDirectoryRoutes.ts',
  'src/server/auth/systemJobAuth.ts',
];

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full);
  }
  return out;
}

function adminChecks(): Array<{ file: string; line: number; text: string }> {
  const pattern = /\buser\.admin\b|hasPlatformAdminOverride/;
  const rows: Array<{ file: string; line: number; text: string }> = [];
  for (const root of ['src/server', 'src/areas']) {
    for (const file of filesUnder(root)) {
      const normalized = file.split(path.sep).join('/');
      if (EXEMPT_PREFIXES.some(prefix => normalized === prefix || normalized.startsWith(prefix))) continue;
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((text, index) => {
        if (pattern.test(text)) rows.push({ file: normalized, line: index + 1, text: text.trim() });
      });
    }
  }
  return rows;
}

describe('phase 4 admin authority ratchet', () => {
  test('no new user.admin or hasPlatformAdminOverride check outside the admin directory', () => {
    const rows = adminChecks();
    assert.ok(
      rows.length <= BASELINE.count,
      `Admin authority checks outside the directory grew from ${BASELINE.count} to ${rows.length}:\n${rows.map(row => `${row.file}:${row.line} ${row.text}`).join('\n')}`,
    );
  });

  test('the baseline is a non-negative integer and never rises above the phase 4 starting count', () => {
    assert.ok(Number.isInteger(BASELINE.count));
    assert.ok(BASELINE.count >= 0);
    assert.ok(BASELINE.count <= 6, 'the phase 4 baseline must not be raised');
  });
});
