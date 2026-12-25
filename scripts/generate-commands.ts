import fs from 'node:fs';
import { createHash } from 'node:crypto';
import stableIds from './command-fragment-ids.json';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { byCodeUnit } from '../src/lib/codeUnitOrder';
import { commandRegistry } from '../src/server/commands/defaultRegistry';
import { renderAssistantTools } from '../src/server/services/assistantToolDefinitions';
import {
  AGENT_PARTNER_ERROR_HEADER, AGENT_PARTNER_VERSION_HEADER, PARTNER_API_BASE, PARTNER_AUDIENCE,
  PARTNER_BUDGET, PARTNER_CODE_TTL_SECONDS, PARTNER_CONTRACT_VERSION, PARTNER_DEFAULT_BUDGET,
  PARTNER_DEFAULT_FIELDS, PARTNER_DEFAULT_OPERATIONS, PARTNER_ERROR_CODES, PARTNER_ERROR_ENVELOPE,
  PARTNER_EVIDENCE_RETENTION_DAYS, PARTNER_EXPLICIT_OPERATIONS, PARTNER_GRANT_DEFAULT_DAYS,
  PARTNER_GRANT_MAX_DAYS, PARTNER_ISSUER, PARTNER_MCP_ENDPOINT, PARTNER_MCP_TOOL_NAMES,
  PARTNER_OPERATIONS, PARTNER_PAGE_SIZE_DEFAULT, PARTNER_PAGE_SIZE_MAX, PARTNER_POLICY_VERSION,
  PARTNER_PROHIBITED_OPERATIONS, PARTNER_REFRESH_TTL_SECONDS, PARTNER_REPORTS, PARTNER_REPORT_FIELDS,
  PARTNER_SOURCES_DEFAULT, PARTNER_SOURCE_PATTERN, PARTNER_SUPPORTED_CONTRACT_VERSIONS,
  PARTNER_TOKEN_PREFIX, PARTNER_TOKEN_TTL_SECONDS, PARTNER_AUTHORIZATION_SERVER_METADATA_PATH,
  PARTNER_OAUTH_AUTHORIZE_ENDPOINT, PARTNER_OAUTH_CLIENT_INFO_ENDPOINT, PARTNER_OAUTH_REGISTER_ENDPOINT,
  PARTNER_PROTECTED_RESOURCE_METADATA_PATH, PARTNER_OAUTH_AUTHORIZE_PATH,
} from '../src/lib/agentPartnerContract';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

type StableIds = { fragments: Record<string, number>; commands: Record<string, number> };

/** Fail closed on edited/corrupt compatibility seeds, including entries currently unused. */
export function validateStableIds(ids: StableIds): void {
  for (const [kind, entries] of Object.entries(ids)) {
    const used = new Set<number>();
    for (const [key, id] of Object.entries(entries)) {
      const validKey = kind === 'fragments' ? /^[a-f0-9]{64}$/.test(key) : /^[a-z][a-z0-9]*\.[a-z][a-z0-9]*$/.test(key);
      if (!validKey || !Number.isSafeInteger(id) || id < 0) throw new Error(`Invalid ${kind} compatibility identifier: ${key}`);
      if (used.has(id)) throw new Error(`Duplicate ${kind} compatibility identifier: ${id}`);
      used.add(id);
    }
  }
}

type SharedFragment = { key: string; value: unknown; localName: string; propertyName: string };
type SharedFragments = { byKey: Map<string, SharedFragment>; entries: SharedFragment[] };

function safeJson(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort(byCodeUnit)
      .map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function renderCompactLiteral(
  value: unknown,
  fragments: SharedFragments,
  mode: 'local' | 'shared',
  skipReference?: string,
): string | undefined {
  const key = Array.isArray(value) || isRecord(value) ? canonicalJson(value) : undefined;
  const fragment = key ? fragments.byKey.get(key) : undefined;
  if (fragment && key !== skipReference) {
    return mode === 'local' ? fragment.localName : `COMMAND_SCHEMA_PARTS.${fragment.propertyName}`;
  }
  if (Array.isArray(value)) {
    const items = value.map(item => renderCompactLiteral(item, fragments, mode));
    return items.some(item => item === undefined) ? undefined : `[${items.join(', ')}]`;
  }
  if (isRecord(value)) {
    const properties = Object.entries(value).map(([property, child]) => {
      const rendered = renderCompactLiteral(child, fragments, mode);
      return rendered === undefined ? undefined : `${safeJson(property)}: ${rendered}`;
    });
    return properties.some(property => property === undefined) ? undefined : `{ ${properties.join(', ')} }`;
  }
  return safeJson(value);
}

function sharedFragments(values: unknown[], hashFragment: (value: string) => string): SharedFragments {
  const occurrences = new Map<string, { value: unknown; count: number }>();
  const visit = (value: unknown) => {
    if (Array.isArray(value) || isRecord(value)) {
      const key = canonicalJson(value);
      const found = occurrences.get(key);
      if (found) found.count++;
      else occurrences.set(key, { value, count: 1 });
      if (Array.isArray(value)) value.forEach(visit);
      else Object.values(value).forEach(visit);
    }
  };
  values.forEach(visit);
  // Preserve main's existing generated identifiers. New fragments use their content hash,
  // never their position in the global list: adding a command must not rewrite other schemas.
  const contentByDigest = new Map<string, string>();
  const digestByContent = new Map<string, string>();
  for (const key of occurrences.keys()) {
    const digest = hashFragment(key);
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid schema fragment digest');
    const previous = contentByDigest.get(digest);
    if (previous !== undefined && previous !== key) throw new Error(`Schema fragment hash collision: ${digest}`);
    contentByDigest.set(digest, key);
    digestByContent.set(key, digest);
  }
  const entries = [...occurrences.entries()]
    // Existing shared identities remain shared at one use, avoiding de-promotion churn.
    // New promotion changes only direct users; its name still depends solely on content.
    .filter(([key, fragment]) => fragment.count > 1 || Object.hasOwn(stableIds.fragments, digestByContent.get(key)!))
    .sort(([left], [right]) => left.length - right.length || byCodeUnit(left, right))
    .map(([key, fragment]) => {
      const digest = digestByContent.get(key)!;
      const legacyId = (stableIds.fragments as Record<string, number>)[digest];
      const id = legacyId === undefined ? `_${digest}` : String(legacyId);
      return { key, value: fragment.value, localName: `schemaPart${id}`, propertyName: `part${id}` };
    });
  return { entries, byKey: new Map(entries.map(entry => [entry.key, entry])) };
}

function renderLiteral(
  value: unknown,
  fragments: SharedFragments,
  mode: 'local' | 'shared',
  skipReference?: string,
  depth = 0,
  compact = false,
): string {
  const key = Array.isArray(value) || isRecord(value) ? canonicalJson(value) : undefined;
  const fragment = key ? fragments.byKey.get(key) : undefined;
  if (fragment && key !== skipReference) {
    return mode === 'local' ? fragment.localName : `COMMAND_SCHEMA_PARTS.${fragment.propertyName}`;
  }
  if (compact) {
    const compactLiteral = renderCompactLiteral(value, fragments, mode, skipReference);
    if (compactLiteral !== undefined && compactLiteral.length <= 80) return compactLiteral;
  }

  const indent = '  '.repeat(depth);
  const childIndent = '  '.repeat(depth + 1);
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return `[\n${value.map(item => `${childIndent}${renderLiteral(item, fragments, mode, undefined, depth + 1, compact)}`).join(',\n')}\n${indent}]`;
  }
  if (isRecord(value)) {
    const properties = Object.entries(value);
    if (!properties.length) return '{}';
    return `{\n${properties.map(([property, child]) =>
      `${childIndent}${safeJson(property)}: ${renderLiteral(child, fragments, mode, undefined, depth + 1, compact)}`,
    ).join(',\n')}\n${indent}}`;
  }
  return safeJson(value);
}

export function renderCommandArtifacts(
  // Injection permits a real collision regression without relying on breaking SHA-256.
  options: { hashFragment?: (value: string) => string; registry?: Pick<typeof commandRegistry, 'list'> } = {},
): Record<string, string> {
  validateStableIds(stableIds);
  const definitions = [...(options.registry ?? commandRegistry).list()]
    .sort((a, b) => byCodeUnit(a.name, b.name)).map(command => ({
    name: command.name,
    area: command.name.split('.')[0],
    roles: [...command.roles],
    ...(command.allowPlatformAdmin ? { allowPlatformAdmin: true } : {}),
    ...(command.scope === 'person' ? { scope: 'person' } : {}),
    risk: command.risk,
    description: command.describe,
    inputSchema: z.toJSONSchema(command.input, { io: 'input', unrepresentable: 'any' }),
    runPath: `/api/v1/commands/${command.name}`,
    previewPath: `/api/v1/commands/${command.name}/preview`,
  }));
  const names = definitions.map(command => command.name);
  const metadata = definitions.map(({ inputSchema: _inputSchema, ...entry }) => entry);
  const fragments = sharedFragments([
    ...definitions.map(command => command.inputSchema),
    ...metadata,
  ], options.hashFragment ?? (key => createHash('sha256').update(key).digest('hex')));

  const sharedSource = [
    '/* Generated by scripts/generate-commands.ts; do not edit by hand. */',
    ...fragments.entries.map(fragment =>
      `const ${fragment.localName} = ${renderLiteral(fragment.value, fragments, 'local', fragment.key, 0, true)} as const;`,
    ),
    '',
    'export const COMMAND_SCHEMA_PARTS = {',
    ...fragments.entries.map(fragment => `  ${fragment.propertyName}: ${fragment.localName},`),
    '} as const;',
    '',
  ].join('\n');

  const schemaArtifacts = Object.fromEntries(definitions.map(command => {
    const schema = renderLiteral(command.inputSchema, fragments, 'shared');
    const constAssertion = fragments.byKey.has(canonicalJson(command.inputSchema)) ? '' : ' as const';
    const sharedImport = schema.includes('COMMAND_SCHEMA_PARTS.')
      ? ["import { COMMAND_SCHEMA_PARTS } from './shared';"]
      : [];
    return [
      `src/lib/commandSchemas.generated/${command.name.replace('.', '_')}.ts`,
      [
        '/* Generated by scripts/generate-commands.ts; do not edit by hand. */',
        ...sharedImport,
        `export const COMMAND_INPUT_SCHEMA = ${schema}${constAssertion};`,
        '',
      ].join('\n'),
    ];
  }));
  const manifestEntriesByArea = new Map<string, string[]>();
  const schemaImportsByArea = new Map<string, string[]>();
  definitions.forEach(definition => {
    const legacyId = (stableIds.commands as Record<string, number>)[definition.name];
    const index = legacyId === undefined ? `_${definition.name.replace('.', '_')}` : String(legacyId);
    const { inputSchema: _inputSchema, ...entry } = definition;
    // compact entries: the manifests are bundled into the server build un-minified, so the
    // pretty-printed form costs bundle bytes for no readability gain (the source is generated).
    const fields = Object.entries(entry).map(([key, value]) =>
      `${safeJson(key)}:${renderCompactLiteral(value, fragments, 'shared')}`,
    );
    fields.push(`inputSchema:commandInputSchema${index}`);
    const entries = manifestEntriesByArea.get(entry.area) || [];
    entries.push(`{${fields.join(',')}}`);
    manifestEntriesByArea.set(entry.area, entries);

    const imports = schemaImportsByArea.get(entry.area) || [];
    imports.push(`import { COMMAND_INPUT_SCHEMA as commandInputSchema${index} } from '../commandSchemas.generated/${definition.name.replace('.', '_')}';`);
    schemaImportsByArea.set(entry.area, imports);
  });
  const manifestAreas = [...manifestEntriesByArea.keys()];
  const manifestName = (area: string) => `${area.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}_COMMAND_MANIFEST`;
  const manifestArtifacts = Object.fromEntries(manifestAreas.map(area => {
    const entries = manifestEntriesByArea.get(area) || [];
    const imports = schemaImportsByArea.get(area) || [];
    const sharedImport = entries.some(entry => entry.includes('COMMAND_SCHEMA_PARTS.'))
      ? ["import { COMMAND_SCHEMA_PARTS } from '../commandSchemas.generated/shared';"]
      : [];
    return [
      `src/lib/commandManifests.generated/${area}.ts`,
      [
        '/* Generated by scripts/generate-commands.ts; do not edit by hand. */',
        ...imports,
        ...sharedImport,
        '',
        `export const ${manifestName(area)} = [`,
        ...entries.map(entry => `${entry},`),
        '] as const;',
        '',
      ].join('\n'),
    ];
  }));
  const manifest = [
    '/* Generated by scripts/generate-commands.ts; do not edit by hand. */',
    ...manifestAreas.map(area => `import { ${manifestName(area)} } from './commandManifests.generated/${area}';`),
    '',
    'export const COMMAND_MANIFEST = [',
    ...manifestAreas.map(area => `  ...${manifestName(area)},`),
    '] as const;',
    "export type RegisteredCommandName = typeof COMMAND_MANIFEST[number]['name'];",
    '',
  ].join('\n');
  const sdkNames = [
    '/* Generated by scripts/generate-commands.ts; do not edit by hand. */',
    "import type { COMMAND_MANIFEST } from '../src/lib/commands.generated';",
    `export const REGISTERED_COMMAND_NAMES = ${safeJson(names)} as const;`,
    "export type RegisteredCommandName = typeof REGISTERED_COMMAND_NAMES[number];",
    '',
    'type CommandDefinition = (typeof COMMAND_MANIFEST)[number];',
    'type RequiredPropertyKeys<Required, Properties extends Record<string, unknown>> = Required extends readonly (infer Key)[] ? Extract<Key, keyof Properties> : never;',
    'type ObjectSchema<Properties extends Record<string, unknown>, Required> = {',
    '  [Key in RequiredPropertyKeys<Required, Properties>]-?: JsonSchemaToType<Properties[Key]>;',
    '} & {',
    '  [Key in Exclude<keyof Properties, RequiredPropertyKeys<Required, Properties>>]?: JsonSchemaToType<Properties[Key]>;',
    '};',
    'type UnionToIntersection<Union> = (Union extends unknown ? (value: Union) => void : never) extends (value: infer Intersection) => void ? Intersection : never;',
    '',
    '/** Convert the registry-generated JSON Schema literals to input types without importing server code. */',
    'export type JsonSchemaToType<Schema> =',
    '  Schema extends { const: infer Constant } ? Constant :',
    '  Schema extends { enum: readonly (infer Value)[] } ? Value :',
    '  Schema extends { anyOf: readonly (infer Variant)[] } ? JsonSchemaToType<Variant> :',
    '  Schema extends { oneOf: readonly (infer Variant)[] } ? JsonSchemaToType<Variant> :',
    '  Schema extends { allOf: readonly (infer Part)[] } ? UnionToIntersection<JsonSchemaToType<Part>> :',
    '  Schema extends { type: "array"; items: infer Item } ? JsonSchemaToType<Item>[] :',
    '  Schema extends { type: "object"; properties: infer Properties extends Record<string, unknown>; required?: infer Required } ? ObjectSchema<Properties, Required> :',
    '  Schema extends { type: "object"; additionalProperties: infer Extra } ? Record<string, JsonSchemaToType<Extra>> :',
    '  Schema extends { type: "object" } ? Record<string, unknown> :',
    '  Schema extends { type: infer Type } ? (Type extends readonly unknown[] ? JsonSchemaPrimitive<Type[number]> : JsonSchemaPrimitive<Type>) :',
    '  unknown;',
    'type JsonSchemaPrimitive<Type> = Type extends "string" ? string : Type extends "integer" | "number" ? number : Type extends "boolean" ? boolean : Type extends "null" ? null : Type extends "object" ? Record<string, unknown> : Type extends "array" ? unknown[] : unknown;',
    '',
    'type CommandInputByName = {',
    '  [Definition in CommandDefinition as Definition["name"]]: JsonSchemaToType<Definition["inputSchema"]>;',
    '};',
    '/** Validated input shape for each registry-backed command. */',
    'export type CommandInput<Name extends RegisteredCommandName> = CommandInputByName[Name];',
    '',
  ].join('\n');
  // SBX-2: the system prompt ships inside the server bundle, byte-identical to the Markdown the owner
  // edits, so the fixed start of every model request stays the same between turns (prompt caching).
  const systemPrompt = [
    '/* Generated by scripts/generate-commands.ts from assistant/SYSTEM_PROMPT.md; do not edit by hand. */',
    `export const ASSISTANT_SYSTEM_PROMPT = ${JSON.stringify(fs.readFileSync(path.join(ROOT, 'assistant/SYSTEM_PROMPT.md'), 'utf8'))};`,
    '',
  ].join('\n');
  return {
    ...renderPartnerArtifacts(),
    'assistant/tools.json': renderAssistantTools(definitions),
    'assistant/systemPrompt.generated.ts': systemPrompt,
    'src/lib/commands.generated.ts': manifest,
    ...manifestArtifacts,
    'src/lib/commandSchemas.generated/shared.ts': sharedSource,
    ...schemaArtifacts,
    'sdk/commands.generated.ts': sdkNames,
  };
}

/**
 * Section E (#1470): the filtered partner contract, its compatibility fixtures and a sample client.
 * Only partner operations, the one permitted report, the consent limits and the error contract are
 * published; the full command registry and person-only approval paths never enter these artifacts.
 */
export function renderPartnerArtifacts(): Record<string, string> {
  const contract = {
    name: 'ledgerflow-partner-agent',
    contractVersion: PARTNER_CONTRACT_VERSION,
    supportedContractVersions: PARTNER_SUPPORTED_CONTRACT_VERSIONS,
    policyVersion: PARTNER_POLICY_VERSION,
    apiBase: PARTNER_API_BASE,
    mcpEndpoint: PARTNER_MCP_ENDPOINT,
    authentication: {
      scheme: 'Bearer', tokenPrefix: PARTNER_TOKEN_PREFIX, tokenTtlSeconds: PARTNER_TOKEN_TTL_SECONDS,
      refreshTtlSeconds: PARTNER_REFRESH_TTL_SECONDS, audience: PARTNER_AUDIENCE, issuer: PARTNER_ISSUER,
      oauth: {
        authorization: 'owner_consent', authorizeEndpoint: PARTNER_OAUTH_AUTHORIZE_PATH,
        tokenEndpoint: `${PARTNER_API_BASE}/oauth/token`, registrationEndpoint: PARTNER_OAUTH_REGISTER_ENDPOINT,
        clientInfoEndpoint: PARTNER_OAUTH_CLIENT_INFO_ENDPOINT,
        dynamicClientRegistration: true, publicClientsOnly: true,
        discovery: {
          authorizationServer: PARTNER_AUTHORIZATION_SERVER_METADATA_PATH,
          protectedResource: PARTNER_PROTECTED_RESOURCE_METADATA_PATH,
        },
        authorizeDecisionEndpoint: PARTNER_OAUTH_AUTHORIZE_ENDPOINT,
        flows: ['authorization_code_pkce', 'authorization_code', 'refresh_token'], pkce: 'S256',
        codeTtlSeconds: PARTNER_CODE_TTL_SECONDS, refreshRotation: true,
      },
    },
    operations: PARTNER_OPERATIONS,
    defaultOperations: PARTNER_DEFAULT_OPERATIONS,
    explicitOperations: PARTNER_EXPLICIT_OPERATIONS,
    prohibitedOperations: PARTNER_PROHIBITED_OPERATIONS,
    reports: PARTNER_REPORTS,
    reportFields: { allowed: PARTNER_REPORT_FIELDS, default: PARTNER_DEFAULT_FIELDS },
    sources: { default: PARTNER_SOURCES_DEFAULT, pattern: PARTNER_SOURCE_PATTERN.source },
    consent: {
      defaultDays: PARTNER_GRANT_DEFAULT_DAYS, maxDays: PARTNER_GRANT_MAX_DAYS,
      budget: PARTNER_BUDGET, defaultBudget: PARTNER_DEFAULT_BUDGET,
    },
    limits: {
      pageSizeDefault: PARTNER_PAGE_SIZE_DEFAULT, pageSizeMax: PARTNER_PAGE_SIZE_MAX,
      maxRequestBytes: 1_000_000, evidenceRetentionDays: PARTNER_EVIDENCE_RETENTION_DAYS,
    },
    headers: {
      contractVersion: AGENT_PARTNER_VERSION_HEADER, correlation: AGENT_PARTNER_ERROR_HEADER, idempotency: 'Idempotency-Key',
    },
    errors: { codes: PARTNER_ERROR_CODES, envelope: PARTNER_ERROR_ENVELOPE },
    mcp: { endpoint: PARTNER_MCP_ENDPOINT, transport: 'streamable-http', toolNames: PARTNER_MCP_TOOL_NAMES },
  };
  const correlation = 'corr-partner-fixture-0001';
  const fixtures = {
    contractVersion: PARTNER_CONTRACT_VERSION,
    generatedBy: 'scripts/generate-commands.ts',
    fixtures: [
      {
        name: 'capabilities',
        request: { method: 'GET', path: `${PARTNER_API_BASE}/capabilities`, headers: { Authorization: 'Bearer lfp_…', [AGENT_PARTNER_VERSION_HEADER]: PARTNER_CONTRACT_VERSION } },
        response: {
          status: 200,
          body: {
            status: 'success', contractVersion: PARTNER_CONTRACT_VERSION, apiVersion: 'v1', policyVersion: PARTNER_POLICY_VERSION,
            client: { id: 'partner-sample', name: 'Partner Sample', version: '1.0.0' },
            workspace: { id: 'ws_fixture', currency: 'USD' },
            grant: {
              id: 'grant_fixture', operations: ['capabilities.read', 'reports.read', 'evidence.submit', 'bills.propose', 'work.request', 'status.read'],
              fields: ['totals'], sources: ['partner-upload'], purpose: 'Accounts payable assistant', budget: PARTNER_DEFAULT_BUDGET,
              usage: { day: '2026-12-22', requests: 0, evidence: 0, proposals: 0 }, expiresAt: '2027-01-21T00:00:00.000Z',
              plan: 'free', schedules: [],
            },
            reports: PARTNER_REPORTS, operations: PARTNER_OPERATIONS,
            limits: { pageSizeMax: PARTNER_PAGE_SIZE_MAX, maxRequestBytes: 1_000_000, rateLimitPerMinute: 120 },
            mcp: { endpoint: PARTNER_MCP_ENDPOINT, transport: 'streamable-http', supportedProtocolVersions: ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] },
            prohibited: PARTNER_PROHIBITED_OPERATIONS, correlationId: correlation,
          },
        },
      },
      {
        name: 'report-permitted-number',
        request: { method: 'GET', path: `${PARTNER_API_BASE}/reports/profit-and-loss?startDate=2026-01-01&endDate=2026-12-31&basis=accrual`, headers: { Authorization: 'Bearer lfp_…' } },
        response: {
          status: 200,
          body: {
            status: 'success', contractVersion: PARTNER_CONTRACT_VERSION, report: 'profit-and-loss', amountUnit: 'minor-units-of-workspace-currency',
            fields: ['totals'], totals: { income: 120000, expense: 70000, cogs: 20000, grossProfit: 100000, netIncome: 30000 },
            period: { startDate: '2026-01-01', endDate: '2026-12-31', basis: 'accrual' }, currency: 'USD', cached: false, correlationId: correlation,
          },
        },
      },
      {
        name: 'report-balance-sheet',
        request: { method: 'GET', path: `${PARTNER_API_BASE}/reports/balance-sheet?endDate=2026-12-31&basis=accrual`, headers: { Authorization: 'Bearer lfp_…' } },
        response: {
          status: 200,
          body: {
            status: 'success', contractVersion: PARTNER_CONTRACT_VERSION, report: 'balance-sheet', amountUnit: 'minor-units-of-workspace-currency',
            fields: ['totals'], totals: { assets: 500000, liabilities: 200000, equity: 270000, netIncome: 30000, totalClaims: 500000, isBalanced: true },
            period: { startDate: null, endDate: '2026-12-31', asOfDate: '2026-12-31', basis: 'accrual' },
            currency: 'USD', cached: false, correlationId: correlation,
          },
        },
      },
      {
        name: 'oauth-discovery',
        request: { method: 'GET', path: PARTNER_AUTHORIZATION_SERVER_METADATA_PATH, headers: {} },
        response: {
          status: 200,
          body: {
            issuer: 'https://books.example', authorization_endpoint: 'https://books.example/oauth/authorize',
            token_endpoint: `https://books.example${PARTNER_API_BASE}/oauth/token`,
            registration_endpoint: `https://books.example${PARTNER_OAUTH_REGISTER_ENDPOINT}`,
            response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
            token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'],
            scopes_supported: PARTNER_OPERATIONS.map(operation => operation.name),
            correlationId: correlation,
          },
        },
      },
      {
        name: 'oauth-client-registration',
        request: { method: 'POST', path: PARTNER_OAUTH_REGISTER_ENDPOINT, headers: { 'Content-Type': 'application/json' }, body: { client_name: 'MCP Host', redirect_uris: ['http://127.0.0.1:8765/callback'] } },
        response: {
          status: 201,
          body: {
            client_id: 'lfapp_fixture_client_id_0001', client_name: 'MCP Host', redirect_uris: ['http://127.0.0.1:8765/callback'],
            grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none',
            client_id_issued_at: 1797900000, correlationId: correlation,
          },
        },
      },
      {
        name: 'work-request-created',
        request: {
          method: 'POST', path: `${PARTNER_API_BASE}/work-requests`,
          headers: { Authorization: 'Bearer lfp_…', 'Idempotency-Key': 'work-1' },
          body: { kind: 'review_evidence', evidenceId: 'ev_fixture', note: 'Please review this invoice' },
        },
        response: {
          status: 201,
          body: {
            status: 'success', created: true, workRequest: {
              id: 'wr_fixture', kind: 'review_evidence', status: 'requested', evidenceId: 'ev_fixture', note: 'Please review this invoice',
              createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:00:00.000Z',
            }, correlationId: correlation,
          },
        },
      },
      {
        name: 'evidence-submitted',
        request: {
          method: 'POST', path: `${PARTNER_API_BASE}/evidence`,
          headers: { Authorization: 'Bearer lfp_…', 'Idempotency-Key': 'ev-1' },
          body: { source: 'partner-upload', sourceRef: { externalId: 'inv-1001', version: '1', contentHash: 'a'.repeat(64) }, vendorName: 'Northwind Supplies', invoiceNumber: '1001', date: '2026-12-01', dueDate: '2026-12-31', amountCents: 12500, currency: 'USD' },
        },
        response: {
          status: 201,
          body: { status: 'success', evidenceId: 'ev_fixture', duplicateStatus: 'new', duplicateOfId: null, statusUrl: `${PARTNER_API_BASE}/status/ev_fixture`, createdAt: '2026-12-22T10:00:00.000Z', created: true, correlationId: correlation },
        },
      },
      {
        name: 'bill-proposal-draft',
        request: {
          method: 'POST', path: `${PARTNER_API_BASE}/proposals/bill`,
          headers: { Authorization: 'Bearer lfp_…', 'Idempotency-Key': 'bill-1' },
          body: { evidenceId: 'ev_fixture', accountId: 'acct_expense' },
        },
        response: {
          status: 201,
          body: { status: 'success', proposalId: 'step_fixture', sandboxId: 'sandbox_fixture', stepId: 'step_fixture', reviewUrl: '/?sandboxId=sandbox_fixture&workspaceId=ws_fixture#sandbox-review', proposalStatus: 'awaiting_person_review', evidenceId: 'ev_fixture', created: true, correlationId: correlation },
        },
      },
      {
        name: 'books-list',
        request: { method: 'POST', path: `${PARTNER_API_BASE}/books/list`, headers: { Authorization: 'Bearer lfp_…' }, body: { collection: 'invoices', limit: 1 } },
        response: {
          status: 200,
          body: {
            status: 'success', result: {
              records: [{ id: 'inv_fixture', number: 'INV-1001', customerName: 'Northwind Supplies', status: 'sent', amountCents: 12500, currency: 'USD' }],
              booksCurrency: 'USD', amountUnit: 'minor units of the record’s own currency, else of booksCurrency',
            }, correlationId: correlation,
          },
        },
      },
      {
        name: 'drafts-prepared',
        request: {
          method: 'POST', path: `${PARTNER_API_BASE}/drafts`,
          headers: { Authorization: 'Bearer lfp_…', 'Idempotency-Key': 'draft-0001' },
          body: { steps: [{ action: 'customer.create', input: { customer: { name: 'Northwind Supplies' } } }] },
        },
        response: {
          status: 201,
          body: {
            status: 'success', draftId: 'dr_fixture', sandboxId: 'sandbox_fixture',
            reviewUrl: 'https://books.example/?sandboxId=sandbox_fixture&workspaceId=ws_fixture#sandbox-review', created: true, recorded: false,
            steps: [{ stepId: 'step_fixture', action: 'customer.create', title: 'New customer: Northwind Supplies', lines: [], status: 'awaiting_person_review' }],
            correlationId: correlation,
          },
        },
      },
      {
        name: 'status-page',
        request: { method: 'GET', path: `${PARTNER_API_BASE}/status?limit=20`, headers: { Authorization: 'Bearer lfp_…' } },
        response: {
          status: 200,
          body: {
            status: 'success', items: [
              { id: 'ev_fixture', kind: 'evidence', status: 'proposed', evidenceId: 'ev_fixture', createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:01:00.000Z' },
              { id: 'step_fixture', kind: 'proposal', status: 'awaiting_person_review', evidenceId: 'ev_fixture', proposalId: 'step_fixture', sandboxId: 'sandbox_fixture', reviewUrl: '/?sandboxId=sandbox_fixture&workspaceId=ws_fixture#sandbox-review', createdAt: '2026-12-22T10:00:00.000Z', updatedAt: '2026-12-22T10:01:00.000Z' },
            ], nextCursor: null, correlationId: correlation,
          },
        },
      },
      {
        name: 'version-unsupported',
        request: { method: 'GET', path: `${PARTNER_API_BASE}/capabilities`, headers: { Authorization: 'Bearer lfp_…', [AGENT_PARTNER_VERSION_HEADER]: '9.9' } },
        response: {
          status: 400,
          body: { status: 'error', code: 'UNSUPPORTED_VERSION', message: 'Unsupported agent contract version', retryable: false, details: { supported: PARTNER_SUPPORTED_CONTRACT_VERSIONS, current: PARTNER_CONTRACT_VERSION }, correlationId: correlation },
        },
      },
      {
        name: 'grant-revoked',
        request: { method: 'GET', path: `${PARTNER_API_BASE}/status/ev_fixture`, headers: { Authorization: 'Bearer lfp_revoked…' } },
        response: {
          status: 401,
          body: { status: 'error', code: 'AGENT_GRANT_REVOKED', message: 'This grant was revoked', retryable: false, correlationId: correlation },
        },
      },
      {
        name: 'operation-not-granted',
        request: { method: 'POST', path: `${PARTNER_API_BASE}/proposals/bill`, headers: { Authorization: 'Bearer lfp_…', 'Idempotency-Key': 'bill-2' }, body: { evidenceId: 'ev_fixture', accountId: 'acct_expense' } },
        response: {
          status: 403,
          body: { status: 'error', code: 'OPERATION_NOT_GRANTED', message: 'This grant does not include bills.propose', retryable: false, details: { required: 'bills.propose' }, correlationId: correlation },
        },
      },
    ],
  };
  const client = [
    '/* Generated by scripts/generate-commands.ts; do not edit by hand. */',
    "import type {",
    '  PartnerBookRead, PartnerCapabilities, PartnerDraftView, PartnerEvidenceInput, PartnerQuestionsView, PartnerBillProposalInput, PartnerStatusView, PartnerTokenResponse, PartnerOAuthClientMetadata,',
    "} from '../src/lib/agentPartnerContract';",
    `export const PARTNER_CONTRACT_VERSION = ${safeJson(PARTNER_CONTRACT_VERSION)} as const;`,
    `export const PARTNER_API_BASE = ${safeJson(PARTNER_API_BASE)} as const;`,
    `export const PARTNER_MCP_ENDPOINT = ${safeJson(PARTNER_MCP_ENDPOINT)} as const;`,
    `export const PARTNER_TOKEN_PREFIX = ${safeJson(PARTNER_TOKEN_PREFIX)} as const;`,
    `export const PARTNER_OAUTH_REGISTER_ENDPOINT = ${safeJson(PARTNER_OAUTH_REGISTER_ENDPOINT)} as const;`,
    '',
    'export class PartnerApiError extends Error {',
    '  readonly status: number;',
    '  readonly code: string;',
    '  readonly correlationId: string;',
    '  readonly retryable: boolean;',
    '  readonly details?: unknown;',
    '  constructor(status: number, body: { code?: string; message?: string; correlationId?: string; retryable?: boolean; details?: unknown }) {',
    '    super(body.message || `Partner API request failed (${status})`);',
    '    this.name = "PartnerApiError";',
    '    this.status = status;',
    '    this.code = body.code || "INTERNAL_ERROR";',
    '    this.correlationId = body.correlationId || "";',
    '    this.retryable = body.retryable === true;',
    '    this.details = body.details;',
    '  }',
    '}',
    '',
    'export interface PartnerClientOptions {',
    '  accessToken: string;',
    '  baseUrl?: string;',
    '  contractVersion?: string;',
    '  correlationId?: string;',
    '  fetchImpl?: typeof fetch;',
    '}',
    '',
    'export interface PartnerClient {',
    '  capabilities(): Promise<PartnerCapabilities>;',
    '  getProfitAndLoss(params?: { startDate?: string; endDate?: string; basis?: "accrual" | "cash" }): Promise<Record<string, unknown>>;',
    '  getBalanceSheet(params?: { endDate?: string; asOfDate?: string; basis?: "accrual" | "cash" }): Promise<Record<string, unknown>>;',
    '  getTrialBalance(params?: { asOfDate?: string; endDate?: string }): Promise<Record<string, unknown>>;',
    '  getCashFlow(params?: { startDate?: string; endDate?: string }): Promise<Record<string, unknown>>;',
    '  readBooks(read: PartnerBookRead, input: Record<string, unknown>): Promise<{ result: Record<string, unknown> }>;',
    '  findAction(words: string): Promise<{ actions: Array<{ action: string; description: string; inputSchema: unknown }> }>;',
    '  prepareDrafts(steps: Array<{ action: string; input: Record<string, unknown> }>, idempotencyKey: string): Promise<PartnerDraftView>;',
    '  ask(questions: Array<{ question: string; choices?: Array<{ label: string; accountId?: string }>; bankLineId?: string }>): Promise<PartnerQuestionsView>;',
    '  submitEvidence(input: PartnerEvidenceInput, idempotencyKey: string): Promise<Record<string, unknown>>;',
    '  proposeBill(input: PartnerBillProposalInput, idempotencyKey: string): Promise<Record<string, unknown>>;',
    '  requestWork(input: Record<string, unknown>, idempotencyKey: string): Promise<Record<string, unknown>>;',
    '  saveProgress(input: { run: string; revision?: number; title?: string; steps?: Array<{ id: string; title: string }>; done?: Array<{ id: string; result?: string }>; position?: string | null; state?: "working" | "finished" | "dropped" }): Promise<Record<string, unknown>>;',
    '  statusByKey(idempotencyKey: string): Promise<Record<string, unknown>>;',
    '  reportProblem(input: { kind: "problem" | "missing" | "unclear"; title: string; details: string; expected?: string; tool?: string; correlationId?: string }): Promise<Record<string, unknown>>;',
    '  listStatus(query?: { cursor?: string; limit?: number }): Promise<{ items: PartnerStatusView[]; nextCursor: string | null }>;',
    '  getStatus(id: string): Promise<PartnerStatusView>;',
    '  mcpUrl(): string;',
    '}',
    '',
    'export async function registerOAuthClient(input: { client_name: string; redirect_uris: string[]; scope?: string; baseUrl?: string; fetchImpl?: typeof fetch }): Promise<PartnerOAuthClientMetadata> {',
    '  const response = await (input.fetchImpl ?? fetch)(`${input.baseUrl ?? ""}${PARTNER_OAUTH_REGISTER_ENDPOINT}`, {',
    '    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },',
    '    body: JSON.stringify({ client_name: input.client_name, redirect_uris: input.redirect_uris, ...(input.scope ? { scope: input.scope } : {}) }),',
    '  });',
    '  const body = await response.json() as PartnerOAuthClientMetadata & { code?: string; message?: string; correlationId?: string };',
    '  if (!response.ok) throw new PartnerApiError(response.status, body);',
    '  return body;',
    '}',
    '',
    'export async function exchangePartnerCode(options: { grantId?: string; clientId?: string; code: string; codeVerifier?: string; redirectUri?: string; baseUrl?: string; fetchImpl?: typeof fetch }): Promise<PartnerTokenResponse> {',
    '  const response = await (options.fetchImpl ?? fetch)(`${options.baseUrl ?? ""}${PARTNER_API_BASE}/oauth/token`, {',
    '    method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json", "X-LedgerFlow-Request": "1" },',
    '    body: JSON.stringify({ grant_type: "authorization_code", ...(options.grantId ? { grant_id: options.grantId } : {}), ...(options.clientId ? { client_id: options.clientId } : {}), code: options.code, ...(options.codeVerifier ? { code_verifier: options.codeVerifier } : {}), ...(options.redirectUri ? { redirect_uri: options.redirectUri } : {}) }),',
    '  });',
    '  const body = await response.json() as PartnerTokenResponse & { code?: string; message?: string; correlationId?: string };',
    '  if (!response.ok) throw new PartnerApiError(response.status, body);',
    '  return body;',
    '}',
    '',
    'export function createPartnerClient(options: PartnerClientOptions): PartnerClient {',
    '  const baseUrl = options.baseUrl ?? "";',
    '  const doFetch = options.fetchImpl ?? fetch;',
    '  async function request<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {',
    '    const headers: Record<string, string> = {',
    '      Authorization: `Bearer ${options.accessToken}`,',
    '      Accept: "application/json",',
    '      [AGENT_PARTNER_VERSION_HEADER]: options.contractVersion ?? PARTNER_CONTRACT_VERSION,',
    '      ...(options.correlationId ? { [AGENT_PARTNER_ERROR_HEADER]: options.correlationId } : {}),',
    '      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),',
    '      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),',
    '    };',
    '    const response = await doFetch(`${baseUrl}${PARTNER_API_BASE}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });',
    '    const text = await response.text();',
    '    let parsed: unknown = {};',
    '    try { parsed = text ? JSON.parse(text) : {}; } catch { /* keep the refusal status */ }',
    '    if (!response.ok) throw new PartnerApiError(response.status, parsed as { code?: string; message?: string; correlationId?: string; retryable?: boolean; details?: unknown });',
    '    return parsed as T;',
    '  }',
    '  return {',
    '    capabilities: () => request<PartnerCapabilities>("GET", "/capabilities"),',
    '    getProfitAndLoss: (params = {}) => {',
    '      const query = new URLSearchParams();',
    '      if (params.startDate) query.set("startDate", params.startDate);',
    '      if (params.endDate) query.set("endDate", params.endDate);',
    '      if (params.basis) query.set("basis", params.basis);',
    '      const suffix = query.toString();',
    '      return request<Record<string, unknown>>("GET", `/reports/profit-and-loss${suffix ? `?${suffix}` : ""}`);',
    '    },',
    '    getBalanceSheet: (params = {}) => {',
    '      const query = new URLSearchParams();',
    '      if (params.endDate) query.set("endDate", params.endDate);',
    '      if (params.asOfDate) query.set("asOfDate", params.asOfDate);',
    '      if (params.basis) query.set("basis", params.basis);',
    '      const suffix = query.toString();',
    '      return request<Record<string, unknown>>("GET", `/reports/balance-sheet${suffix ? `?${suffix}` : ""}`);',
    '    },',
    '    getTrialBalance: (params = {}) => {',
    '      const query = new URLSearchParams();',
    '      if (params.asOfDate) query.set("asOfDate", params.asOfDate);',
    '      if (params.endDate) query.set("endDate", params.endDate);',
    '      const suffix = query.toString();',
    '      return request<Record<string, unknown>>("GET", `/reports/trial-balance${suffix ? `?${suffix}` : ""}`);',
    '    },',
    '    getCashFlow: (params = {}) => {',
    '      const query = new URLSearchParams();',
    '      if (params.startDate) query.set("startDate", params.startDate);',
    '      if (params.endDate) query.set("endDate", params.endDate);',
    '      const suffix = query.toString();',
    '      return request<Record<string, unknown>>("GET", `/reports/cash-flow${suffix ? `?${suffix}` : ""}`);',
    '    },',
    '    readBooks: (read, input) => request("POST", `/books/${encodeURIComponent(read)}`, input),',
    '    findAction: words => request("POST", "/actions/find", { words }),',
    '    prepareDrafts: (steps, idempotencyKey) => request("POST", "/drafts", { steps }, idempotencyKey),',
    '    ask: questions => request("POST", "/questions", { questions }),',
    '    submitEvidence: (input, idempotencyKey) => request<Record<string, unknown>>("POST", "/evidence", input, idempotencyKey),',
    '    proposeBill: (input, idempotencyKey) => request<Record<string, unknown>>("POST", "/proposals/bill", input, idempotencyKey),',
    '    requestWork: (input, idempotencyKey) => request<Record<string, unknown>>("POST", "/work-requests", input, idempotencyKey),',
    '    reportProblem: input => request<Record<string, unknown>>("POST", "/support-reports", input),',
    '    saveProgress: input => request<Record<string, unknown>>("POST", "/runs", input),',
    '    statusByKey: idempotencyKey => request<Record<string, unknown>>("GET", "/status/by-key", undefined, idempotencyKey),',
    '    listStatus: (query = {}) => {',
    '      const search = new URLSearchParams();',
    '      if (query.cursor) search.set("cursor", query.cursor);',
    '      if (query.limit) search.set("limit", String(query.limit));',
    '      const suffix = search.toString();',
    '      return request<{ items: PartnerStatusView[]; nextCursor: string | null }>("GET", `/status${suffix ? `?${suffix}` : ""}`);',
    '    },',
    '    getStatus: (id) => request<PartnerStatusView>("GET", `/status/${encodeURIComponent(id)}`),',
    '    mcpUrl: () => `${baseUrl}${PARTNER_MCP_ENDPOINT}`,',
    '  };',
    '}',
    '',
  ].join('\n').replace("[AGENT_PARTNER_VERSION_HEADER]", `[${JSON.stringify(AGENT_PARTNER_VERSION_HEADER)}]`).replace("[AGENT_PARTNER_ERROR_HEADER]", `[${JSON.stringify(AGENT_PARTNER_ERROR_HEADER)}]`);
  return {
    'sdk/partner-contract.generated.json': `${safeJson(contract)}\n`,
    'sdk/partner-contract-fixtures.generated.json': `${safeJson(fixtures)}\n`,
    'sdk/partner-client.generated.ts': client,
  };
}

/**
 * Writes every artifact, and removes a generated file whose command no longer exists so a renamed or
 * deleted command cannot leave a stale module behind.
 */
export function writeCommandArtifacts(root = ROOT): string[] {
  const files = renderCommandArtifacts();
  for (const [relativePath, content] of Object.entries(files)) {
    const destination = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, content);
  }
  for (const directory of ['src/lib/commandSchemas.generated', 'src/lib/commandManifests.generated']) {
    const keep = new Set(Object.keys(files).filter(file => file.startsWith(`${directory}/`)).map(file => path.basename(file)));
    const dir = path.join(root, directory);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      if (name.endsWith('.ts') && !keep.has(name)) fs.rmSync(path.join(dir, name));
    }
  }
  return Object.keys(files);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  for (const file of writeCommandArtifacts()) console.log(`Generated ${file}`);
}
