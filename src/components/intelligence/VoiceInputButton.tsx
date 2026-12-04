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
}

/**
 * FLO-14: a microphone button in the question box. Where the browser exposes speech recognition it
 * transcribes the spoken words into the question box for the person to check before sending; where it
 * does not (or behind a flag) the button is hidden entirely, so the question box is never broken by it.
 * Nothing is sent: the words land in the textarea, and the existing Send button sends them.
 */
export default function VoiceInputButton({ value, onChange, disabled = false, language }: VoiceInputButtonProps) {
  const t = useAssistantText();
  const Ctor = getSpeechRecognitionCtor();
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  // The text as it was when recognition started; recognised words are appended to this, never stacked.
  const beforeRef = useRef(value);
  // The text this button last wrote: anything else in the box means the person typed while listening.
  const writtenRef = useRef<string | null>(null);

  useEffect(() => () => { recognitionRef.current?.abort(); }, []);

  // A session that is stopped is forgotten at once: its late results are ignored (each callback checks it is
  // still the current session), so they cannot overwrite a newer recording or the person's own typing.
  const stop = useCallback(() => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    writtenRef.current = null;
    recognition?.stop();
    setListening(false);
  }, []);

  // Codex on #1163: typing in the box while listening ends the recording, so the next result cannot
  // replace what was typed; sending (the button turns disabled) ends it too, so the microphone is not left on.
  useEffect(() => {
    if (!listening) return;
    if (disabled || (writtenRef.current !== null && value !== writtenRef.current)) stop();
  }, [disabled, listening, stop, value]);

  const start = useCallback(() => {
    const ctor = getSpeechRecognitionCtor();
    if (!ctor) return;
    beforeRef.current = value;
    writtenRef.current = value;
    const recognition = new ctor();
    recognition.lang = language === 'he' ? 'he-IL' : 'en-US';
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      const before = beforeRef.current;
      const joined = transcript ? `${before && !before.endsWith(' ') ? ' ' : ''}${transcript}` : '';
      writtenRef.current = before + joined;
      onChange(before + joined);
    };
    recognition.onerror = () => {
      if (recognitionRef.current === recognition) { recognitionRef.current = null; writtenRef.current = null; setListening(false); }
    };
    recognition.onend = () => {
      if (recognitionRef.current === recognition) { recognitionRef.current = null; writtenRef.current = null; setListening(false); }
    };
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
      aria-label={listening ? t('Stop voice input') : t('Speak your question')}
      title={listening ? t('Stop voice input') : t('Speak your question')}
      className={`inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brass)] disabled:opacity-50 ${listening ? 'bg-rose-600 text-white' : ''}`}
    >
      {listening ? <Square aria-hidden="true" size={16} /> : <Mic aria-hidden="true" size={16} />}
      <span>{listening ? t('Listening…') : t('Speak')}</span>
    </button>
  );
}
