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
  assert.equal(screen.queryByRole('button', { name: 'Speak a question' }), null, 'button must not render without an API');
});

test('appends recognised words to the question, in English', () => {
  installRecognition();
  const seen: string[] = [];
  render(<VoiceInputButton value="Pay " onChange={(next) => seen.push(next)} language="en" />);
  const button = screen.getByRole('button', { name: 'Speak a question' });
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
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Speak a question' })); });
  assert.equal(lastRecognition().lang, 'he-IL');
});

test('disabled while the form is busy', () => {
  installRecognition();
  render(<VoiceInputButton value="" onChange={() => {}} language="en" disabled />);
  assert.equal(screen.getByRole('button', { name: 'Speak a question' }).hasAttribute('disabled'), true);
});

/** A question box whose text the test controls, like the assistant's. */
function Box({ initial = '', disabled = false }: { initial?: string; disabled?: boolean }) {
  const [value, setValue] = React.useState(initial);
  return <>
    <textarea aria-label="Your question" value={value} onChange={e => setValue(e.target.value)} />
    <VoiceInputButton value={value} onChange={setValue} language="en" disabled={disabled} />
  </>;
}
const box = () => screen.getByLabelText('Your question') as HTMLTextAreaElement;

test('typing in the box while listening ends the recording, so a later result cannot replace what was typed (Codex on #1163)', () => {
  installRecognition();
  render(<Box />);
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Speak a question' })); });
  const first = lastRecognition();
  act(() => { first.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'pay rent' } }] }); });
  assert.equal(box().value, 'pay rent');
  act(() => { fireEvent.change(box(), { target: { value: 'pay the rent for March' } }); });
  assert.ok(screen.getByRole('button', { name: 'Speak a question' }), 'no longer listening');
  act(() => { first.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'pay rant' } }] }); });
  assert.equal(box().value, 'pay the rent for March', 'the typed words stay');
});

test('a stopped recording\'s late result does not overwrite a new recording (Codex on #1163)', () => {
  installRecognition();
  render(<Box />);
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Speak a question' })); });
  const old = lastRecognition();
  old.stop = () => {}; // a real recognizer delivers its final result after stop()
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Stop voice input' })); });
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Speak a question' })); });
  const next = lastRecognition();
  assert.notEqual(next, old);
  act(() => { next.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'show sales' } }] }); });
  act(() => { old.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'old words' } }] }); });
  assert.equal(box().value, 'show sales');
});

test('sending while listening stops the microphone (Codex on #1163)', () => {
  installRecognition();
  const { rerender } = render(<Box />);
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Speak a question' })); });
  let stopped = false;
  const rec = lastRecognition();
  rec.abort = () => { stopped = true; };
  rerender(<Box disabled />);
  assert.equal(stopped, true, 'the recognizer was stopped (aborted: nothing more is written)');
  act(() => { rec.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'more' } }] }); });
  assert.equal(box().value, '', 'no words arrive after sending');
});

test('Stop keeps the last words: the final result that arrives after Stop is written (Codex on #1163)', () => {
  installRecognition();
  render(<Box />);
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Speak a question' })); });
  const rec = lastRecognition();
  rec.stop = () => {}; // the browser finishes the audio it already has, then ends
  act(() => { rec.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'pay' } }] }); });
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Stop voice input' })); });
  act(() => { rec.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'pay the rent' } }] }); });
  assert.equal(box().value, 'pay the rent', 'the final words arrive after Stop');
  act(() => { rec.onend?.(); });
  act(() => { rec.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'ghost' } }] }); });
  assert.equal(box().value, 'pay the rent', 'nothing after it has ended');
});

test('typing after Stop, before the final result, keeps the typed words (Codex on #1163)', () => {
  installRecognition();
  render(<Box />);
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Speak a question' })); });
  const rec = lastRecognition();
  rec.stop = () => {};
  act(() => { rec.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'pay' } }] }); });
  act(() => { fireEvent.click(screen.getByRole('button', { name: 'Stop voice input' })); });
  act(() => { fireEvent.change(box(), { target: { value: 'pay the March rent' } }); });
  act(() => { rec.onresult?.({ resultIndex: 0, results: [{ 0: { transcript: 'pay the rent' } }] }); });
  assert.equal(box().value, 'pay the March rent');
});
