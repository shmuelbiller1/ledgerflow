import { useAuthStore } from '../../../stores/useAuthStore';
import { useUIStore } from '../../../stores/useUIStore';
import { useScopedRecord } from '../../../hooks/useScopedRecord';
import { workspaceActor } from '../../../lib/guestActor';
import type { Project } from '../../../types';
import { projectsWords } from '../../../locales/areas/projects';
import { useArea } from '../../../locales/useArea';
import { stateWord } from '../../../lib/stateWord';

/**
 * A link is a live, exact read, never a lookup in the capped project list. The full project screen
 * calculates figures from several separately loaded collections, so this view deliberately does not
 * claim a balance, budget, vendor list or complete task summary based on potentially partial data.
 */
export default function ProjectRecordPage({ id }: { id: string }) {
  const t = useArea(projectsWords);
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const actor = useAuthStore(s => workspaceActor(s)?.uid || '');
  const clear = useUIStore(s => s.clearFocusRecord);
  const direct = useScopedRecord<Project>({ enabled: Boolean(id && workspaceId && actor), collection: 'projects', id,
    workspaceId, sessionKey: actor });
  const project = direct.status === 'found' ? direct.record : undefined;
  return <section className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6" aria-label={t('projectRecordPage.linkedProject')}>
    <button type="button" onClick={clear} className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">{t('projectRecordPage.allProjects')}</button>
    {(!workspaceId || !actor || direct.status === 'loading') && <p role="status">{t('projectRecordPage.loadingLinkedProject')}</p>}
    {direct.status === 'missing' && <p role="status">{t('projectRecordPage.projectWasNotFoundThese')}</p>}
    {direct.status === 'error' && <div role="status">{t('projectRecordPage.linkedProjectCouldNotBe')} <button type="button" onClick={direct.retry} className="min-h-11 underline">{t('projectRecordPage.tryAgain')}</button></div>}
    {project && <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5" aria-current="true">
      <p className="text-xs font-semibold text-[var(--muted)]">{t('projectRecordPage.linkedProject')}</p>
      <h1 className="mt-1 text-2xl font-bold"><bdi>{project.name}</bdi></h1>
      <p className="mt-2 text-sm">{stateWord(project.type)} · {stateWord(project.status)}</p>
      {project.description && <p className="mt-3 whitespace-pre-wrap break-words">{project.description}</p>}
      <p className="mt-4 text-sm text-[var(--muted)]">{t('projectRecordPage.readOnlyRecordViewFigures')}</p>
    </div>}
  </section>;
}
