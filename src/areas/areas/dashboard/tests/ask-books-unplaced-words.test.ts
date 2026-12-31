/**
 * HARD-1: a word the reader cannot place stops the answer. "How much did rent cost us this year?" answered with every
 * expense in the company, because no account is called exactly "rent" and the word was dropped without a sign.
 */
import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import { readQuestion } from '../lib/askBooks';
import { wordCodeAnswer, type CodeRoute } from '../server/services/assistantRouter';
import type { ChartAccount, DimensionDefinition, DimensionNode } from '../types';

const account = (id: string, name: string, type: string) => ({ id, name, type }) as unknown as ChartAccount;
const accounts = [
  account('rent', 'Warehouse & Office Rent', 'expense'), account('pay', 'Payroll', 'expense'), account('util', 'Utilities', 'expense'),
  account('goods', 'Product Sales', 'revenue'), account('fees', 'Service Fees', 'revenue'), account('cash', 'Cash', 'asset'),
];
const dimensions = [{ id: 'location', name: 'Location' }] as unknown as DimensionDefinition[];
const nodes = [{ id: 'HLC', dimensionId: 'location', description: 'Hillcrest' }] as unknown as DimensionNode[];
const read = (question: string) => readQuestion(question, { accounts, dimensions, nodes, today: '2026-11-27' });
const spending = ['pay', 'rent', 'util'], income = ['fees', 'goods'];
const ids = (question: string) => [...(read(question).filter?.accountIds ?? [])].sort();

describe('HARD-1: ask the books never drops a word it did not understand', () => {
  test('an account that is not called that: no figure, the word is said, and the likely account is offered', () => {
    for (const question of ['How much did rent cost us this year?', 'How much rent did the Hillcrest branch cost us this year?']) {
      const reading = read(question);
      assert.equal(reading.filter, null, question);
      assert.match(reading.problem!, /"rent"/);
      assert.match(reading.problem!, /Warehouse & Office Rent/);
    }
  });

  test('something the books have no account for: no figure and no made-up suggestion', () => {
    for (const [question, word] of [
      ['How much did marketing cost us this year?', 'marketing'], ['How much did we spend on lawyers in 2026?', 'lawyers'],
      ['What were sales to Northwind this year?', 'northwind'], ['How much did we spend in March?', 'march'], ['What was our highest expense this year?', 'highest'],
      ['כמה שילמנו השנה על שכירות?', 'שכירות'],
    ]) {
      const reading = read(question);
      assert.equal(reading.filter, null, question);
      assert.ok(reading.problem!.includes(`"${word}"`), `${question}: ${reading.problem}`);
      assert.doesNotMatch(reading.problem!, /did you mean/i, question);
    }
  });

  test('the shortcut states no figure for such a question, so the model answers', () => {
    const question = 'How much did marketing cost us this year?';
    const route: CodeRoute = { tool: 'ask_books', args: { question }, template: 'figure' };
    assert.equal(wordCodeAnswer(route, { reading: read(question), answer: { answerCents: 52_041_650 } }, 'USD'), null);
  });

  test('plain questions about all spending or all income still answer', () => {
    for (const question of ['How much did we spend this year?', 'What were our total expenses last month?', 'How much have we spent so far this year?',
      'What did everything cost us in October 2026?', 'How much did the business spend in 2025 in total?', 'כמה הוצאנו השנה?']) {
      assert.deepEqual(ids(question), spending, question);
      assert.equal(read(question).problem, null, question);
    }
    for (const question of ['What was my income in Q1 2026?', 'How much did we earn this year?', 'What were my sales this month?', 'What is our revenue year to date?']) {
      assert.deepEqual(ids(question), income, question);
      assert.equal(read(question).problem, null, question);
    }
  });

  test('a branch, with or without the word "branch", still answers for that branch', () => {
    for (const question of ['How much did the Hillcrest branch spend this year?', 'What were expenses in Hillcrest this year?', 'How much did location Hillcrest cost us in 2026?']) {
      const reading = read(question);
      assert.deepEqual(reading.filter?.label, { dimensionId: 'location', value: 'HLC' }, question);
      assert.equal(reading.problem, null, question);
    }
  });

  test('an account named as the chart has it answers; another word next to it is listed, so the shortcut stays silent', () => {
    assert.deepEqual(ids('How much did we spend on Warehouse & Office Rent this year?'), ['rent']);
    assert.equal(read('What is my cash balance?').problem, null);
    const two = read('How much did Payroll and marketing cost this year?');
    assert.deepEqual(two.filter?.accountIds, ['pay']);
    assert.deepEqual(two.unread, ['marketing']);
    const route: CodeRoute = { tool: 'ask_books', args: { question: 'x' }, template: 'figure' };
    assert.equal(wordCodeAnswer(route, { reading: two, answer: { answerCents: 1 } }, 'USD'), null);
  });

  test('a branch left out is understood: "excluding Hillcrest" still answers', () => {
    assert.equal(read('What did we spend this year excluding Hillcrest?').filter?.labels, 'location!=HLC');
  });
});
