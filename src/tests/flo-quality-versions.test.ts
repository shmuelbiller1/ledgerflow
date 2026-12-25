import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { ASSISTANT_SYSTEM_PROMPT } from '../../assistant/systemPrompt.generated';
import {
  deployedCommit, FLO_ROUTING_HASH, FLO_TOOL_SCHEMA_HASH, floVersions, promptTemplateHash, promptVersionFor, sha256Hex,
} from '../lib/floQuality/versions';
import { routeQuestion } from '../server/services/assistantRouter';

/**
 * The pinned tool-schema hash covers each declaration's name *and* its parameter schema, sorted, with
 * description text left out: a renamed or re-typed argument is an incompatible declaration and must move
 * the version, while keeping a description current must not be a false alarm.
 */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([key]) => key !== 'description')
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
};

test('the tool-schema pin matches the declarations; changing them requires a version bump', () => {
  const tools = JSON.parse(fs.readFileSync('assistant/tools.json', 'utf8')) as {
    functionDeclarations: Array<{ name: string; parametersJsonSchema?: unknown; parameters?: unknown }>;
  };
  const declarations = tools.functionDeclarations
    .map(tool => `${tool.name}${canonical(tool.parametersJsonSchema ?? tool.parameters ?? {})}`)
    .sort();
  const hash = createHash('sha256').update(declarations.join('\n')).digest('hex');
  assert.equal(hash, FLO_TOOL_SCHEMA_HASH,
    `Assistant tool declarations changed (this build hashes to ${hash}). Bump FLO_TOOL_SCHEMA_VERSION in src/lib/floQuality/versions.ts and set FLO_TOOL_SCHEMA_HASH to this value.`);
});

/**
 * The router's decisions on a pinned battery. If a change alters any decision the fingerprint moves,
 * which forces the routing version to move with it — that is what makes the recorded version truthful.
 */
const BATTERY = [
  'What is my cash balance?',
  'How much do customers owe me in total?',
  'Show invoice INV-1003',
  'Is invoice INV-1003 paid?',
  'Find the customer Acme Ltd',
  'List my last five payments',
  'What were my sales this month?',
  'What is 4500 / 518500 * 100?',
  'Move all of last month’s office costs to a new project.',
  'Why is my profit lower than last month?',
  'Which month this year had the highest sales, and how much?',
  'מה יתרת המזומנים שלי?',
  '',
];

export function routingFingerprint(): string {
  const decisions = BATTERY.map(question => {
    const decision = routeQuestion(question);
    return decision.path === 'code'
      ? { path: 'code', tool: decision.route.tool, template: decision.route.template }
      : { path: 'model', reason: decision.reason };
  });
  return sha256Hex(JSON.stringify(decisions));
}

test('the routing pin matches the router’s decisions on the pinned battery', () => {
  assert.equal(routingFingerprint(), FLO_ROUTING_HASH,
    'RouteQuestion decisions changed. Bump FLO_ROUTING_VERSION in src/lib/floQuality/versions.ts and update FLO_ROUTING_HASH to this value.');
});

test('prompt version is derived from the static template hash, never from an assembled prompt', () => {
  const template = ASSISTANT_SYSTEM_PROMPT;
  assert.equal(promptTemplateHash(template), sha256Hex(template));
  assert.equal(promptVersionFor(template), `flo-prompt-${sha256Hex(template).slice(0, 12)}`);
  // A different assembled turn (different facts, question, tools) cannot change the template hash.
  const assembledA = `${template}\n\nToday is 2026-12-20.\n\nQuestion: Who owes me money?`;
  const assembledB = `${template}\n\nToday is 2026-12-21.\n\nQuestion: What are my sales?`;
  assert.equal(promptTemplateHash(template), promptTemplateHash(template));
  assert.notEqual(promptTemplateHash(assembledA), promptTemplateHash(template));
  assert.notEqual(promptTemplateHash(assembledB), promptTemplateHash(template));
});

test('every version a turn records is present and carries no prompt or answer text', () => {
  const versions = floVersions({ VERCEL_GIT_COMMIT_SHA: 'abcdef1234567' });
  assert.equal(versions.appVersion, '0.1.0');
  assert.equal(versions.gitCommit, 'abcdef1234567');
  assert.match(versions.promptVersion, /^flo-prompt-[0-9a-f]{12}$/);
  assert.equal(versions.promptTemplateHash.length, 64);
  assert.match(versions.toolSchemaVersion, /^flo-tools-40:[0-9a-f]{8}$/);
  assert.match(versions.routingVersion, /^flo-routing-3:[0-9a-f]{8}$/);
  assert.equal(versions.verifierVersion, 'flo-verifier-2');
  assert.equal(versions.policyVersion, 'flo-policy-1');
  assert.equal(JSON.stringify(versions).includes('Question:'), false);
  assert.equal(deployedCommit({}), 'unknown');
  assert.equal(deployedCommit({ GIT_COMMIT: 'not a commit' }), 'unknown');
});
