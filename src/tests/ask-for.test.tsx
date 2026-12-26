/** EASE P-3: the app's own question window: what was typed, null when closed, and too short an answer said under the field. */
import './helpers/dom';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { useAuthStore } from '../stores/useAuthStore';
import { setComponentWorkspace } from './helpers/componentFixtures';
import { askFor } from '../areas/platform/ui/askFor';
import { answerQuestion } from './helpers/answerQuestion';

test('answers with the words typed, without the spaces around them', async () => {
  const asked = askFor({ title: 'What should change? (optional)', button: 'Send back' });
  assert.equal(await answerQuestion('  Wrong month '), 'What should change? (optional)');
  assert.equal(await asked, 'Wrong month');
  assert.equal(document.querySelector('[role="dialog"]'), null, 'nothing is left on the page');
});
test('an empty answer is an answer when nothing is demanded; closing is not', async () => {
  const empty = askFor({ title: 'Why?', button: 'Send' });
  await answerQuestion('');
  assert.equal(await empty, '');
  const closed = askFor({ title: 'Why?', button: 'Send' });
  fireEvent.keyDown(await screen.findByRole('textbox', { name: 'Why?' }), { key: 'Escape' });
  assert.equal(await closed, null);
  await waitFor(() => assert.equal(document.querySelector('[role="dialog"]'), null));
});
test('too short: the reason stands under the field, and the window stays', async () => {
  const asked = askFor({ title: 'Suspend this account?', label: 'Reason', button: 'Suspend', least: { letters: 8, problem: 'At least 8 letters' } });
  await answerQuestion('short');
  const field = screen.getByRole('textbox', { name: 'Reason' });
  assert.equal(document.getElementById(field.getAttribute('aria-describedby')!)?.textContent, 'At least 8 letters');
  await answerQuestion('long enough');
  assert.equal(await asked, 'long enough');
});
test('another company was opened: the question goes away unanswered', async () => {
  setComponentWorkspace('owner');
  const asked = askFor({ title: 'What should change?', button: 'Send back' });
  await screen.findByRole('textbox', { name: 'What should change?' });
  useAuthStore.setState({ currentWorkspaceId: 'another-company' });
  assert.equal(await asked, null);
  await waitFor(() => assert.equal(document.querySelector('[role="dialog"]'), null));
});
