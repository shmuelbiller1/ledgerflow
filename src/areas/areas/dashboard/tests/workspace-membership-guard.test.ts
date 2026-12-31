import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { allServerFiles } from '../../scripts/source-sets.mjs';

describe('M-4: Shared workspace membership helper guard', () => {
  // Legitimate array mutations on `members` when accepting an invite or removing a deleted account:
  // never authorization checks.
  const ALLOWED_ARRAY_MUTATION_FILES = new Set([
    'src/server/db/firestore.ts',
    'src/server/routes/invitePublicRoutes.ts',
    'src/server/services/accountDeletionService.ts',
  ]);

  it('forbids inline ws.members.includes(...) authorization checks outside src/server/db/firestore.ts', () => {
    const root = process.cwd();
    const offenders: string[] = [];

    for (const file of allServerFiles(root, { includeTests: true, includeGenerated: true, includeDeclarations: false }).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
      const fullPath = path.join(root, file);
      const rel = file;
      if (ALLOWED_ARRAY_MUTATION_FILES.has(rel)) continue;
      const lines = fs.readFileSync(fullPath, 'utf8').split('\n');
      lines.forEach((line, idx) => {
        if (/members\??\.includes\s*\(/.test(line)) {
          offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
        }
      });
    }

    assert.deepEqual(
      offenders,
      [],
      `Inline workspace membership checks found outside isWorkspaceMemberData/validateWorkspaceMember:\n${offenders.join('\n')}`,
    );
  });
});
