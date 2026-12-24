import { useEffect, useState } from 'react';
import { useAuthStore } from '../stores/useAuthStore';
import { PARTNER_QUESTIONS_ID } from '../lib/agentPartnerContract';
import { readReviewLink, type ReviewLink } from '../lib/pendingConnect';

/** Links whose books were opened already: going back to the page later never switches the books again. */
const opened = new Set<string>();
const keyOf = (link: ReviewLink) => `${link.workspaceId}:${link.sandboxId}`;

/**
 * The review link this page was opened with, in the books it names when this person has them. Once the person has gone on
 * to other books, those books' own drafts show again (`link` is null).
 */
export function useReviewLink(): { link: ReviewLink | null; leave: () => void } {
  const [link, setLink] = useState(readReviewLink);
  const current = useAuthStore(s => s.currentWorkspaceId);
  const has = useAuthStore(s => Boolean(link?.workspaceId && s.workspaces.some(row => row.id === link.workspaceId)));
  useEffect(() => {
    if (!link?.workspaceId || !has || opened.has(keyOf(link))) return;
    opened.add(keyOf(link));
    if (link.workspaceId !== current) useAuthStore.getState().setCurrentWorkspaceId(link.workspaceId);
  }, [link, has, current]);
  const leave = () => {
    const sandboxId = link && link.draft !== PARTNER_QUESTIONS_ID ? link.sandboxId : ''; // questions are no draft
    window.history.replaceState(window.history.state, '', `/?${new URLSearchParams({ sandboxId, workspaceId: link?.workspaceId ?? '' })}#sandbox-review`);
    setLink(readReviewLink());
  };
  const elsewhere = link !== null && has && link.workspaceId !== current && opened.has(keyOf(link));
  return { link: elsewhere ? null : link, leave };
}
