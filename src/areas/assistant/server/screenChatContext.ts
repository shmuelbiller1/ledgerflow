/** Screen messages not already present in remembered history, so the same message is never sent twice. */
import { SCREEN_MESSAGE_LIMIT } from '../../../lib/floScreenChat';
import type { StoredMessage } from '../../../server/services/conversationMemory';

export function screenMessagesNotRemembered(recent: ReadonlyArray<{ role: 'person' | 'flo'; text: string }>, saved: ReadonlyArray<StoredMessage>): Array<{ role: 'person' | 'flo'; text: string }> {
  const normalize = (text: string) => text.trim().replace(/\s+/g, ' ');
  const remaining = new Map<string, number>();
  for (const message of saved) {
    // the browser cuts each screen message to SCREEN_MESSAGE_LIMIT, so match the same first 1,000 characters
    const key = `${message.role}\u0000${normalize(message.content.slice(0, SCREEN_MESSAGE_LIMIT))}`;
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  return recent.filter(message => {
    const role = message.role === 'person' ? 'user' : 'assistant';
    const key = `${role}\u0000${normalize(message.text)}`;
    const count = remaining.get(key) ?? 0;
    if (count === 0) return true;
    remaining.set(key, count - 1);
    return false;
  });
}
