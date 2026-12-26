import React from 'react';
import { createRoot } from 'react-dom/client';
import type { Question } from './AskDialog';

/**
 * EASE P-3: asks for a few words in the app's own window instead of the browser's box. Answers with what was typed
 * (trimmed), or null when the person closed it. The window is drawn beside the page, so any screen can ask.
 */
export async function askFor(question: Question): Promise<string | null> {
  const { default: AskDialog } = await import('./AskDialog');
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  return new Promise(resolve => {
    root.render(<AskDialog {...question} onAnswer={answer => {
      resolve(answer);
      // after the click that answered has finished: a root cannot be taken away while it is drawing
      setTimeout(() => { root.unmount(); host.remove(); }, 0);
    }} />);
  });
}
