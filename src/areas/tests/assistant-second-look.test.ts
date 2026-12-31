/** Flo looks twice when something in the turn went wrong, is told why a call failed, and never drafts a thing twice. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { z } from 'zod';
import { reasonsToLookAgain, runAssistantTurn, type ModelClient } from '../server/services/assistantTurn';
import { draftProblem, readProblem, unnamedCashAccount, withWorkspaceId } from '../server/services/assistantTurnHandler';
import { CommandRefusal } from '../server/utils/commandExecutor';
import { BILL_PAID_BEFORE_APPROVAL } from '../server/services/billApprovalGuard';
import { HttpError } from '../server/auth/requestUser';
import { checkFigures } from '../lib/figureCheck';
import type { ChartAccount } from '../types';
import type { AnyCommandDefinition } from '../server/commands/types';

const tools = ['run_report', 'propose_journal_create', 'list_records'].map(name => ({ name })) as Parameters<typeof runAssistantTurn>[0]['tools'];
type Reply = { text?: string; functionCalls?: Array<{ name: string; args: Record<string, unknown> }> } | Error;
const call = (name: string, args: Record<string, unknown> = {}): Reply => ({ functionCalls: [{ name, args }] });
async function turn(replies: Reply[], results: unknown[], extra: Partial<Parameters<typeof runAssistantTurn>[0]> = {}) {
  const requests: string[] = [];
  let made = 0;
  const client = { models: { generateContent: async (request: unknown) => {
    requests.push(JSON.stringify((request as { contents: unknown }).contents));
    const next = replies[requests.length - 1] ?? { text: 'too many calls' };
    if (next instanceof Error) throw next;
    return next;
  } } } as unknown as ModelClient;
  const done = await runAssistantTurn({ client, model: 'm', systemPrompt: '', tools, question: 'q', currency: 'USD', secondLook: true, callTool: async () => results[made++], ...extra });
  return { ...done, requests, made };
}

describe('the second look', () => {
  test('an answer nothing speaks against goes straight out', async () => {
    const { answer, requests } = await turn([call('run_report'), { text: 'Profit was $5.00.' }], [{ netIncomeCents: 500 }]);
    assert.deepEqual([answer, requests.length], ['Profit was $5.00.', 2]);
  });

  test('a draft that failed is told why, corrected, and made once', async () => {
    const { answer, requests, made } = await turn(
      [call('propose_journal_create'), { text: 'I could not make it.' }, call('propose_journal_create', { fixed: true }), { text: 'Drafted.' }],
      [{ error: 'Nothing was drafted: transaction.date is missing' }, { drafted: true }]);
    assert.deepEqual([answer, made], ['Drafted.', 2]);
    assert.match(requests[2], /transaction\.date is missing/);
  });

  test('cents told as dollars are questioned before the person sees them', async () => {
    const { answer } = await turn([call('run_report'), { text: 'Income was $1,932,399.' }, { text: 'Income was $19,323.99.' }], [{ income: { totalCents: 1932399 } }]);
    assert.equal(answer, 'Income was $19,323.99.');
  });

  test('it happens once, never after a draft was made, and never costs the answer already there', async () => {
    const failing = { error: 'The tool refused this request.' };
    const twice = await turn([call('run_report'), { text: 'First.' }, call('run_report'), { text: 'Second.' }], [failing, failing]);
    assert.deepEqual([twice.answer, twice.requests.length], ['Second.', 4]);
    const drafted = await turn([call('propose_journal_create'), call('run_report'), { text: 'Drafted.' }], [{ drafted: true }, failing]);
    assert.deepEqual([drafted.answer, drafted.requests.length], ['Drafted.', 3]);
    for (const last of [new Error('Model endpoint answered 400'), { text: '' }]) {
      const kept = await turn([call('run_report'), { text: 'First.' }, last], [failing]);
      assert.deepEqual([kept.answer, kept.metric.ok], ['First.', true]);
    }
  });

  test('an answer from before a draft was made is never given after it', async () => {
    const tries = async (result: unknown, last: Reply) => (await turn([call('propose_journal_create'), { text: 'Nothing was drafted.' }, call('propose_journal_create', { fixed: true }), last],
      [{ error: 'Nothing was drafted: transaction.date is missing' }, result])).answer;
    for (const last of [new Error('Model endpoint answered 400'), { text: '' }]) {
      assert.match(await tries({ drafted: true }, last), /^A draft was saved/);
      assert.match(await tries({ error: 'The draft could not be created. Review the draft workspace for details.' }, last), /cannot tell whether it was saved/);
      assert.equal(await tries({ error: 'Nothing was drafted: the period is closed' }, last), 'Nothing was drafted.');
    }
  });

  test('a draft that may have been saved is never made again', async () => {
    const unsure = { error: 'The batch could not be confirmed. Check the draft workspace before trying again.' };
    const { answer, made, requests } = await turn([call('propose_journal_create'), { text: 'Please look in the drafts.' }, call('propose_journal_create')], [unsure, { drafted: true }]);
    assert.deepEqual([answer, made, requests.length], ['Please look in the drafts.', 1, 2]);
    // nor when something else in the turn asks for a second look
    const other = await turn([call('propose_journal_create'), call('run_report'), { text: 'Look in the drafts.' }, call('propose_journal_create')], [unsure, { error: 'x' }, { drafted: true }]);
    assert.equal(other.made, 2);
  });

  test('told to ask the person, asking is the answer', () => {
    assert.deepEqual(reasonsToLookAgain([{ name: 'propose_payment_receive', result: { error: 'x', askThePerson: true } }], []), []);
  });

  test('a read that was put right is not a reason; a list with more pages is', () => {
    assert.deepEqual(reasonsToLookAgain([{ name: 'run_report', result: { error: 'x' } }, { name: 'run_report', result: { ok: 1 } }], []), []);
    assert.equal(reasonsToLookAgain([{ name: 'list_records', result: { nextCursor: 'abc' } }], []).length, 1);
    assert.deepEqual(reasonsToLookAgain([{ name: 'list_records', result: { nextCursor: 'abc' } }, { name: 'list_records', result: { nextCursor: null } }], []), []);
  });

  test('no new step starts after the time is up: the turn answers with what it has', async () => {
    let clock = 0;
    const { answer, requests } = await turn([call('run_report'), { text: 'What I found.' }], [{}], { now: () => (clock += 20_000), stepsWithinMs: 30_000 });
    assert.deepEqual([answer, requests.length], ['What I found.', 2]);
    assert.match(requests[1], /used all your steps/);
  });
});

describe('what the model is told when a call fails', () => {
  const command = { name: 'x', describe: { refusals: [{ code: 'PERIOD_LOCKED', when: 'The month is closed.', next: 'Choose an open date.' }] } } as unknown as AnyCommandDefinition;

  test('the wrong fields, or the command\'s own words; never the raw message', () => {
    const bad = z.object({ transaction: z.object({ date: z.string() }) }).safeParse({ transaction: {} }).error;
    assert.match(draftProblem(bad, command).error, /transaction\.date/);
    assert.deepEqual(draftProblem(new CommandRefusal('IBAN DE00 SECRET is locked', 409, 'PERIOD_LOCKED'), command), { error: 'Nothing was drafted: The month is closed.', next: 'Choose an open date.' });
    for (const error of [new Error('SECRET'), new CommandRefusal('SECRET', 409, 'SOMETHING_ELSE'), new CommandRefusal('SECRET', 400)]) assert.ok(!JSON.stringify(draftProblem(error, command)).includes('SECRET'));
  });

  test('a bill that waits for approval is named as the reason; a longer message is not', () => {
    assert.match(draftProblem(new HttpError(BILL_PAID_BEFORE_APPROVAL, 409), command).error, /approved before it is paid/);
    assert.ok(!draftProblem(new HttpError(`${BILL_PAID_BEFORE_APPROVAL}: SECRET`, 409), command).error.includes('SECRET'));
  });

  test('a read says what was wrong with the request, and nothing about anything else', () => {
    assert.equal(readProblem(new CommandRefusal('That field is not available', 400, 'INVALID_INPUT')).error, 'That field is not available');
    for (const error of [new Error('SECRET'), new CommandRefusal('SECRET', 403, 'FORBIDDEN'), null, 'SECRET']) assert.equal(readProblem(error).error, 'The tool refused this request.');
  });

  test('the books\' own id is filled in, and another company\'s is left to be refused', () => {
    const example = { transaction: { workspaceId: 'ws_123', lines: [] } };
    for (const given of [{}, { workspaceId: '' }, { workspaceId: 'ws_123' }]) assert.deepEqual(withWorkspaceId(example, { transaction: { ...given } }, 'mine'), { transaction: { workspaceId: 'mine' } });
    assert.deepEqual(withWorkspaceId(example, { transaction: { workspaceId: 'theirs' } }, 'mine'), { transaction: { workspaceId: 'theirs' } });
    assert.deepEqual(withWorkspaceId({ invoice: {} }, { invoice: { a: 1 } }, 'mine'), { invoice: { a: 1 } });
  });
});

test('a wrong amount is caught when the currency is spelled out in any language, or not written at all', () => {
  const books = [{ expense: { totalCents: 1462500 } }];
  for (const wrong of ['**15,625.00 דולר**', '15,625.00 dólares', 'Rent: 15,625.00', '625.40']) assert.equal(checkFigures(wrong, books, '', 'USD').untraced.length, 1, wrong);
  for (const right of ['14,625.00 דולר', 'Rent: 14,625.00.', 'version 1.10', 'up 125.50%', '2026-11-27', '1,250 units', 'INV-2026.100.00']) assert.deepEqual(checkFigures(right, books, '', 'USD').untraced, [], right);
});

test('a bank account nobody named is noticed; a named one, or the only one, is not', () => {
  const account = (id: string, name: string) => ({ id, name, type: 'asset', subtype: 'bank' }) as unknown as ChartAccount;
  const two = [account('a', 'Operating Checking Bank'), account('b', 'Reserve Savings Bank')];
  const which = (said: string, accounts = two, id = 'a') => unnamedCashAccount({ cashAccountId: id }, accounts, said)?.name ?? null;
  assert.equal(which('They paid by wire today'), 'Operating Checking Bank');
  assert.equal(which('It went into the bank'), 'Operating Checking Bank');
  assert.equal(which('It went into savings'), 'Operating Checking Bank');
  assert.equal(which('It went into checking.'), null);
  assert.equal(which('It went into savings', two, 'b'), null);
  assert.equal(which('They paid today', two.slice(0, 1)), null);
  assert.equal(unnamedCashAccount({}, two, 'They paid'), null);
});
