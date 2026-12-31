import { secureId } from '../../lib/secureId';
/**
 * A-36 (tracker CD-06, CF-08): the notes panel — who wrote what, when, on one record. Notes are
 * plain and appended (threads and mentions are A-21's commentThreads); they live in the record's
 * own `metadata.recordNotes` and are saved through the existing updateEntity path, so a note
 * never changes an amount, a quantity or a posting. A note on a document in a locked period is
 * refused by the period lock like any other change to that document.
 */
import React, { useMemo, useState } from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import {
  addRecordNote, editRecordNote, NOTE_COLLECTIONS, noteProblem, notePreview, recordNotesFromMetadata,
  RECORD_NOTES_METADATA_KEY, searchRecordNotes,
  type NoteableType, type RecordNote,
} from '../../lib/recordNotes';
import {
  commentEditProblem,
  commentProblem,
  commentWhen,
  editedThreadComment,
  newThreadComment,
  threadComments,
  threadParticipants,
  type CommentEntityType,
  type ThreadComment,
} from '../../lib/commentThreads';
import type { Mentionable } from '../../lib/mentions';
import { useScreenText } from '../../lib/i18n/screenText';
import { RECORD_NOTES_TEXT } from '../../lib/i18n/screens/recordNotesText';
import { commonWords } from '../../locales/areas/common';
import { useArea } from '../../locales/useArea';
import { screenLocale } from '../../lib/monthTitle';
import { sendOnEnter } from '../../lib/sendOnEnter';

const COMMENT_THREAD_METADATA_KEY = 'commentThread';

function commentThreadFromMetadata(metadata?: Record<string, unknown> | null): ThreadComment[] {
  const raw = metadata?.[COMMENT_THREAD_METADATA_KEY];
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is ThreadComment => (
    Boolean(item) &&
    typeof item === 'object' &&
    typeof (item as ThreadComment).id === 'string' &&
    typeof (item as ThreadComment).body === 'string' &&
    typeof (item as ThreadComment).createdAt === 'string' &&
    typeof (item as ThreadComment).entityType === 'string' &&
    typeof (item as ThreadComment).entityId === 'string'
  ));
}

export interface RecordNotesPanelProps {
  entityType: NoteableType;
  entityId: string;
  /** The record's name, for labels and messages. */
  entityName: string;
  /** The record's loaded metadata (its `recordNotes` are the notes shown). */
  metadata?: Record<string, unknown> | null;
  /** False: the panel shows the notes but takes none (a viewer or a guest). */
  canEdit?: boolean;
  /** Save the record's metadata through another path (the CRM update commands); absent: the shared update path. */
  onSaveNotes?: (metadata: Record<string, unknown>, message: string) => Promise<boolean>;
}

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(screenLocale());
};

/** Notes on one record: newest first, with add and edit-own, plus @mention comment thread (A-21). */
export default function RecordNotesPanel({ entityType, entityId, entityName, metadata, canEdit = true, onSaveNotes }: RecordNotesPanelProps) {
  const t = useArea(commonWords);
  const notesText = useScreenText(RECORD_NOTES_TEXT);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const workspace = useAuthStore(s => s.getCurrentWorkspace());
  const user = useAuthStore(s => s.user);
  const { updateEntity } = useEntityOperations();
  const collection = NOTE_COLLECTIONS[entityType];
  const [saved, setSaved] = useState<RecordNote[] | null>(null);
  const [savedThread, setSavedThread] = useState<ThreadComment[] | null>(null);
  const [draft, setDraft] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editDraft, setEditDraft] = useState('');
  const [problem, setProblem] = useState('');
  const [threadDraft, setThreadDraft] = useState('');
  const [threadEditId, setThreadEditId] = useState('');
  const [threadEditDraft, setThreadEditDraft] = useState('');
  const [threadProblem, setThreadProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');

  const notes = useMemo(
    () => (saved ?? recordNotesFromMetadata(metadata)).filter(n => n.entityType === entityType && n.entityId === entityId),
    [saved, metadata, entityType, entityId],
  );
  const shown = filter ? searchRecordNotes(notes, filter) : notes;
  const authorUid = user?.uid || '';
  const authorName = user?.displayName || user?.email || undefined;

  const people = useMemo<Mentionable[]>(() => {
    const uids = new Set<string>();
    if (workspace?.uid) uids.add(workspace.uid);
    for (const uid of Object.keys(workspace?.roles || {})) uids.add(uid);
    if (user?.uid) uids.add(user.uid);
    const list: Mentionable[] = [];
    for (const uid of uids) {
      const email = uid === user?.uid ? user.email || `${uid}@workspace.local` : `${uid}@workspace.local`;
      list.push({ uid, email });
    }
    return list;
  }, [workspace, user]);

  const commentEntityType: CommentEntityType | null =
    entityType === 'transaction' ? null : entityType;

  const thread = useMemo(
    () => (commentEntityType ? threadComments(savedThread ?? commentThreadFromMetadata(metadata), commentEntityType, entityId, workspaceId || undefined) : []),
    [savedThread, metadata, commentEntityType, entityId, workspaceId],
  );
  const participants = useMemo(() => threadParticipants(thread), [thread]);

  const save = async (next: RecordNote[], message: string): Promise<boolean> => {
    setBusy(true);
    try {
      // Customer/vendor profile commands accept metadata patches and preserve server-managed keys.
      // Other collections retain their existing full-metadata update contract.
      const metadataPatch = collection === 'customers' || collection === 'vendors'
        ? { [RECORD_NOTES_METADATA_KEY]: next }
        : {
            ...(metadata || {}),
            ...(savedThread ? { [COMMENT_THREAD_METADATA_KEY]: savedThread } : {}),
            [RECORD_NOTES_METADATA_KEY]: next,
          };
      const savedNoteUpdate = onSaveNotes ? await onSaveNotes(metadataPatch, message) : await updateEntity(collection, entityId, { metadata: metadataPatch }, message);
      if (!savedNoteUpdate) return false;
      setSaved(next);
      return true;
    } catch {
      // the refusal was reported; the note is not shown as saved
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveThread = async (nextThread: ThreadComment[], message: string): Promise<boolean> => {
    setBusy(true);
    try {
      const metadataPatch = collection === 'customers' || collection === 'vendors'
        ? { [COMMENT_THREAD_METADATA_KEY]: nextThread }
        : {
            ...(metadata || {}),
            ...(saved ? { [RECORD_NOTES_METADATA_KEY]: saved } : {}),
            [COMMENT_THREAD_METADATA_KEY]: nextThread,
          };
      const savedThreadUpdate = onSaveNotes ? await onSaveNotes(metadataPatch, message) : await updateEntity(collection, entityId, { metadata: metadataPatch }, message);
      if (!savedThreadUpdate) return false;
      setSavedThread(nextThread);
      return true;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  };

  const addThreadReply = async () => {
    if (!commentEntityType) return;
    const refusal = commentProblem(threadDraft);
    if (refusal) { setThreadProblem(refusal); return; }
    setThreadProblem('');
    const id = secureId('note_');
    if (!id) { setThreadProblem(t('recordNotesPanel.couldNotCreateSecureIdentifier')); return; }
    const created = newThreadComment(
      {
        id,
        workspaceId,
        entityType: commentEntityType,
        entityId,
        author: { uid: authorUid, ...(user?.displayName ? { name: user.displayName } : {}), ...(user?.email ? { email: user.email } : {}) },
        body: threadDraft,
      },
      people,
    );
    if (await saveThread([...thread, created], t('recordNotesPanel.commentPosted', { entityName }))) {
      setThreadDraft('');
    }
  };

  const editThreadReply = async (comment: ThreadComment) => {
    const canChangeProblem = commentEditProblem(comment, authorUid);
    if (canChangeProblem) { setThreadProblem(canChangeProblem); return; }
    const refusal = commentProblem(threadEditDraft);
    if (refusal) { setThreadProblem(refusal); return; }
    setThreadProblem('');
    const updated = editedThreadComment(comment, threadEditDraft, people);
    if (await saveThread(thread.map(c => (c.id === comment.id ? updated : c)), t('recordNotesPanel.commentUpdated', { entityName }))) {
      setThreadEditId('');
      setThreadEditDraft('');
    }
  };

  const add = async () => {
    const text = draft;
    const refusal = noteProblem(text);
    if (refusal) { setProblem(refusal); return; }
    setProblem('');
    const id = secureId('note_');
    if (!id) { setProblem(t('recordNotesPanel.couldNotCreateSecureIdentifier')); return; }
    const note = addRecordNote({
      id, workspaceId, entityType, entityId, body: text, authorUid, ...(authorName ? { authorName } : {}),
    });
    if (await save([...notes, note], t('recordNotesPanel.noteSaved', { entityName }))) setDraft('');
  };

  const edit = async (note: RecordNote) => {
    const refusal = noteProblem(editDraft);
    if (refusal) { setProblem(refusal); return; }
    setProblem('');
    if (await save(notes.map(n => (n.id === note.id ? editRecordNote(note, editDraft) : n)), t('recordNotesPanel.noteUpdated', { entityName }))) {
      setEditingId('');
      setEditDraft('');
    }
  };

  const someone = notesText('notes.someone', 'Someone');
  const edited = notesText('notes.edited', ' · edited');
  const cancel = notesText('notes.cancel', 'Cancel');

  return (
    <section aria-label={notesText('notes.region', 'Notes on {name}', { name: entityName })} className="space-y-3">
      <h3 className="text-sm font-semibold text-[var(--text)]">{notesText('notes.title', 'Notes')}</h3>
      <p className="text-xs text-[var(--muted)]">
        {notesText('notes.helpWho', 'Who wrote what, when, on')} <bdi>{entityName}</bdi>{notesText('notes.helpRest', '. Notes are kept on this record and never change an amount. Card numbers in a note are masked before it is saved.')}
      </p>

      {canEdit && (
        <div className="space-y-2" data-print-hide>
          <label className="flex flex-col gap-1 text-sm">
            {notesText('notes.new', 'New note')}
            <textarea
              aria-label={notesText('notes.newOn', 'New note on {name}', { name: entityName })}
              rows={3}
              value={draft}
              onChange={e => { setDraft(e.target.value); if (problem) setProblem(''); }}
              placeholder={notesText('notes.placeholder', 'What should someone know about this record?')}
              className="input-field w-full border rounded px-3 py-2 bg-[var(--panel)] text-[var(--text)]"
              dir="auto"
            />
          </label>
          {problem && <p role="alert" className="text-xs text-[var(--neg)]">{problem}</p>}
          <button type="button" onClick={add} disabled={busy}
            className="btn-tonal disabled:opacity-50">
            {busy ? notesText('notes.saving', 'Saving…') : notesText('notes.add', 'Add note')}
          </button>
        </div>
      )}

      <label className="flex flex-col gap-1 text-sm max-w-sm">
        {notesText('notes.search', 'Search these notes')}
        <input type="search" aria-label={notesText('notes.searchOn', 'Search notes on {name}', { name: entityName })} value={filter}
          onChange={e => setFilter(e.target.value)} placeholder={notesText('notes.searchPlaceholder', 'A word in the note or its author')}
          className="input-field min-h-11 border rounded px-3 bg-[var(--panel)] text-[var(--text)]" dir="auto" />
      </label>

      {shown.length === 0 && (
        <p className="text-sm text-[var(--muted)]">
          {notes.length === 0 ? notesText('notes.none', 'No notes on this record yet.') : notesText('notes.noMatch', 'No note matches this search.')}
        </p>
      )}
      <ul className="space-y-2">
        {shown.map(note => (
          <li key={note.id} className="border border-[var(--line)] rounded p-2">
            <p className="text-xs text-[var(--muted)]">
              <bdi>{note.authorName || someone}</bdi>
              {' · '}
              <time dateTime={note.createdAt}>{when(note.createdAt)}</time>
              {note.editedAt ? edited : ''}
            </p>
            {editingId === note.id ? (
              <div className="space-y-2">
                <textarea aria-label={notesText('notes.changeOn', 'Change note on {name}', { name: entityName })} rows={3} value={editDraft}
                  onChange={e => setEditDraft(e.target.value)}
                  className="input-field w-full border rounded px-3 py-2 bg-[var(--panel)] text-[var(--text)]" dir="auto" />
                {problem && <p role="alert" className="text-xs text-[var(--neg)]">{problem}</p>}
                <div className="flex gap-2">
                  <button type="button" onClick={() => edit(note)} disabled={busy}
                    className="min-h-11 px-3 rounded border border-[var(--line)] disabled:opacity-50">{notesText('notes.save', 'Save note')}</button>
                  <button type="button" onClick={() => { setEditingId(''); setProblem(''); }}
                    className="min-h-11 px-3 rounded border border-[var(--line)]">{cancel}</button>
                </div>
              </div>
            ) : (
              <>
                <p className="text-sm whitespace-pre-wrap" dir="auto">{note.body}</p>
                {canEdit && authorUid && note.authorUid === authorUid && (
                  <button type="button" data-print-hide
                    aria-label={notesText('notes.changeNote', 'Change note on {name}: {preview}', { name: entityName, preview: notePreview(note) })}
                    onClick={() => { setEditingId(note.id); setEditDraft(note.body); setProblem(''); }}
                    className="text-xs text-[var(--muted)] link-affordance">
                    {notesText('notes.change', 'Change')}
                  </button>
                )}
              </>
            )}
          </li>
        ))}
      </ul>

      {commentEntityType && (
        <div className="pt-3 border-t border-[var(--line)] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-[var(--text)]">{notesText('notes.thread', 'Comment thread (@mentions, 10-minute own-edit)')}</h4>
            {participants.length > 0 && (
              <span className="text-xs text-[var(--muted)]">
                {notesText('notes.participants', 'Participants:')} {participants.map(p => p.name || p.email || p.uid).join(', ')}
              </span>
            )}
          </div>
          {thread.length === 0 ? (
            <p className="text-xs text-[var(--muted)]">{notesText('notes.noThread', 'No thread comments on this record yet.')}</p>
          ) : (
            <ul className="space-y-2">
              {thread.map(comment => {
                const editRefusal = commentEditProblem(comment, authorUid);
                return (
                  <li key={comment.id} className="border border-[var(--line)] rounded p-2 text-xs space-y-1">
                    <div className="text-[var(--muted)]">
                      <bdi>{comment.authorName || comment.authorEmail || comment.authorUid || someone}</bdi>
                      {' · '}
                      <span>{commentWhen(comment) || when(comment.createdAt)}</span>
                      {comment.editedAt ? edited : ''}
                      {comment.mentions.length > 0 ? notesText('notes.mentioned', ' · mentioned: {names}', { names: comment.mentions.join(', ') }) : ''}
                    </div>
                    {threadEditId === comment.id ? (
                      <div className="space-y-1">
                        <textarea
                          aria-label={notesText('notes.editOn', 'Edit comment on {name}', { name: entityName })}
                          rows={2}
                          value={threadEditDraft}
                          onChange={e => setThreadEditDraft(e.target.value)}
                          onKeyDown={sendOnEnter(() => { if (!busy) void editThreadReply(comment); })}
                          className="input-field w-full border rounded px-2 py-1 bg-[var(--panel)] text-[var(--text)] text-sm"
                          dir="auto"
                        />
                        <div className="flex gap-2">
                          <button type="button" onClick={() => void editThreadReply(comment)} disabled={busy}
                            className="px-2 py-1 rounded border border-[var(--line)]">{notesText('notes.saveComment', 'Save comment')}</button>
                          <button type="button" onClick={() => { setThreadEditId(''); setThreadProblem(''); }}
                            className="px-2 py-1 rounded border border-[var(--line)]">{cancel}</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <p className="text-sm whitespace-pre-wrap text-[var(--text)]" dir="auto">{comment.body}</p>
                        {canEdit && !editRefusal && (
                          <button
                            type="button"
                            data-print-hide
                            aria-label={notesText('notes.editOn', 'Edit comment on {name}', { name: entityName })}
                            onClick={() => {
                              setThreadEditId(comment.id);
                              setThreadEditDraft(comment.body);
                              setThreadProblem('');
                            }}
                            className="text-xs text-[var(--muted)] link-affordance"
                          >
                            {notesText('notes.editComment', 'Edit comment')}
                          </button>
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {canEdit && (
            <div className="space-y-1" data-print-hide>
              <label className="flex flex-col gap-1 text-xs">
                {notesText('notes.reply', 'Reply in thread (use @name or @email to mention teammates)')}
                <input
                  type="text"
                  aria-label={notesText('notes.newComment', 'New comment on {name}', { name: entityName })}
                  value={threadDraft}
                  onChange={e => { setThreadDraft(e.target.value); if (threadProblem) setThreadProblem(''); }}
                  onKeyDown={sendOnEnter(() => { if (!busy) void addThreadReply(); })}
                  enterKeyHint="send"
                  placeholder={notesText('notes.replyPlaceholder', 'Write a comment or @mention a teammate')}
                  className="input-field min-h-9 border rounded px-2 bg-[var(--panel)] text-[var(--text)] text-sm"
                  dir="auto"
                />
              </label>
              {threadProblem && <p role="alert" className="text-xs text-[var(--neg)]">{threadProblem}</p>}
              <button
                type="button"
                onClick={() => void addThreadReply()}
                disabled={busy}
                className="px-3 py-1 rounded border border-[var(--line)] text-xs disabled:opacity-50"
              >
                {notesText('notes.post', 'Post comment')}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
