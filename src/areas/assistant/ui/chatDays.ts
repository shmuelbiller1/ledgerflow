import type { FloChatSummary } from '../../../components/intelligence/floChatSession';

/** Sorts chats newest-first (updated time) and groups them into local calendar days. */
export function groupChatsByDay(chats: ReadonlyArray<FloChatSummary>): Array<{ key: string; day: string; chats: FloChatSummary[] }> {
  const groups: Array<{ key: string; day: string; chats: FloChatSummary[] }> = [];
  const byKey = new Map<string, { key: string; day: string; chats: FloChatSummary[] }>();
  const newestFirst = [...chats].sort((a, b) => {
    const at = new Date(a.updatedAt).getTime();
    const bt = new Date(b.updatedAt).getTime();
    return (Number.isFinite(bt) ? bt : 0) - (Number.isFinite(at) ? at : 0) || String(b.updatedAt).localeCompare(String(a.updatedAt));
  });
  for (const chat of newestFirst) {
    const date = new Date(chat.updatedAt);
    const key = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    let group = byKey.get(key);
    if (!group) {
      group = { key, day: chat.updatedAt, chats: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.chats.push(chat);
  }
  return groups;
}
