/** E15: a grant preview token is bound to the UTC credit month. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { grantPreviewToken, grantPreviewTokenMatches } from '../server/services/platformGrantPreview';

test('E15 preview token is bound to the UTC credit month', () => {
  const input = {
    uid: 'u-1', email: 'u1@example.test', kind: 'complimentary' as const, level: 'growth' as const,
    scope: 'all_owned_workspaces' as const, aiCredits: 100,
  };
  const token = grantPreviewToken(input, true, '2026-12');
  assert.equal(grantPreviewTokenMatches(input, true, token, '2026-12'), true);
  assert.equal(grantPreviewTokenMatches(input, true, token, '2027-01'), false);
});
