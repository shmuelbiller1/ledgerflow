/**
 * FLO-14: voice input on phones. The microphone button uses the browser's speech recognition where it
 * exists (appending the spoken words to the question for the person to check), and is hidden entirely
 * where the browser has no such API — it never breaks the question box.
 */
import './helpers/dom';
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import VoiceInputButton from '../components/intelligence/VoiceInputButton';

type ResultEvent = { resultIndex: number; results: ArrayLike<{ 0: { transcript: string } }> };

class FakeSpeechRecognition {
  lang = '';
  continuous = false;
  interimResults = false;
  onresult: ((event: ResultEvent) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start() {
    (globalThis as Record<string, unknown>).__lastRecognition = this;
  }
  stop() {
    this.onend?.();
  }
  abort() {}
}

function installRecognition() {
  (window as unknown as Record<string, unknown>).SpeechRecognition = FakeSpeechRecognition;
}
function uninstallRecognition() {
  (window as unknown as Record<string, unknown>).SpeechRecognition = undefined;
}
function lastRecognition(): FakeSpeechRecognition {
  return (globalThis as Record<string, unknown>).__lastRecognition as FakeSpeechRecognition;
}

afterEach(() => {
  cleanup();
  uninstallRecognition();
  delete (globalThis as Record<string, unknown>).__lastRecognition;
});

test('hidden when the browser has no speech recognition', () => {
  uninstallRecognition();
  const onChange = () => {};
  render(<VoiceInputButton value="" onChange={onChange} language="en" />);
  assert.equal(screen.queryByRole('button', { name: 'Speak your question' }), null, 'button must not render without an API');
});

test('appends recognised words to the question, in English', () => {
  installRecognition();
  const seen: string[] = [];
  render(<VoiceInputButton value="Pay " onChange={(next) => seen.push(next)} language="en" />);
  const button = screen.getByRole('button', { name: 'Speak your question' });
  act(() => { fireEvent.click(button); });
  // While listening the label and pressed state change.
  assert.ok(screen.getByRole('button', { name: 'Stop voice input' }), 'button should show the listening label');
  assert.equal(lastRecognition().lang, 'en-US');
  act(() => { lastRecognition().onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'rent' } }] }); });
  assert.deepEqual(seen, ['Pay rent'], 'recognised words are appended to the existing question');
});

test('starts a Hebrew recognition in a Hebrew locale', () => {
  installRecognition();
  const onChange = () => {};
  render(<VoiceInputButton value="" onChange={onChange} language="he" />);
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Speak your question' })); });
  assert.equal(lastRecognition().lang, 'he-IL');
});

test('disabled while the form is busy', () => {
  installRecognition();
  render(<VoiceInputButton value="" onChange={() => {}} language="en" disabled />);
  assert.equal(screen.getByRole('button', { name: 'Speak your question' }).hasAttribute('disabled'), true);
});
