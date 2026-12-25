/**
 * G-29: clear assistant refusals. Each server refusal (allowance used, model not configured, busy,
 * and a sandbox review session that has expired) is shown as a plain next step in the reader's language
 * instead of a raw error — in Hebrew with no English left, and in English with no raw code leaking.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { assistantErrorText, assistantTextIn } from '../components/intelligence/assistantText';
import { describeRefusalCode, loadRefusalWords, refusalScopeOf } from '../lib/refusalCodes';
import { describeError } from '../lib/errorRemedies';
import { commandErrorMessage, ServerCommandError } from '../lib/runCommand';

const en = assistantTextIn('en');
const he = assistantTextIn('he');

interface Case {
  code: string;
  /** The English refusal the server sends in its message body. */
  english: string;
  /** A Hebrew marker that must appear once translated. */
  hebrewMarker: string;
}

const cases: Case[] = [
  {
    code: 'ASSISTANT_LIMIT_REACHED',
    english: 'This workspace has used its assistant allowance for this month. Questions the books answer directly (balances, totals, an invoice by number) still work. To ask the assistant more this month, upgrade the plan in Settings → Billing & Plan; the allowance resets on the 1st.',
    hebrewMarker: 'העוזר',
  },
  {
    code: 'ASSISTANT_FAILED_TODAY',
    english: 'The assistant failed too often today in this workspace, so it rests until tomorrow. Nothing was charged for those. Questions the books answer directly (balances, totals, an invoice by number) still work.',
    hebrewMarker: 'העוזר',
  },
  {
    code: 'ASSISTANT_MODEL_UNAVAILABLE',
    english: 'The assistant model is not configured. Questions the books answer directly still work.',
    hebrewMarker: 'העוזר',
  },
  {
    code: 'ASSISTANT_BUSY',
    english: 'The assistant is busy for this workspace. Try again in a moment.',
    hebrewMarker: 'העוזר',
  },
  {
    // what the server really sends for an expired or closed draft (src/server/commands/sandboxReview.ts)
    code: 'SANDBOX_NOT_FOUND',
    english: 'No open sandbox belongs to you in this workspace',
    hebrewMarker: 'העוזר',
  },
];

for (const { code, english, hebrewMarker } of cases) {
  test(`refusal ${code} shows a clear English next step and no raw code`, () => {
    const err = new ServerCommandError(402, 'fallback', { status: 'error', code, message: english });
    const shown = assistantErrorText(err, en, 'en', 'The assistant could not answer.');
    // The plain English next step is shown verbatim…
    assert.ok(shown.includes('Questions the books answer directly') || shown.includes('Try again in a moment') || shown.includes('Open it again from Assistant drafts') || shown.includes('model is not configured'), `expected a plain English refusal, got: ${shown}`);
    // …and the machine code never reaches the reader.
    assert.ok(!shown.includes(code), `raw code ${code} leaked into English text: ${shown}`);
    assert.ok(!/[ֱ-׿]/.test(shown), `Hebrew leaked into English text: ${shown}`);
  });

  test(`refusal ${code} shows the Hebrew next step (no English left) in Hebrew`, () => {
    // The server still sends the English message; the client must translate it.
    const err = new ServerCommandError(402, 'fallback', { status: 'error', code, message: english });
    const shown = assistantErrorText(err, he, 'he', 'The assistant could not answer.');
    assert.ok(shown.includes(hebrewMarker), `expected Hebrew refusal with "${hebrewMarker}", got: ${shown}`);
    assert.ok(!shown.includes(code), `raw code ${code} leaked into Hebrew text: ${shown}`);
    assert.ok(!shown.includes('Questions the books answer directly') && !shown.includes('Try again in a moment') && !shown.includes('Open it again from Assistant drafts') && !shown.includes('model is not configured'), `English leaked into Hebrew text: ${shown}`);
  });
}

test('turn-recovery refusals give a clear Hebrew next step that never leaks the raw code', () => {
  // TURN_IN_PROGRESS, TURN_EXPIRED and TURN_UNCERTAIN can occur for live-read turns that have no
  // draft, so their next step is scope-neutral ("start a new turn"). TURN_MISMATCH is a draft-recovery
  // code and still points at the draft. None may leak the raw machine code.
  for (const code of ['TURN_IN_PROGRESS', 'TURN_EXPIRED', 'TURN_UNCERTAIN']) {
    const shown = assistantErrorText(new ServerCommandError(409, 'internal', { code }), assistantTextIn('he'), 'he', 'The assistant could not answer.');
    assert.match(shown, /פעולה חדשה/, code);
    assert.doesNotMatch(shown, /internal/, code);
  }
  for (const code of ['TURN_MISMATCH']) {
    const shown = assistantErrorText(new ServerCommandError(409, 'internal', { code }), assistantTextIn('he'), 'he', 'The assistant could not answer.');
    assert.match(shown, /טיוטה/, code);
    assert.doesNotMatch(shown, /internal/, code);
  }
});

test('OPEN-068: TURN_UNCERTAIN distinguishes live and sandbox scopes in English, Hebrew, and the shared refusal renderer', async () => {
  await loadRefusalWords();
  const liveErr = new ServerCommandError(503, 'fallback', {
    status: 'error', code: 'TURN_UNCERTAIN', scope: 'live',
    message: 'The answer could not be confirmed. Start a new question to get a fresh answer.',
  });
  const sandboxErr = new ServerCommandError(503, 'fallback', {
    status: 'error', code: 'TURN_UNCERTAIN', scope: 'sandbox',
    message: 'The turn may have drafted changes. Review the draft before starting another turn.',
  });

  assert.equal(refusalScopeOf(liveErr), 'live');
  assert.equal(refusalScopeOf(sandboxErr), 'sandbox');

  // assistantErrorText: EN + HE, both scopes
  const liveEn = assistantErrorText(liveErr, en, 'en', 'The assistant could not answer.');
  assert.match(liveEn, /new question|new turn/i);
  assert.doesNotMatch(liveEn, /draft/i);
  const liveHe = assistantErrorText(liveErr, he, 'he', 'The assistant could not answer.');
  assert.match(liveHe, /פעולה חדשה/);
  assert.doesNotMatch(liveHe, /טיוט/);

  const sandboxEn = assistantErrorText(sandboxErr, en, 'en', 'The assistant could not answer.');
  assert.match(sandboxEn, /review the draft|drafted changes/i);
  const sandboxHe = assistantErrorText(sandboxErr, he, 'he', 'The assistant could not answer.');
  assert.match(sandboxHe, /טיוט/);

  // Older sandbox payload without explicit scope field still routes to sandbox Hebrew guidance via message
  const legacySandboxErr = new ServerCommandError(503, 'fallback', {
    status: 'error', code: 'TURN_UNCERTAIN',
    message: 'The turn may have drafted changes. Review the draft before starting another turn.',
  });
  assert.match(assistantErrorText(legacySandboxErr, he, 'he', 'The assistant could not answer.'), /טיוט/);

  // Shared refusal renderer: describeRefusalCode, describeError, commandErrorMessage
  assert.match(describeRefusalCode('TURN_UNCERTAIN', '', 'en', 'live')!.remedy, /new turn/i);
  assert.doesNotMatch(describeRefusalCode('TURN_UNCERTAIN', '', 'en', 'live')!.remedy, /draft/i);
  assert.match(describeRefusalCode('TURN_UNCERTAIN', '', 'en', 'sandbox')!.remedy, /draft/i);
  assert.match(describeRefusalCode('TURN_UNCERTAIN', '', 'he', 'live')!.remedy, /פעולה חדשה/);
  assert.doesNotMatch(describeRefusalCode('TURN_UNCERTAIN', '', 'he', 'live')!.remedy, /טיוט/);
  assert.match(describeRefusalCode('TURN_UNCERTAIN', '', 'he', 'sandbox')!.remedy, /טיוט/);

  assert.match(describeError(sandboxErr, 'save', 'en').remedy, /draft/i);
  assert.match(describeError(sandboxErr, 'save', 'he').remedy, /טיוט/);
  assert.doesNotMatch(describeError(liveErr, 'save', 'he').remedy, /טיוט/);
  assert.match(commandErrorMessage(sandboxErr, 'en'), /draft/i);
  assert.match(commandErrorMessage(sandboxErr, 'he'), /טיוט/);
  assert.doesNotMatch(commandErrorMessage(liveErr, 'he'), /טיוט/);
});
