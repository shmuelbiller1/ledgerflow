import React, { useState } from 'react';
import { MessageCircleQuestion } from 'lucide-react';
import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useCurrentRole } from '../../hooks/useCurrentRole';
import { cn } from '../../lib/utils';
import { filterQueries, type QueryFilter } from '../../lib/clientQueries';
import { useClientQueries } from '../../services/clientQueryActions';
import { LoadingState } from '../ui/LoadingState';
import ClientQueryThread from './ClientQueryThread';
import { ledgerWords } from '../../locales/areas/ledger';
import { useArea } from '../../locales/useArea';

/**
 * Questions about entries (BD-07): every question asked about an entry in this workspace, the
 * waiting ones first. Answer, follow up or close right here; a question is asked from the entry's
 * edit window ("Ask about this entry").
 */
const FILTERS: Array<{ id: QueryFilter; label: string }> = [
  { id: 'waiting', get label() { return ledgerWords.t('clientQueriesView.waiting'); } },
  { id: 'answered', get label() { return ledgerWords.t('clientQueriesView.answered'); } },
  { id: 'closed', get label() { return ledgerWords.t('clientQueriesView.closed'); } },
  { id: 'all', get label() { return ledgerWords.t('clientQueriesView.all'); } },
];

const EMPTY: Record<QueryFilter, string> = {
  get waiting() { return ledgerWords.t('clientQueriesView.nothingWaitingAnswer'); },
  get answered() { return ledgerWords.t('clientQueriesView.noAnsweredQuestionsLook'); },
  get closed() { return ledgerWords.t('clientQueriesView.noClosedQuestionsYet'); },
  get all() { return ledgerWords.t('clientQueriesView.noQuestionsYetOpenEntry'); },
};

export default function ClientQueriesView() {
  const t = useArea(ledgerWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId) || '';
  const uid = useAuthStore(s => s.user?.uid) || '';
  const role = useCurrentRole();
  const openRecord = useUIStore(s => s.openRecord);
  const { queries, loading, failed } = useClientQueries(workspaceId);
  const [filter, setFilter] = useState<QueryFilter>('waiting');
  const shown = filterQueries(queries, filter);
  const count = (f: QueryFilter) => filterQueries(queries, f).length;

  return (
    <div className="h-full overflow-auto p-6 md:p-8" id="client-queries-view">
      <div className="max-w-4xl mx-auto space-y-5">
        <header className="space-y-1">
          <h1 className="text-2xl font-bold text-[var(--text)] flex items-center gap-2">
            <MessageCircleQuestion className="w-6 h-6" aria-hidden="true" /> {t('clientQueriesView.questionsAboutEntries')}
          </h1>
          <p className="text-sm text-[var(--muted)]">
            {t('clientQueriesView.askOwnerWhatEntryWas')}
          </p>
        </header>

        <div role="group" aria-label={t('clientQueriesView.showQuestions')} className="flex flex-wrap gap-2">
          {FILTERS.map(f => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={cn('option-state min-h-11 rounded-full border px-3 py-1.5 text-xs font-semibold',
                filter === f.id ? '' : 'border-[var(--line)] text-[var(--text)]')}
            >
              {f.label}{!loading && !failed ? ` (${count(f.id)})` : ''}
            </button>
          ))}
        </div>

        {loading ? (
          <LoadingState what={t('clientQueriesView.questions')} />
        ) : failed ? (
          <p role="alert" className="text-sm text-[var(--muted)]">{t('clientQueriesView.questionsCouldNotBeLoaded')}</p>
        ) : shown.length === 0 ? (
          <p className="rounded-2xl border border-dashed border-[var(--line)] p-8 text-center text-sm text-[var(--muted)]">{EMPTY[filter]}</p>
        ) : (
          <div className="space-y-3">
            {shown.map(q => (
              <ClientQueryThread key={q.id} query={q} workspaceId={workspaceId} uid={uid} role={role}
                onOpenEntry={id => openRecord({ type: 'transaction', id })} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
