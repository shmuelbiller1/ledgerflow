import test from 'node:test';
import assert from 'node:assert/strict';

/**
 * DEF-118 (SEC-9) pin: `main` must stay branch-protected. When the finding was assessed (3 Dec
 * 2026) the live GitHub API answered `protected: false` — any writer could push straight to main
 * and bypass independent review entirely. The owner enabled protection (tracker item L-67); this
 * pin keeps it honest ON EVERY CI RUN instead of between manual re-assessments: it asks the
 * GitHub API and fails if main can be pushed to directly again.
 *
 * Runs only where a GITHUB_TOKEN exists and only for this repository (CI injects a read-scoped
 * token into the unit-test steps; local runs without a token skip honestly).
 */

const canRun = Boolean(process.env.GITHUB_TOKEN) && process.env.GITHUB_REPOSITORY === 'shmuelbiller1/ledgerflow';

test('DEF-118: main is branch-protected (live GitHub API check)', { skip: canRun ? false : 'needs GITHUB_TOKEN on shmuelbiller1/ledgerflow' }, async () => {
  const res = await fetch('https://api.github.com/repos/shmuelbiller1/ledgerflow/branches/main', {
    headers: {
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'ledgerflow-security-tests',
    },
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(res.status, 200, 'the branches API must answer for main');
  const branch = (await res.json()) as { protected: boolean };
  assert.equal(branch.protected, true, 'DEF-118: main must stay branch-protected — a direct push must be impossible');
});
