import type { KeyboardEvent } from 'react';

/** Is this Enter only choosing a word in an input method (Japanese, Chinese, Korean …)? Then nothing may be sent. */
export const isImeEnter = (event: KeyboardEvent): boolean => event.nativeEvent.isComposing || event.keyCode === 229;

/**
 * For a box where a message or a name is written: Enter does what the button beside it does, Shift+Enter starts a new line.
 * `send` must itself refuse what the button would refuse (nothing written, already sending). Not for refusals, payments or
 * anything else that is hard to take back.
 */
export function sendOnEnter<T extends HTMLInputElement | HTMLTextAreaElement>(send: (event: KeyboardEvent<T>) => void): (event: KeyboardEvent<T>) => void {
  return event => {
    if (event.key !== 'Enter' || event.shiftKey || event.altKey || isImeEnter(event)) return;
    event.preventDefault();
    if (!event.repeat) send(event);
  };
}
