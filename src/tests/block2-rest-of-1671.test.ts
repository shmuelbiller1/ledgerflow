/**
 * Block 2 proofs for #1671: BUG-01, BUG-27 and BUG-36.
 * Each test fails if the fault described in the issue is present.
 *
 * BUG-01: `src/kernel/templates/TransactionTemplates.ts:41-55` (`shareOverLines`).
 * BUG-27: `src/lib/algorithms/types.ts:96` (`buildAlgorithmContext` filters `isPostable`),
 *   `src/lib/txFilters.ts:38-42` (drops draft/void), then `MULTIDIMENSIONAL_MATRIX.compute`.
 * BUG-36: fixed by #2132 (merge `6b67f3c1bf`, commit `5ecbadce78`); checks in
 *   `src/server/auth/agentGrant.ts:495-497` and `:514-516`.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { allocateCents, shareOverLines } from '../kernel/templates/TransactionTemplates';
import { buildAlgorithmContext } from '../lib/algorithms/types';
import { MULTIDIMENSIONAL_MATRIX } from '../lib/algorithms/multidimensional-matrix';
import { AgentGrantRefused, exchangeAgentGrantCode, type AgentGrantRecord } from '../server/auth/agentGrant';
import { agentDigest } from '../server/auth/agentSecrets';
import type { Firestore } from '../server/db/firestore';
import type { ChartAccount, Transaction } from '../types';

test('BUG-01: a mixed-sign split stays within one cent of each line share and adds up to the total', () => {
  const check = (total: number, lines: number[]) => {
    const parts = shareOverLines(total, lines);
    const label = `${total} over ${JSON.stringify(lines)} -> ${JSON.stringify(parts)}`;
    assert.equal(parts.length, lines.length, label);
    assert.ok(parts.every(Number.isSafeInteger), `whole minor units: ${label}`);
    assert.equal(parts.reduce((a, b) => a + b, 0), total, `the parts add up: ${label}`);
    const sum = lines.reduce((a, b) => a + b, 0);
    const mixedSign = lines.some(c => c < 0) && lines.some(c => c > 0);
    if (mixedSign && sum !== 0 && !(sum < 0 && total >= 0)) {
      lines.forEach((weight, i) => {
        const ownShare = (total * weight) / sum;
        assert.ok(Math.abs(parts[i] - ownShare) < 1, `${label}: part ${i} stays within one cent of its own share ${ownShare}`);
        if (ownShare > 0) assert.ok(parts[i] >= 0, `${label}: a positive share stays at or above zero`);
        if (ownShare < 0) assert.ok(parts[i] <= 0, `${label}: a negative share stays at or below zero`);
      });
    } else {
      assert.deepEqual(parts, allocateCents(total, lines), `fallback keeps the documented allocation: ${label}`);
    }
  };

  // The cases named in BUG-01, plus small, large and mixed weights.
  const cases: Array<[number, number[]]> = [
    [1, [100, -70]],
    [-1, [-100, 70]],
    [10, [100, -100]],
    [1, [100, -30, -30]],
    [1001, [333, -100, 667]],
    [-450, [1000, -100]],
    [7, [3, -1, 1]],
    [1, [1000, -999]],
    [-1001, [-333, 100, -667]],
    [-7, [3, -100, 90]],
    [900, [1000, -100]],
    [100, [900000, -899900]],
  ];
  for (const [total, lines] of cases) check(total, lines);
  for (const total of [-100, -37, -1, 1, 37, 100]) {
    for (const lines of [[100, -70], [100, -30, -30], [1000, -999], [5, -3, 2], [-100, 70], [-333, 100, -667]]) check(total, lines);
  }

  assert.deepEqual(shareOverLines(1, [100, -70]), [3, -2], 'a positive mixed-sign split keeps the signed shares and adds up');
  assert.deepEqual(shareOverLines(-1, [-100, 70]), [-3, 2], 'a negative mixed-sign split keeps the signed shares and adds up');
  assert.deepEqual(shareOverLines(10, [100, -100]), [10, 0], 'lines that add up to nothing fall back to allocateCents');
});

test('BUG-27: a draft and a void entry never reach the label matrix', () => {
  const line = (accountId: string, amountCents: number, dimensions?: Record<string, string>) => ({ accountId, amountCents, ...(dimensions ? { dimensions } : {}) });
  const entry = (id: string, status: string, accountId: string, amountCents: number, region: string) => ({
    id, workspaceId: 'ws_block2', date: '2026-05-10', description: id, status, type: 'actual', currency: 'USD',
    lines: [line(accountId, amountCents, { region }), line('bank', -amountCents)],
  } as unknown as Transaction);
  const raw = [
    entry('posted', 'posted', 'cost_posted', 10_000, 'North'),
    entry('draft', 'draft', 'cost_draft', 50_000, 'South'),
    entry('void', 'void', 'cost_void', 70_000, 'North'),
  ];
  const accounts = [
    { id: 'cost_posted', workspaceId: 'ws_block2', name: 'Cost posted', type: 'expense', category: 'Expense', code: '5000' },
    { id: 'cost_draft', workspaceId: 'ws_block2', name: 'Cost draft', type: 'expense', category: 'Expense', code: '5001' },
    { id: 'cost_void', workspaceId: 'ws_block2', name: 'Cost void', type: 'expense', category: 'Expense', code: '5002' },
    { id: 'bank', workspaceId: 'ws_block2', name: 'Bank', type: 'asset', category: 'Cash', code: '1000' },
  ] as unknown as ChartAccount[];

  const ctx = buildAlgorithmContext(raw, accounts, '2026-05-31', { start: '2026-05-01', end: '2026-05-31' }, 'USD');
  assert.deepEqual(ctx.transactions.map(tx => tx.id), ['posted'], 'drafts and void entries are removed before the tool receives entries');
  assert.deepEqual((ctx.entriesToDate ?? []).map(tx => tx.id), ['posted'], 'the entries-to-date list leaves them out too');

  const result = MULTIDIMENSIONAL_MATRIX.compute(ctx, { minVolume: 0 });
  const rows = result.charts?.[0]?.data as Array<{ name: string; volume: number }>;
  assert.deepEqual(rows, [{ name: 'North', volume: 100 }], 'only the posted entry amount counts');
  assert.equal(result.metrics[2]?.value, 1, 'only one label value has activity');
  assert.equal(result.metrics[3]?.value, 1, 'only one account is involved');
});

function grantRecord(now: number, over: Partial<AgentGrantRecord> = {}): AgentGrantRecord {
  return {
    id: 'grant_block2_redirect', workspaceId: 'ws_1', clientId: 'partner-sample', clientName: 'Partner', personId: 'person-1',
    operations: ['capabilities.read', 'reports.read', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
    purpose: 'AP assistant', budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 }, status: 'active',
    policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code', expiresAt: new Date(now + 60_000).toISOString(),
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), revokedAt: null, tokenVersion: 1,
    codeHash: null, codeChallenge: null, codeChallengeMethod: null, codeExpiresAt: null, codeUsedAt: null,
    refreshHash: null, refreshExpiresAt: null, usedRefreshHashes: [],
    usage: { day: '2026-12-31', requests: 0, evidence: 0, proposals: 0 }, lastAccessAt: null, lastError: null, schedules: [],
    ...over,
  };
}

function memoryGrantDb(initial: AgentGrantRecord) {
  let stored = initial;
  const ref = { get: async () => ({ data: () => stored }) };
  const db = {
    collection: () => ({ doc: () => ref }),
    runTransaction: async (work: (tx: {
      get: () => Promise<{ data: () => AgentGrantRecord }>;
      set: (_ref: unknown, value: AgentGrantRecord) => void;
    }) => Promise<unknown>) => {
      let pending: AgentGrantRecord | undefined;
      const result = await work({ get: async () => ({ data: () => stored }), set: (_ref, value) => { pending = value; } });
      if (pending) stored = pending;
      return result;
    },
  } as unknown as Firestore;
  return { db, get: () => stored };
}

// Fixed by #2132 (merge 6b67f3c1bf, commit 5ecbadce78): the bound redirect address is checked on exchange and again in the transaction.
test('BUG-36: a connection code is refused with a wrong or missing redirect address, and accepted only with the approved one', async () => {
  const saved = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'test-block2-agent-redirect-secret-000000000000001';
  try {
    const now = Date.now();
    const approved = 'https://app.example/callback';
    const code = `grant_block2_redirect.${'c'.repeat(32)}`;
    const grant = grantRecord(now, {
      redirectUri: approved,
      codeHash: agentDigest(code), codeExpiresAt: new Date(now + 60_000).toISOString(),
    });
    const memory = memoryGrantDb(grant);

    for (const [label, supplied] of [
      ['wrong address', 'https://app.example/other'],
      ['missing address', undefined],
    ] as const) {
      await assert.rejects(
        () => exchangeAgentGrantCode(memory.db, {
          grantId: grant.id, clientId: grant.clientId, code, ...(supplied ? { redirectUri: supplied } : {}),
        }, now),
        (error: unknown) => error instanceof AgentGrantRefused && error.status === 400 && error.code === 'INVALID_GRANT',
        `the code is refused with a ${label}`,
      );
      assert.equal(memory.get().codeUsedAt, null, `a ${label} refusal leaves the code unused`);
    }

    const tokens = await exchangeAgentGrantCode(memory.db, {
      grantId: grant.id, clientId: grant.clientId, code, redirectUri: approved,
    }, now);
    assert.ok(tokens.access_token.startsWith('lfp_'), 'the approved address exchanges the code');
    assert.ok(memory.get().codeUsedAt, 'the matching exchange consumes the code');
  } finally {
    if (saved === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = saved;
  }
});
