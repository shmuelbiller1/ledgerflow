import { localeOf } from '../../locales/config';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { useAssistantText } from './assistantText';
import type { UiLanguage } from '../../lib/i18n/uiLanguage';

/** The slice of the Web Speech API we use. Declared locally so the rest of the app need not depend on it. */
interface SpeechRecognitionResultLike {
  0: { transcript: string };
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

/** The constructor, if the browser exposes one. `webkitSpeechRecognition` is the Safari name. */
function getSpeechRecognitionCtor(): SpeechRecognitionCtor | undefined {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

interface VoiceInputButtonProps {
  /** The current question text; the recognised words are appended to it. */
  value: string;
  /** Replaces the question text with `value + recognised words` (the person reviews before sending). */
  onChange: (next: string) => void;
  disabled?: boolean;
  language: UiLanguage;
  /** What is spoken, for a screen that asks for something else than a question. */
  label?: string;
  /** A small icon-only button for the question box in the side panel. */
  iconOnly?: boolean;
}

/**
 * FLO-14: a microphone button in the question box. Where the browser exposes speech recognition it
 * transcribes the spoken words into the question box for the person to check before sending; where it
 * does not (or behind a flag) the button is hidden entirely, so the question box is never broken by it.
 * Nothing is sent: the words land in the textarea, and the existing Send button sends them.
 */
export default function VoiceInputButton({ value, onChange, disabled = false, language, label, iconOnly = false }: VoiceInputButtonProps) {
  const t = useAssistantText();
  const Ctor = getSpeechRecognitionCtor();
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  // The text as it was when recognition started; recognised words are appended to this, never stacked.
  const beforeRef = useRef(value);
  // The text this button last wrote: anything else in the box means the person typed while listening.
  const writtenRef = useRef<string | null>(null);

  // A recording stopped with the Stop button still finishes the words already spoken: the browser delivers
  // its final result after stop() (Codex on #1163), so it may still write until it ends.
  const finishingRef = useRef<SpeechRecognitionLike | null>(null);

  useEffect(() => () => { recognitionRef.current?.abort(); finishingRef.current?.abort(); }, []);

  // Stop button: no new listening, but the last words are kept.
  const stop = useCallback(() => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    finishingRef.current = recognition;
    recognition?.stop();
    setListening(false);
  }, []);

  // Typing or sending: the recording is dropped at once and nothing more is written, so a late result cannot
  // replace what was typed, and the microphone is not left on while a question is sent (Codex on #1163).
  const cancel = useCallback(() => {
    const live = recognitionRef.current ?? finishingRef.current;
    recognitionRef.current = null;
    finishingRef.current = null;
    writtenRef.current = null;
    live?.abort();
    setListening(false);
  }, []);

  useEffect(() => {
    if (!listening && !finishingRef.current) return;
    if (disabled || (writtenRef.current !== null && value !== writtenRef.current)) cancel();
  }, [cancel, disabled, listening, value]);

  const start = useCallback(() => {
    const ctor = getSpeechRecognitionCtor();
    if (!ctor) return;
    // a recording still finishing from the last Stop gives way to the new one
    finishingRef.current?.abort();
    finishingRef.current = null;
    beforeRef.current = value;
    writtenRef.current = value;
    const recognition = new ctor();
    recognition.lang = localeOf(language);
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition && finishingRef.current !== recognition) return;
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      const before = beforeRef.current;
      const joined = transcript ? `${before && !before.endsWith(' ') ? ' ' : ''}${transcript}` : '';
      writtenRef.current = before + joined;
      onChange(before + joined);
    };
    const ended = () => {
      if (finishingRef.current === recognition) { finishingRef.current = null; writtenRef.current = null; }
      if (recognitionRef.current === recognition) { recognitionRef.current = null; writtenRef.current = null; setListening(false); }
    };
    recognition.onerror = ended;
    recognition.onend = ended;
    recognitionRef.current = recognition;
    setListening(true);
    try { recognition.start(); } catch {
      recognitionRef.current = null;
      setListening(false);
    }
  }, [language, onChange, value]);

  if (!Ctor) return null;

  return (
    <button
      type="button"
      onClick={listening ? stop : start}
      disabled={disabled}
      aria-pressed={listening}
      aria-label={listening ? t('Stop voice input') : label ?? t('Speak a question')}
      title={listening ? t('Stop voice input') : label ?? t('Speak a question')}
      className={iconOnly
        ? 'option-state btn-quiet btn-icon'
        : 'option-state inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-3 text-sm font-medium hover:bg-[var(--elevated)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)] disabled:opacity-50'}
    >
      {listening ? <Square aria-hidden="true" size={iconOnly ? 18 : 16} /> : <Mic aria-hidden="true" size={iconOnly ? 18 : 16} />}
      {!iconOnly && <span>{listening ? t('Listening…') : t('Speak')}</span>}
    </button>
  );
}
