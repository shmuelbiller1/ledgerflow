/**
 * Section E (#1470): focused unit tests for the partner grant credential and boundary.
 * Covers token signing/expiry/audience, PKCE S256, public grant redaction, and the promise that
 * `lfp_` accepts only `lfp_`: API keys, assistant tokens and person JWTs are refused before any
 * database lookup. No database required.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { agentDigest, agentGrantKey } from '../server/auth/agentSecrets';
import {
  AgentGrantRefused, assertAgentGrantUsable, createAgentAuthenticate, exchangeAgentGrantCode, grantEffectiveStatus,
  issueAgentAccessToken, publicGrantView, refreshAgentGrantToken, verifyAgentAccessToken, verifyPkceS256,
  type AgentAccessClaims, type AgentGrantRecord,
} from '../server/auth/agentGrant';
import { issueAssistantToken } from '../server/auth/assistantToken';
import type { Firestore } from '../server/db/firestore';
import { PARTNER_AUDIENCE, PARTNER_ISSUER, PARTNER_TOKEN_TTL_SECONDS } from '../lib/agentPartnerContract';

const saved = { SESSION_SECRET: process.env.SESSION_SECRET };

before(() => {
  process.env.SESSION_SECRET = 'test-agent-grant-unit-secret-0000000000000001';
});

after(() => {
  if (saved.SESSION_SECRET === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = saved.SESSION_SECRET;
});

const claims = (extra: Partial<Omit<AgentAccessClaims, 'iat' | 'exp' | 'aud' | 'iss'>> = {}) => ({
  grantId: 'grant_unit_1', clientId: 'partner-sample', personId: 'person-1', workspaceId: 'ws_1', tokenVersion: 1,
  scope: ['capabilities.read', 'reports.read', 'status.read'] as AgentAccessClaims['scope'], ...extra,
});

function testGrant(now: number, over: Partial<AgentGrantRecord> = {}): AgentGrantRecord {
  return {
    id: 'grant_test_1', workspaceId: 'ws_1', clientId: 'partner-sample', clientName: 'Partner', personId: 'person-1',
    operations: ['capabilities.read', 'reports.read', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
    purpose: 'AP assistant', budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 }, status: 'active',
    policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code', expiresAt: new Date(now + 60_000).toISOString(),
    createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), revokedAt: null, tokenVersion: 1,
    codeHash: null, codeChallenge: null, codeChallengeMethod: null, codeExpiresAt: null, codeUsedAt: null,
    refreshHash: null, refreshExpiresAt: null, usedRefreshHashes: [],
    usage: { day: '2026-12-22', requests: 0, evidence: 0, proposals: 0 }, lastAccessAt: null, lastError: null, schedules: [],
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

describe('agentGrant token and context boundary', () => {
  test('access token signs the grant scope and verifies only within its short lifetime', () => {
    const now = 1_800_000_000_000;
    const { token, expiresIn } = issueAgentAccessToken(claims(), now);
    assert.equal(expiresIn, PARTNER_TOKEN_TTL_SECONDS);
    assert.ok(token.startsWith('lfp_'));
    const verified = verifyAgentAccessToken(token, now + 5_000);
    assert.ok(verified);
    assert.equal(verified!.grantId, 'grant_unit_1');
    assert.equal(verified!.aud, PARTNER_AUDIENCE);
    assert.equal(verified!.iss, PARTNER_ISSUER);
    assert.deepEqual(verified!.scope, ['capabilities.read', 'reports.read', 'status.read']);
    assert.equal(verifyAgentAccessToken(token, now + PARTNER_TOKEN_TTL_SECONDS * 1000 + 1), null, 'expired token is refused');
    assert.equal(verifyAgentAccessToken(`${token.slice(0, -2)}xx`, now), null, 'tampered signature is refused');
    const [body, sig] = token.split('.');
    const payload = body.slice('lfp_'.length);
    const forgedPayload = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')), workspaceId: 'ws_other' }), 'utf8').toString('base64url');
    assert.equal(verifyAgentAccessToken(`lfp_${forgedPayload}.${sig}`, now), null, 'tampered payload is refused');
    assert.equal(verifyAgentAccessToken(token.replace('lfp_', 'lfa_'), now), null, 'another credential prefix is never parsed');
    assert.equal(verifyAgentAccessToken('lf_id_ws.secret', now), null);
    assert.equal(verifyAgentAccessToken('a.b.c', now), null);
  });

  test('another token type or token lifetime cannot be accepted as a partner token', () => {
    const now = Date.now();
    const assistant = issueAssistantToken({ sandboxId: 'sbx-1', personId: 'person-1', workspaceId: 'ws_1', role: 'owner' }, now).token;
    assert.ok(assistant.startsWith('lfa_'));
    assert.equal(verifyAgentAccessToken(assistant, now), null);
    const tooLong = createAgentTokenWithExpiry(now, now + (PARTNER_TOKEN_TTL_SECONDS + 60) * 1000);
    assert.equal(verifyAgentAccessToken(tooLong, now), null, 'a token whose lifetime exceeds the grant TTL is refused');
  });

  test('PKCE S256 verifier check matches the RFC 7636 vector and refuses a wrong verifier', () => {
    const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
    const challenge = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
    assert.equal(verifyPkceS256(verifier, challenge), true);
    assert.equal(verifyPkceS256(`${verifier}x`, challenge), false);
    assert.equal(verifyPkceS256('short', challenge), false);
  });

  test('public grant view never exposes code or refresh hashes, and computes revoked/expired status', () => {
    const now = Date.now();
    const grant: AgentGrantRecord = {
      id: 'grant_1', workspaceId: 'ws_1', clientId: 'partner-sample', clientName: 'Partner', personId: 'person-1',
      operations: ['capabilities.read', 'reports.read', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
      purpose: 'AP assistant', budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 }, status: 'active',
      policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code_pkce', expiresAt: new Date(now + 60_000).toISOString(),
      createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), revokedAt: null, tokenVersion: 2,
      codeHash: 'secret-code-hash', codeChallenge: 'challenge', codeChallengeMethod: 'S256',
      codeExpiresAt: new Date(now + 60_000).toISOString(), codeUsedAt: null, refreshHash: 'secret-refresh-hash',
      refreshExpiresAt: new Date(now + 60_000).toISOString(), usage: { day: '2026-12-22', requests: 1, evidence: 0, proposals: 0 },
      lastAccessAt: null, lastError: null, schedules: [],
    };
    const view = publicGrantView(grant, now);
    const serialized = JSON.stringify(view);
    assert.equal(serialized.includes('secret-code-hash'), false);
    assert.equal(serialized.includes('secret-refresh-hash'), false);
    assert.equal(serialized.includes('challenge'), false);
    assert.equal(view.status, 'active');
    assert.equal(grantEffectiveStatus(grant, now), 'active');
    assert.equal(grantEffectiveStatus(grant, now + 120_000), 'expired');
    assert.equal(grantEffectiveStatus({ ...grant, revokedAt: new Date(now).toISOString() }, now), 'revoked');
  });

  test('refresh issuance checks the grant version and refresh credential inside the transaction', async () => {
    const now = Date.now();
    const refresh = 'refresh-token-old-000000000000000000000000';
    const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
    const grant: AgentGrantRecord = {
      id: 'grant_refresh_1', workspaceId: 'ws_1', clientId: 'partner-sample', clientName: 'Partner', personId: 'person-1',
      operations: ['capabilities.read', 'reports.read', 'status.read'], fields: ['totals'], sources: ['partner-upload'],
      purpose: 'AP assistant', budget: { requestsPerDay: 500, evidencePerDay: 50, proposalsPerDay: 20 }, status: 'active',
      policyVersion: 'partner-policy-v1', oauthFlow: 'authorization_code', expiresAt: new Date(now + 60_000).toISOString(),
      createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(), revokedAt: null, tokenVersion: 1,
      codeHash: null, codeChallenge: null, codeChallengeMethod: null, codeExpiresAt: null, codeUsedAt: null,
      refreshHash: hash(refresh), refreshExpiresAt: new Date(now + 60_000).toISOString(), usedRefreshHashes: [],
      usage: { day: '2026-12-22', requests: 0, evidence: 0, proposals: 0 }, lastAccessAt: null, lastError: null, schedules: [],
    };
    const scenarios: Array<[string, (current: AgentGrantRecord) => AgentGrantRecord]> = [
      ['re-consent replaces the grant', current => ({ ...current, tokenVersion: 2, refreshHash: null })],
      ['a different refresh credential cannot be accepted', current => ({ ...current, refreshHash: 'f'.repeat(64) })],
    ];
    for (const [name, mutate] of scenarios) {
      let stored = grant;
      let writes = 0;
      const ref = { get: async () => ({ data: () => stored }) };
      const db = {
        collection: () => ({ doc: () => ref }),
        runTransaction: async (work: (tx: { get: () => Promise<{ data: () => AgentGrantRecord }>; set: () => void }) => Promise<unknown>) => {
          stored = mutate(stored);
          return work({ get: async () => ({ data: () => stored }), set: () => { writes += 1; } });
        },
      } as unknown as Firestore;
      await assert.rejects(
        () => refreshAgentGrantToken(db, { grantId: grant.id, clientId: grant.clientId, refreshToken: refresh }, now),
        (error: unknown) => error instanceof AgentGrantRefused && error.code === 'INVALID_GRANT',
        name,
      );
      assert.equal(writes, 0, `${name}: no replacement refresh hash was written`);
    }
  });

  test('code exchange requires the approved redirectUri and rechecks it against the fresh grant inside the transaction', async () => {
    const now = Date.now();
    const redirect = 'https://app.example/cb';
    const code = `grant_redirect_1.${'c'.repeat(32)}`;
    const grant = testGrant(now, {
      id: 'grant_redirect_1', redirectUri: redirect,
      codeHash: agentDigest(code), codeExpiresAt: new Date(now + 60_000).toISOString(),
    });
    const memory = memoryGrantDb(grant);
    for (const supplied of [undefined, 'https://app.example/other']) {
      await assert.rejects(
        () => exchangeAgentGrantCode(memory.db, {
          grantId: grant.id, clientId: grant.clientId, code, ...(supplied ? { redirectUri: supplied } : {}),
        }, now),
        (error: unknown) => error instanceof AgentGrantRefused && error.code === 'INVALID_GRANT',
        supplied === undefined ? 'an omitted redirectUri is refused' : 'a different redirectUri is refused',
      );
      assert.equal(memory.get().codeHash, grant.codeHash, 'a refused exchange leaves the code unused');
    }

    let writes = 0;
    const fresh = { ...grant, redirectUri: 'https://other.example/cb' };
    const ref = { get: async () => ({ data: () => grant }) };
    const racingDb = {
      collection: () => ({ doc: () => ref }),
      runTransaction: async (work: (tx: {
        get: () => Promise<{ data: () => AgentGrantRecord }>;
        set: () => void;
      }) => Promise<unknown>) => work({ get: async () => ({ data: () => fresh }), set: () => { writes += 1; } }),
    } as unknown as Firestore;
    await assert.rejects(
      () => exchangeAgentGrantCode(racingDb, { grantId: grant.id, clientId: grant.clientId, code, redirectUri: redirect }, now),
      (error: unknown) => error instanceof AgentGrantRefused && error.code === 'INVALID_GRANT',
      'the transaction rechecks redirectUri against the freshly read grant',
    );
    assert.equal(writes, 0, 'a changed redirectUri does not consume the code');

    const tokens = await exchangeAgentGrantCode(memory.db, {
      grantId: grant.id, clientId: grant.clientId, code, redirectUri: redirect,
    }, now);
    assert.ok(tokens.access_token.startsWith('lfp_'));
    assert.ok(memory.get().codeUsedAt, 'the matching exchange consumes the code');
  });

  test('reusing a rotated refresh token revokes the grant and its whole token family', async () => {
    const now = Date.now();
    const first = `grant_reuse_1.${'r'.repeat(32)}`;
    const grant = testGrant(now, {
      id: 'grant_reuse_1',
      refreshHash: crypto.createHash('sha256').update(first).digest('hex'),
      refreshExpiresAt: new Date(now + 60_000).toISOString(),
    });
    const memory = memoryGrantDb(grant);
    const rotated = await refreshAgentGrantToken(memory.db, { grantId: grant.id, clientId: grant.clientId, refreshToken: first }, now);
    assert.notEqual(rotated.refresh_token, first);
    assert.equal(memory.get().status, 'active');

    await assert.rejects(
      () => refreshAgentGrantToken(memory.db, { grantId: grant.id, clientId: grant.clientId, refreshToken: first }, now),
      (error: unknown) => error instanceof AgentGrantRefused && error.status === 400 && error.code === 'INVALID_GRANT',
      'the reused token still answers 400 invalid_grant',
    );
    const revoked = memory.get();
    assert.equal(revoked.status, 'revoked', 'reuse revokes the grant');
    assert.ok(revoked.revokedAt, 'revocation is recorded');
    assert.equal(revoked.tokenVersion, grant.tokenVersion + 1, 'existing access tokens are invalidated');
    assert.equal(revoked.refreshHash, null, 'the active refresh token is cleared');
    assert.deepEqual(revoked.usedRefreshHashes, [], 'the token family history is cleared');

    await assert.rejects(
      () => refreshAgentGrantToken(memory.db, { grantId: grant.id, clientId: grant.clientId, refreshToken: rotated.refresh_token }, now),
      (error: unknown) => error instanceof AgentGrantRefused && error.code === 'AGENT_GRANT_REVOKED',
      'the rotated refresh token in the same family is dead',
    );
    await assert.rejects(
      () => assertAgentGrantUsable(memory.db, {
        grantId: grant.id, workspaceId: grant.workspaceId, personId: grant.personId, tokenVersion: grant.tokenVersion, now,
      }),
      (error: unknown) => error instanceof AgentGrantRefused && error.code === 'AGENT_GRANT_REVOKED',
      'the access token issued from the family is dead',
    );
  });

  test('partner middleware refuses missing, API key, assistant and person-JWT credentials before any lookup', async () => {
    let dbTouched = false;
    const authenticate = createAgentAuthenticate(() => { dbTouched = true; throw new Error('database must not be touched for a wrong credential type'); });
    type Request = Parameters<typeof authenticate>[0];
    type Response = Parameters<typeof authenticate>[1];
    const probe = async (authorization?: string): Promise<{ status: number; code?: string }> => {
      let failure: { status: number; code?: string } | undefined;
      const req = { headers: authorization ? { authorization } : {} } as unknown as Request;
      const next = (error?: unknown) => {
        if (!error) return;
        const refusal = error as { status?: number; code?: string };
        failure = { status: refusal.status || 500, ...(refusal.code ? { code: refusal.code } : {}) };
      };
      await authenticate(req, {} as unknown as Response, next);
      return failure ?? { status: 200 };
    };
    const assistant = issueAssistantToken({ sandboxId: 'sbx-1', personId: 'p', workspaceId: 'ws_1', role: 'owner' }).token;
    const cases: Array<[string | undefined, string]> = [
      [undefined, 'AGENT_CREDENTIAL_REQUIRED'],
      ['Bearer lf_id_ws_key.secret', 'AGENT_CREDENTIAL_REQUIRED'],
      [`Bearer ${assistant}`, 'AGENT_CREDENTIAL_REQUIRED'],
      ['Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJwIn0.signature', 'AGENT_CREDENTIAL_REQUIRED'],
      ['Bearer lfp_not-a-valid-token', 'AGENT_TOKEN_INVALID'],
      ['Bearer lfp_.', 'AGENT_TOKEN_INVALID'],
    ];
    for (const [authorization, code] of cases) {
      const result = await probe(authorization);
      assert.equal(result.status, 401, authorization ?? 'no header');
      assert.equal(result.code, code, authorization ?? 'no header');
    }
    assert.equal(dbTouched, false, 'wrong credential types and malformed lfp tokens never reach the grant store');
    assert.ok(agentGrantKey('cursor').length === 32);
  });
});

/** Sign a token with the same HMAC construction but a chosen exp, to test the lifetime cap. */
function createAgentTokenWithExpiry(now: number, exp: number): string {
  const tokenClaims = { ...claims(), aud: PARTNER_AUDIENCE, iss: PARTNER_ISSUER, iat: Math.floor(now / 1000), exp: Math.floor(exp / 1000) };
  const payload = Buffer.from(JSON.stringify(tokenClaims), 'utf8').toString('base64url');
  const signature = crypto.createHmac('sha256', agentGrantKey('token')).update(payload).digest('base64url');
  return `lfp_${payload}.${signature}`;
}
