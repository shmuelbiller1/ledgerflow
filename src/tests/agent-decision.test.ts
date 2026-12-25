import test from 'node:test';
import assert from 'node:assert/strict';
import { decisionOf, withDecision } from '../server/services/agentDecision';

const step = (status: string, changedByPerson?: true) => ({ stepId: status, action: 'journal.create', title: 't', lines: [], status, ...(changedByPerson ? { changedByPerson } : {}) });

test('OR-8: one word for what the person decided, for every kind of work', () => {
  assert.equal(decisionOf('accepted', [step('accepted'), step('accepted')]), 'accepted');
  assert.equal(decisionOf('accepted', [step('accepted', true)]), 'accepted_with_changes');
  assert.equal(decisionOf('decided', [step('accepted'), step('rejected')]), 'partly_accepted');
  assert.equal(decisionOf('decided', [step('undone'), step('rejected')]), 'undone');
  assert.equal(decisionOf('rejected', [step('rejected')]), 'rejected');
  assert.equal(decisionOf('awaiting_person_review', [step('accepted'), step('closed_month')]), 'waiting');
  assert.equal(decisionOf('awaiting_accountant_review'), 'waiting');
  assert.equal(decisionOf('accepted'), 'accepted');
  assert.equal(decisionOf('submitted'), null, 'nobody was asked to decide yet');
  const questions = withDecision({ id: 'questions', kind: 'questions', status: 'waiting', createdAt: '', updatedAt: '' });
  assert.equal(questions.decision, undefined);
});
