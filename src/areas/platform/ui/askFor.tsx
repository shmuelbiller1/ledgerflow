import React from 'react';
import { createRoot } from 'react-dom/client';
import { identityScope } from '../../../lib/serverAction';
import { currentIdentity, useAuthStore } from '../../../stores/useAuthStore';
import type { Question } from './AskDialog';

/**
 * EASE P-3: asks for a few words in the app's own window instead of the browser's box. Answers with what was typed
 * (trimmed), or null when the person closed it. The window is drawn beside the page, so any screen can ask.
 * It closes unanswered when another person signs in or another company is opened: the answer was meant for the one before.
 */
export async function askFor(question: Question): Promise<string | null> {
  const scope = identityScope(currentIdentity, () => useAuthStore.getState().currentWorkspaceId);
  const { default: AskDialog } = await import('./AskDialog');
  if (!scope.isCurrent()) return null;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  return new Promise(resolve => {
    const answered = (answer: string | null) => {
      stopWatching();
      resolve(scope.isCurrent() ? answer : null);
      // after the click that answered has finished: a root cannot be taken away while it is drawing
      setTimeout(() => { root.unmount(); host.remove(); }, 0);
    };
    const stopWatching = useAuthStore.subscribe(() => { if (!scope.isCurrent()) answered(null); });
    root.render(<AskDialog {...question} onAnswer={answered} />);
  });
}
