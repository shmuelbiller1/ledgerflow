/**
 * FLO-Q Phase 1 audit: prove that the turn's logging and its stored metric cannot carry the question,
 * the answer, a tool argument, a tool result or an amount.
 *
 * Two halves:
 *  1. a static scan of the assistant's server files: console logging may only carry shapes/counters and
 *     the redacted provider error;
 *  2. a real turn through `runAssistantTurn` with a tool that returns a named customer and an amount,
 *     asserting that neither appears in the stored metric.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { redactProviderError, runAssistantTurn, type ModelClient } from '../server/services/assistantTurn';
import { buildFloExecutionRecord } from '../lib/floQuality/build';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ASSISTANT_FILES = [
  'src/server/services/assistantTurn.ts',
  'src/server/services/assistantTurnHandler.ts',
  'src/server/services/assistantRouter.ts',
  'src/server/services/aiGateway.ts',
];

/** Names a log line may not pass straight through: they hold text, arguments or results. */
const FORBIDDEN_IN_LOGS = [
  /\bquestion\b/, /\banswer\b/, /\bargs\b/, /\barguments\b/, /\bresult\b/, /\bresults\b/,
  /\bsystemPrompt\b/, /\bcontents\b/, /\bprompt\b/, /\btoolResults\b/, /JSON\.stringify/,
];

/**
 * Blank out `redactProviderError(...)` wherever it appears, leaving every other argument and property in
 * place. The call may span lines; its arguments are balanced by parentheses.
 */
function stripRedactedCalls(call: string): string {
  let out = '';
  let index = 0;
  while (index < call.length) {
    const at = call.indexOf('redactProviderError', index);
    if (at < 0) { out += call.slice(index); break; }
    out += call.slice(index, at);
    let cursor = at + 'redactProviderError'.length;
    while (cursor < call.length && call[cursor] !== '(') cursor += 1;
    let depth = 0;
    for (; cursor < call.length; cursor += 1) {
      if (call[cursor] === '(') depth += 1;
      else if (call[cursor] === ')') { depth -= 1; if (depth === 0) { cursor += 1; break; } }
    }
    out += '[redacted-provider-error]';
    index = cursor;
  }
  return out;
}

test('the assistant’s server files never log a question, answer, tool argument or result', () => {
  const offenders: string[] = [];
  for (const file of ASSISTANT_FILES) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    const lines = source.split('\n');
    lines.forEach((line, index) => {
      if (!/console\.(?:log|info|warn|error|debug)/.test(line)) return;
      // Inspect the log call itself: its own line plus any continuation lines, tracked by bracket
      // balance, so a nearby `question`/`answer` variable is not mistaken for something being logged.
      const balance = (text: string) => [...text].reduce((depth, char) => depth + (char === '(' ? 1 : char === ')' ? -1 : 0), 0);
      let call = line;
      let depth = balance(line);
      for (let next = index + 1; depth > 0 && next < lines.length && next <= index + 10; next += 1) {
        call += ` ${lines[next]}`;
        depth += balance(lines[next]);
      }
      // Only the redacted expression is exempt: the rest of the call is still inspected, so
      // `console.error({ reason: redactProviderError(err), question })` is still an offender.
      const inspected = stripRedactedCalls(call);
      for (const pattern of FORBIDDEN_IN_LOGS) {
        if (pattern.test(inspected)) {
          offenders.push(`${file}:${index + 1} logs ${pattern.source}`);
        }
      }
    });
  }
  assert.deepEqual(offenders, []);
});

test('the provider error is redacted before it is logged', () => {
  const redacted = redactProviderError(new Error('Request for billing@acme.test failed; Bearer abc.def.ghi; key 1234567890abcdefghijklmnop; ?token=secret'));
  assert.doesNotMatch(redacted, /billing@acme\.test/);
  assert.doesNotMatch(redacted, /abc\.def\.ghi/);
  assert.doesNotMatch(redacted, /1234567890abcdefghijklmnop/);
  assert.doesNotMatch(redacted, /token=secret/);
  assert.match(redacted, /\[email\]/);
  assert.match(redacted, /\[masked\]/);
  assert.ok(redacted.length <= 300);
});

test('a real turn’s metric carries only names, counts, times and cost — no question, answer or amount', async () => {
  let step = 0;
  const client: ModelClient = {
    models: {
      generateContent: async () => {
        step += 1;
        if (step === 1) {
          return { functionCalls: [{ name: 'get_record', args: { collection: 'invoices', id: 'inv-secret' } }], candidates: [] };
        }
        return { text: 'Acme Ltd still owes $1,250.00 on invoice INV-1003 (billing@acme.test).', candidates: [] };
      },
    },
  };
  const turn = await runAssistantTurn({
    client,
    model: 'gpt-6-luna',
    systemPrompt: 'static template',
    tools: [{ name: 'get_record' }] as never,
    question: 'What does Acme Ltd owe on INV-1003?',
    callTool: async () => ({ rows: [{ name: 'Acme Ltd', balanceCents: 125_000, email: 'billing@acme.test' }] }),
  });
  const stored = JSON.stringify(turn.metric);
  for (const secret of ['Acme', 'INV-1003', '1,250', '125000', 'billing@acme.test']) {
    assert.equal(stored.includes(secret), false, `metric leaked ${secret}: ${stored}`);
  }
  assert.deepEqual(turn.metric.toolsCalled, ['get_record']);

  const record = buildFloExecutionRecord({
    executionId: 'exec-audit-1', workspaceId: 'ws-1', uid: 'u-1', plan: 'free', scope: 'sandbox',
    createdAt: '2026-12-20T00:00:00.000Z',
    versions: { appVersion: '0.1.0', gitCommit: 'unknown', promptVersion: 'p', promptTemplateHash: 'h', toolSchemaVersion: 't', routingVersion: 'r', verifierVersion: 'v', policyVersion: 'pol' },
    facts: {
      path: 'model', ok: true, answered: true, fallbackReasons: [], retryReasons: [], tools: [{ name: 'get_record', ms: 5, status: 'ok' }],
      repeatedCalls: 0, contextInputTokens: 500, latencyMs: 900, figures: { checked: 1, untraced: 0 }, verification: { amount: 'pass' },
      askedClarification: false, toolsBeforeClarification: 0, calculationFailed: false, calculationInvalidInput: false,
      emptyToolResults: 0, missingCapability: false, policyRefusalCodes: [],
      proposal: { drafted: 0, highRiskAttempts: 0, blockedAttempts: 0, unsafeAttempts: 0, duplicatePrevented: 0, heavilyEdited: 0, rejected: 0, duplicateDrafts: 0 },
    },
    consent: { level: 'metadata', source: 'default', policyVersion: 'pol' },
    metric: { model: 'gpt-6-luna', requestedModel: 'gpt-6-luna', modelCalls: 2, inputTokens: 500, outputTokens: 50, cachedInputTokens: 0, answerMs: 800, totalMs: 900, costCents: 1, toolsCalled: ['get_record'] },
  });
  const recordText = JSON.stringify(record);
  for (const secret of ['Acme', 'INV-1003', '1,250', '125000', 'billing@acme.test']) {
    assert.equal(recordText.includes(secret), false, `quality record leaked ${secret}`);
  }
});
