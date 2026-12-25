import React, { useEffect, useState } from 'react';
import { FlaskConical } from 'lucide-react';
import { onOpenDrafts, requestDraft, shareOpenDrafts, type OpenDraft } from '../../lib/draftToReview';
import { runCommand } from '../../lib/runCommand';
import { useNotificationStore } from '../../stores/useNotificationStore';

/**
 * The person's own drafts that still wait for a decision (#1470 B02). Shown under the daily tools only while
 * something waits, so no other button moves. Pressing it opens the newest waiting draft.
 */
export default function DraftsToReview({ workspaceId, uid, label, expanded, active, onOpen }: {
  workspaceId: string; uid: string; label: string; expanded: boolean; active: boolean; onOpen: () => void;
}) {
  const [drafts, setDrafts] = useState<readonly OpenDraft[]>([]);
  // a new notice about a draft is the sign that a connected app added one
  const newest = useNotificationStore(s => s.notifications.find(n => n.kind === 'draft.ready')?.id);
  useEffect(() => {
    let on = true;
    const stop = onOpenDrafts(workspaceId, uid, setDrafts);
    runCommand<{ sandboxes?: OpenDraft[] }>({ path: `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/sandboxes` })
      .then(body => { if (on && Array.isArray(body?.sandboxes)) shareOpenDrafts(workspaceId, uid, body.sandboxes); })
      .catch(() => { /* a count is only a shortcut: the page itself says when drafts cannot be read */ });
    return () => { on = false; stop(); };
  }, [workspaceId, uid, newest]);

  const waiting = drafts.filter(draft => draft.pendingSteps > 0);
  if (waiting.length === 0) return null;
  const text = `${label} (${waiting.reduce((sum, draft) => sum + draft.pendingSteps, 0)})`;
  return (
    <button type="button" aria-label={text} title={text} data-testid="drafts-to-review" aria-current={active ? 'page' : undefined}
      onClick={() => { requestDraft(workspaceId, uid, waiting[0].id); onOpen(); }}
      className="option-state w-full min-h-11 flex items-center gap-3 px-3 py-2 rounded-lg text-[0.8125rem] font-medium border border-transparent text-[var(--muted)] hover:bg-[var(--elevated)]">
      <FlaskConical aria-hidden="true" size={16} className="shrink-0" />
      {expanded && <span>{text}</span>}
    </button>
  );
}
