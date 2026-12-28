import React, { useId, useState } from 'react';
import { runNamedCommand } from '../../../lib/commandByName';
import { useAssistantText, assistantDate } from '../../../components/intelligence/assistantText';
import { useUiLanguage } from '../../../lib/i18n/useUiLanguage';
import type { FloChatSummary } from '../../../components/intelligence/floChatSession';

interface Props {
  chats: FloChatSummary[] | null;
  loading: boolean;
  error: string;
  search: string;
  activeChatId: string;
  disabled: boolean;
  workspaceId: string;
  onSearch: (value: string) => void;
  onNewChat: () => void;
  onOpen: (id: string) => void;
  onRenamed: (chat: FloChatSummary) => void;
  onDeleted: (id: string) => void;
  onAllDeleted: () => void;
}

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

/** The Flo window's list of this person's old chats: newest first by day, open, rename, search, delete. */
export function FloChatHistory({ chats, loading, error, search, activeChatId, disabled, workspaceId, onSearch, onNewChat, onOpen, onRenamed, onDeleted, onAllDeleted }: Props) {
  const id = useId();
  const t = useAssistantText();
  const language = useUiLanguage();
  const [renamingId, setRenamingId] = useState('');
  const [renameText, setRenameText] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [confirmAll, setConfirmAll] = useState(false);
  const [acting, setActing] = useState(false);
  const [actionError, setActionError] = useState('');

  const startRename = (chat: FloChatSummary) => {
    setActionError('');
    setDeletingId('');
    setRenamingId(chat.id);
    setRenameText(chat.title);
  };
  const saveRename = async (chatId: string) => {
    const title = renameText.trim();
    if (!title) { setActionError(t('Give the chat a name.')); return; }
    setActing(true); setActionError('');
    try {
      const result = await runNamedCommand<{ chat?: FloChatSummary }>('assistant.renamechat', { chatId, title }, { workspaceId });
      if (result?.chat) onRenamed(result.chat);
      setRenamingId('');
    } catch { setActionError(t('The chat could not be renamed.')); }
    finally { setActing(false); }
  };
  const deleteOne = async (chatId: string) => {
    setActing(true); setActionError('');
    try {
      await runNamedCommand('assistant.deletechat', { chatId }, { workspaceId });
      onDeleted(chatId);
      setDeletingId('');
    } catch { setActionError(t('The chat could not be deleted.')); }
    finally { setActing(false); }
  };
  const deleteAll = async () => {
    setActing(true); setActionError('');
    try {
      await runNamedCommand('assistant.forgetmemory', {}, { workspaceId });
      onAllDeleted();
      setConfirmAll(false);
      setRenamingId('');
      setDeletingId('');
    } catch { setActionError(t('The chats could not be deleted.')); }
    finally { setActing(false); }
  };

  const groups = groupChatsByDay(chats ?? []);
  return <section aria-labelledby={`${id}-title`} className="min-w-0 rounded-lg border border-[var(--line)] bg-[var(--surface)] p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 id={`${id}-title`} className="text-sm font-bold text-[var(--text)]">{t('Your chats')}</h2>
      <button type="button" onClick={onNewChat} disabled={disabled} className="min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold disabled:opacity-50">{t('New chat')}</button>
    </div>
    <label htmlFor={`${id}-search`} className="mt-2 block text-sm font-semibold text-[var(--text)]">{t('Search my chats')}</label>
    <input id={`${id}-search`} type="search" value={search} onChange={e => onSearch(e.target.value)} maxLength={200}
      placeholder={t('Search by name or words')} className="input-field mt-1 min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-3 text-sm text-[var(--text)]" />
    {error && <p className="mt-2 text-sm text-[var(--neg)]">{error}</p>}
    {actionError && <p role="status" className="mt-2 text-sm text-[var(--neg)]">{actionError}</p>}
    {loading && chats === null && <p role="status" className="mt-2 text-sm text-[var(--muted)]">{t('Loading chats…')}</p>}
    {chats !== null && chats.length === 0 && !loading && <p className="mt-2 text-sm text-[var(--muted)]">{search.trim() ? t('No chats match your search.') : t('No saved chats here yet. New chats are kept for 365 days.')}</p>}
    <div className="mt-3 max-h-80 space-y-3 overflow-y-auto pe-1" aria-busy={loading}>
      {groups.map(group => <div key={group.key}>
        <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">{assistantDate(group.day, language)}</h3>
        <ul className="mt-1 space-y-1">
          {group.chats.map(chat => {
            const title = chat.title || t('Untitled chat');
            const active = chat.id === activeChatId;
            return <li key={chat.id} className={`rounded-lg border p-1 ${active ? 'border-[var(--brass-line)] bg-[var(--brass-soft)]' : 'border-transparent'}`}>
              {renamingId === chat.id ? <form className="space-y-1" onSubmit={event => { event.preventDefault(); void saveRename(chat.id); }}>
                <label htmlFor={`${id}-rename-${chat.id}`} className="block text-xs font-semibold text-[var(--text)]">{t('Chat name')}</label>
                <input id={`${id}-rename-${chat.id}`} value={renameText} onChange={e => setRenameText(e.target.value)} maxLength={120} autoFocus
                  className="input-field min-h-11 w-full rounded-lg border border-[var(--line)] bg-[var(--surface)] px-2 text-sm text-[var(--text)]" />
                <div className="flex flex-wrap gap-1">
                  <button type="submit" disabled={acting} className="min-h-11 rounded-lg border border-[var(--line)] px-2 text-xs font-semibold disabled:opacity-50">{t('Save name')}</button>
                  <button type="button" disabled={acting} onClick={() => setRenamingId('')} className="min-h-11 rounded-lg border border-[var(--line)] px-2 text-xs font-semibold disabled:opacity-50">{t('Cancel')}</button>
                </div>
              </form> : <>
                <button type="button" onClick={() => onOpen(chat.id)} disabled={disabled} aria-current={active ? 'true' : undefined}
                  className="block min-h-11 w-full rounded px-2 py-1 text-start text-sm font-semibold text-[var(--text)] disabled:opacity-50">
                  <span className="block break-words">{title}</span>
                </button>
                {deletingId === chat.id ? <div className="space-y-1 px-2 pb-1">
                  <p className="text-xs text-[var(--text)]">{t('Delete “{title}”? This cannot be undone.', { title })}</p>
                  <div className="flex flex-wrap gap-1">
                    <button type="button" onClick={() => void deleteOne(chat.id)} disabled={acting} className="min-h-11 rounded-lg border border-[var(--neg)]/30 px-2 text-xs font-semibold text-[var(--neg)] disabled:opacity-50">{t('Confirm delete')}</button>
                    <button type="button" onClick={() => setDeletingId('')} disabled={acting} className="min-h-11 rounded-lg border border-[var(--line)] px-2 text-xs font-semibold disabled:opacity-50">{t('Cancel')}</button>
                  </div>
                </div> : <div className="flex flex-wrap gap-1 px-2 pb-1">
                  <button type="button" onClick={() => startRename(chat)} disabled={disabled || acting} aria-label={t('Rename chat {title}', { title })} className="min-h-9 rounded px-2 text-xs font-semibold underline disabled:opacity-50">{t('Rename')}</button>
                  <button type="button" onClick={() => { setActionError(''); setDeletingId(chat.id); setRenamingId(''); }} disabled={disabled || acting} aria-label={t('Delete chat {title}', { title })} className="min-h-9 rounded px-2 text-xs font-semibold underline disabled:opacity-50">{t('Delete')}</button>
                </div>}
              </>}
            </li>;
          })}
        </ul>
      </div>)}
    </div>
    {chats && chats.length > 0 && <div className="mt-3 border-t border-[var(--line)] pt-2">
      {confirmAll ? <div className="space-y-1">
        <p className="text-sm text-[var(--text)]">{t('Delete all your saved Flo chats? This cannot be undone.')}</p>
        <div className="flex flex-wrap gap-1">
          <button type="button" onClick={() => void deleteAll()} disabled={acting} className="min-h-11 rounded-lg border border-[var(--neg)]/30 px-3 text-sm font-semibold text-[var(--neg)] disabled:opacity-50">{t('Confirm delete all')}</button>
          <button type="button" onClick={() => setConfirmAll(false)} disabled={acting} className="min-h-11 rounded-lg border border-[var(--line)] px-3 text-sm font-semibold disabled:opacity-50">{t('Cancel')}</button>
        </div>
      </div> : <button type="button" onClick={() => { setActionError(''); setConfirmAll(true); setDeletingId(''); }} disabled={disabled || acting}
        className="min-h-11 rounded-lg px-2 text-sm font-semibold underline text-[var(--neg)] disabled:opacity-50">{t('Delete all chats')}</button>}
    </div>}
  </section>;
}
