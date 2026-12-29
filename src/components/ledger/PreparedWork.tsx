import React from 'react';
import { useAuthStore } from '../../stores/useAuthStore';
import { hasRoleAtLeast, useCurrentRole } from '../../hooks/useCurrentRole';
import { FloDraftSteps } from '../intelligence/FloDraftSteps';
import { useAssistantText } from '../intelligence/assistantText';
import type { ReviewLink } from '../../lib/pendingConnect';
import { PARTNER_QUESTIONS_ID } from '../../lib/agentPartnerContract';
import { AgentQuestions } from './AgentQuestions';

/**
 * #1470 E15 (docs/PLAN.md §22): the page behind the link a connected app gives. Only the work it sent together, checked by the
 * server as it is now, with one button to accept it; or the questions it asks. Everything else that waits is one press away.
 */
export function PreparedWork({ link, onAll }: { link: ReviewLink; onAll: () => void }) {
  const t = useAssistantText();
  const canWrite = hasRoleAtLeast(useCurrentRole(), 'bookkeeper');
  const current = useAuthStore(s => s.currentWorkspaceId);
  const books = useAuthStore(s => s.workspaces.find(row => row.id === link.workspaceId));
  const questions = link.draft === PARTNER_QUESTIONS_ID;
  return (
    <section aria-labelledby="prepared-work-title" className="mx-auto max-w-2xl space-y-4 break-words">
      <div>
        <h1 id="prepared-work-title" className="text-2xl font-bold tracking-tight text-[var(--text)]">{t(questions ? 'Questions for you' : 'Prepared for you')}</h1>
        {books?.name && <p className="text-sm text-[var(--muted)]">{t('In {books}', { books: books.name })}</p>}
      </div>
      {!canWrite
        ? <p role="status" className="text-sm text-[var(--text)]">{t('Only owners, accountants and bookkeepers can accept or answer prepared work.')}</p>
        : books && current === books.id
          ? questions ? <AgentQuestions workspaceId={books.id} alone /> : <FloDraftSteps base={`/api/v1/workspaces/${encodeURIComponent(books.id)}/sandboxes`} sandboxId={link.sandboxId} draftId={link.draft} tick={0} currency={books.currency} />
          : current && !books && <p role="alert" className="text-sm text-[var(--text)]">{t('This work is in books you cannot open with this account.')}</p>}
      <button type="button" className="btn-tonal" onClick={onAll}>{t('See everything that waits')}</button>
    </section>
  );
}
