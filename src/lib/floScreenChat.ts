/**
 * The chat on the person's screen, sent with a Flo turn so Flo can follow its own question ("which invoice?") and
 * the short answer ("the March one") when memory is off. Used for that one turn only and never stored. The browser
 * and the server read the same limits from here.
 */
import { draftNote, type FigureScope } from './figureScope';

export interface ScreenMessage { role: 'person' | 'flo'; text: string }

/** The newest six messages, each cut to 1,000 characters. */
export const SCREEN_MESSAGES = 6;
export const SCREEN_MESSAGE_LIMIT = 1000;

/** The chat on screen as sent with a turn: the newest six, oldest first, each within the limit. An answer that counted a draft says so. */
export function screenChat(messages: ReadonlyArray<{ role: 'user' | 'assistant'; text: string; figures?: readonly FigureScope[] }>): ScreenMessage[] {
  return messages.slice(-SCREEN_MESSAGES).map(m => {
    const note = m.role === 'user' ? '' : draftNote(m.figures ?? []);
    return { role: m.role === 'user' ? 'person' : 'flo', text: m.text.slice(0, SCREEN_MESSAGE_LIMIT - note.length) + note };
  });
}
