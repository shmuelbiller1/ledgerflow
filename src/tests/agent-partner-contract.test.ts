/**
 * Section E (#1470): partner contract generation, compatibility fixtures and sample client.
 * No database required. Every generated artifact is compared with the renderer, fixtures are
 * checked against the filtered contract, and the sample client sends the version, correlation and
 * idempotency headers and maps a structured error.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';
import { renderCommandArtifacts, renderPartnerArtifacts } from '../../scripts/generate-commands';
import {
  PARTNER_CONTRACT_VERSION, PARTNER_MCP_TOOL_NAMES, PARTNER_OPERATION_NAMES, PARTNER_PROHIBITED_OPERATIONS, PARTNER_REPORT_NAMES,
  PARTNER_SUPPORTED_CONTRACT_VERSIONS, type PartnerCapabilities,
} from '../lib/agentPartnerContract';
import { createPartnerClient, exchangePartnerCode, PartnerApiError } from '../../sdk/partner-client.generated';

describe('partner contract artifacts', () => {
  test('generated contract, fixtures and sample client are deterministic and up to date', () => {
    const artifacts = renderPartnerArtifacts();
    for (const [relativePath, expected] of Object.entries(artifacts)) {
      assert.equal(fs.readFileSync(relativePath, 'utf8'), expected, `${relativePath} is stale; run npm run commands:generate`);
    }
    assert.deepEqual(renderCommandArtifacts()['sdk/partner-contract.generated.json'], artifacts['sdk/partner-contract.generated.json']);
  });

  test('filtered contract publishes only partner operations, one report, limits and the error contract', () => {
    const contract = JSON.parse(fs.readFileSync('sdk/partner-contract.generated.json', 'utf8')) as {
      name: string; contractVersion: string; supportedContractVersions: string[]; apiBase: string; mcpEndpoint: string;
      operations: Array<{ name: string; method: string; path: string }>;
      prohibitedOperations: string[]; reports: Array<{ name: string; parameters: string[]; fields: string[] }>;
      errors: { codes: string[]; envelope: { shape: string } };
      authentication: { tokenPrefix: string; oauth: { flows: string[]; pkce: string; tokenEndpoint: string } };
      mcp: { toolNames: string[] };
      limits: { pageSizeMax: number; maxRequestBytes: number };
    };
    assert.equal(contract.name, 'ledgerflow-partner-agent');
    assert.equal(contract.contractVersion, PARTNER_CONTRACT_VERSION);
    assert.deepEqual(contract.supportedContractVersions, [...PARTNER_SUPPORTED_CONTRACT_VERSIONS]);
    assert.deepEqual(contract.operations.map(operation => operation.name), PARTNER_OPERATION_NAMES);
    assert.equal(contract.operations.some(operation => /accept|approve|post|pay|delete/i.test(operation.name)), false);
    for (const forbidden of PARTNER_PROHIBITED_OPERATIONS) {
      assert.equal(PARTNER_OPERATION_NAMES.includes(forbidden as never), false, `prohibited operation leaked: ${forbidden}`);
    }
    assert.deepEqual(contract.reports.map(report => report.name), PARTNER_REPORT_NAMES);
    assert.deepEqual(contract.reports[0].parameters, ['startDate', 'endDate', 'basis']);
    assert.deepEqual(contract.reports[0].fields, ['totals', 'income', 'expense', 'cogs', 'netIncome']);
    assert.deepEqual(contract.reports.find(report => report.name === 'balance-sheet')?.parameters, ['endDate', 'asOfDate', 'basis']);
    assert.deepEqual(contract.reports.find(report => report.name === 'trial-balance')?.parameters, ['asOfDate', 'endDate']);
    assert.deepEqual(contract.reports.find(report => report.name === 'cash-flow')?.parameters, ['startDate', 'endDate']);
    assert.equal(contract.authentication.tokenPrefix, 'lfp_');
    assert.equal(contract.authentication.oauth.tokenEndpoint, '/api/v1/agent/v1/oauth/token');
    assert.ok(contract.authentication.oauth.flows.includes('authorization_code_pkce'));
    assert.equal(contract.authentication.oauth.pkce, 'S256');
    assert.deepEqual(contract.mcp.toolNames, [...PARTNER_MCP_TOOL_NAMES]);
    assert.equal(contract.errors.codes.includes('AGENT_GRANT_REVOKED'), true);
    assert.match(contract.errors.envelope.shape, /correlationId/);
    assert.equal(contract.limits.pageSizeMax, 50);
    assert.equal(contract.limits.maxRequestBytes, 1_000_000);
    const serialized = JSON.stringify(contract);
    assert.equal(serialized.includes('sandbox.accept'), false);
    assert.equal(serialized.includes('payroll.run'), false);
    assert.equal(serialized.includes('/api/v1/commands/'), false);
  });

  test('compatibility fixtures carry the contract version, structured error correlation IDs and review link', () => {
    const fixtures = JSON.parse(fs.readFileSync('sdk/partner-contract-fixtures.generated.json', 'utf8')) as {
      contractVersion: string;
      fixtures: Array<{ name: string; request: { method: string; path: string; headers?: Record<string, string> }; response: { status: number; body: Record<string, unknown> } }>;
    };
    assert.equal(fixtures.contractVersion, PARTNER_CONTRACT_VERSION);
    const names = fixtures.fixtures.map(fixture => fixture.name);
    for (const expected of ['capabilities', 'report-permitted-number', 'report-balance-sheet', 'oauth-discovery', 'oauth-client-registration', 'work-request-created', 'evidence-submitted', 'bill-proposal-draft', 'status-page', 'version-unsupported', 'grant-revoked', 'operation-not-granted']) {
      assert.ok(names.includes(expected), `missing compatibility fixture: ${expected}`);
    }
    for (const fixture of fixtures.fixtures) {
      if (fixture.name !== 'oauth-discovery') assert.ok(fixture.request.path.startsWith('/api/v1/agent/v1'), fixture.name);
      assert.equal(typeof fixture.response.body.correlationId, 'string', fixture.name);
      assert.ok(fixture.response.body.correlationId, fixture.name);
      if (fixture.response.status >= 400) {
        assert.equal(fixture.response.body.status, 'error', fixture.name);
        assert.equal(typeof fixture.response.body.code, 'string', fixture.name);
        assert.equal(typeof fixture.response.body.retryable, 'boolean', fixture.name);
      }
    }
    const report = fixtures.fixtures.find(fixture => fixture.name === 'report-permitted-number')!;
    assert.equal((report.response.body.totals as { netIncome: number }).netIncome, 30000);
    const proposal = fixtures.fixtures.find(fixture => fixture.name === 'bill-proposal-draft')!;
    assert.match(String(proposal.response.body.reviewUrl), /#sandbox-review/);
    assert.doesNotMatch(String(proposal.response.body.reviewUrl), /accept/);
    const version = fixtures.fixtures.find(fixture => fixture.name === 'version-unsupported')!;
    assert.equal(version.response.body.code, 'UNSUPPORTED_VERSION');
  });

  test('sample client sends partner headers and maps a structured refusal', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ status: 'success', items: [], nextCursor: null }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const client = createPartnerClient({
      accessToken: 'lfp_test_token', baseUrl: 'https://books.example', correlationId: 'corr-sample-1', fetchImpl: fakeFetch as typeof fetch,
    });
    await client.getProfitAndLoss({ startDate: '2026-01-01', endDate: '2026-12-31', basis: 'accrual' });
    assert.equal(calls[0].url, 'https://books.example/api/v1/agent/v1/reports/profit-and-loss?startDate=2026-01-01&endDate=2026-12-31&basis=accrual');
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer lfp_test_token');
    assert.equal(headers['X-Agent-Contract-Version'], PARTNER_CONTRACT_VERSION);
    assert.equal(headers['X-Correlation-Id'], 'corr-sample-1');

    await client.submitEvidence({
      source: 'partner-upload', sourceRef: { externalId: 'inv-1' }, vendorName: 'Vendor', date: '2026-12-01',
      amountCents: 100, currency: 'USD',
    }, 'idem-key-0001');
    assert.equal(calls[1].url, 'https://books.example/api/v1/agent/v1/evidence');
    assert.equal((calls[1].init.headers as Record<string, string>)['Idempotency-Key'], 'idem-key-0001');
    assert.equal(calls[1].init.method, 'POST');
    assert.equal(client.mcpUrl(), 'https://books.example/api/v1/agent/v1/mcp');

    const failingFetch = async () => new Response(JSON.stringify({
      status: 'error', code: 'AGENT_GRANT_REVOKED', message: 'This grant was revoked', retryable: false, correlationId: 'corr-revoked',
    }), { status: 401, headers: { 'content-type': 'application/json' } });
    const failing = createPartnerClient({ accessToken: 'lfp_revoked', fetchImpl: failingFetch as typeof fetch });
    await assert.rejects(failing.capabilities(), (error: unknown) => {
      assert.ok(error instanceof PartnerApiError);
      assert.equal(error.status, 401);
      assert.equal(error.code, 'AGENT_GRANT_REVOKED');
      assert.equal(error.correlationId, 'corr-revoked');
      assert.equal(error.retryable, false);
      return true;
    });

    // The generated exchange helper posts the code and verifier and returns typed tokens.
    const exchangeFetch = async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({
        token_type: 'Bearer', access_token: 'lfp_new', expires_in: 900, refresh_token: 'r'.repeat(40),
        scope: ['capabilities.read'], grant_id: 'grant_1', workspace_id: 'ws_1', contract_version: PARTNER_CONTRACT_VERSION,
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const tokens = await exchangePartnerCode({ grantId: 'grant_1', clientId: 'partner-sample', code: 'code_12345678', codeVerifier: 'v'.repeat(43), fetchImpl: exchangeFetch as typeof fetch });
    assert.equal(tokens.access_token, 'lfp_new');
    assert.equal(calls.at(-1)!.url, '/api/v1/agent/v1/oauth/token');
    assert.match(String(calls.at(-1)!.init.body), /"grant_type":"authorization_code"/);
    assert.equal((calls.at(-1)!.init.headers as Record<string, string>)['X-LedgerFlow-Request'], '1');
  });

  test('capabilities fixture matches the public capabilities contract shape', () => {
    const fixtures = JSON.parse(fs.readFileSync('sdk/partner-contract-fixtures.generated.json', 'utf8')) as {
      fixtures: Array<{ name: string; response: { body: Record<string, unknown> } }>;
    };
    const body = fixtures.fixtures.find(fixture => fixture.name === 'capabilities')!.response.body as unknown as PartnerCapabilities & { status: string };
    assert.equal(body.status, 'success');
    assert.equal(body.contractVersion, PARTNER_CONTRACT_VERSION);
    assert.equal(body.apiVersion, 'v1');
    assert.equal(body.workspace.currency, 'USD');
    assert.equal(body.reports[0].name, 'profit-and-loss');
    assert.equal(body.grant.budget.requestsPerDay > 0, true);
    assert.equal(body.prohibited.includes('accept'), true);
    assert.equal(body.mcp.endpoint, '/api/v1/agent/v1/mcp');
    assert.deepEqual((body.reports as Array<{ name: string }>).map(report => report.name), PARTNER_REPORT_NAMES);
    assert.equal(body.grant.plan, 'free');
    assert.deepEqual(body.grant.schedules, []);
    assert.equal(body.operations.some(operation => operation.name === 'work.request'), true);
  });
});
