/** G-15: the owner's feedback tags are kept on the ticket (server), so they follow the owner to any device. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ticketFeedbackTags, toggledServerTags } from '../lib/feedbackTriage';

test('saved tags on the ticket win over this browser, matched without case; unknown words are not shown as tags', () => {
  const local = { t1: ['Tax' as const] };
  assert.deepEqual(ticketFeedbackTags({ id: 't1', tags: ['bug', 'onboarding', 'other'] }, local), ['Bug', 'Onboarding']);
  assert.deepEqual(ticketFeedbackTags({ id: 't1', tags: [] }, local), [], 'cleared on the server means no tags, not the local ones');
});

test('a ticket the server has no tags for keeps this browser\'s marks', () => {
  assert.deepEqual(ticketFeedbackTags({ id: 't1' }, { t1: ['Tax'] }), ['Tax']);
  assert.deepEqual(ticketFeedbackTags({ id: 't2' }, { t1: ['Tax'] }), []);
});

test('someone who is not platform support sees and switches their own marks, even on a ticket support tagged', () => {
  assert.deepEqual(ticketFeedbackTags({ id: 't1', tags: ['bug'] }, { t1: ['Tax'] }, false), ['Tax']);
});

test('switching a tag gives the full new list in the server\'s lower-case form', () => {
  assert.deepEqual(toggledServerTags(undefined, ['Bug'], 'UX'), ['bug', 'ux'], 'first save starts from what is shown');
  assert.deepEqual(toggledServerTags(['bug', 'ux'], ['Bug', 'UX'], 'Bug'), ['ux']);
});

test('switching a tag keeps tags the screen has no button for (set through the API or the assistant)', () => {
  assert.deepEqual(toggledServerTags(['bug', 'invoices'], ['Bug'], 'Tax'), ['bug', 'invoices', 'tax']);
  assert.deepEqual(toggledServerTags(['bug', 'invoices'], ['Bug'], 'Bug'), ['invoices']);
});
