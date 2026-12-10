import { useAuthStore } from '../../stores/useAuthStore';
import { useUIStore } from '../../stores/useUIStore';
import { useScopedRecord } from '../../hooks/useScopedRecord';
import { workspaceActor } from '../../lib/guestActor';
import { guestSession } from '../../lib/db/guestDatabase';
import type { Project } from '../../types';

/**
 * A link is a live, exact read, never a lookup in the capped project list. The full project screen
 * calculates figures from several separately loaded collections, so this view deliberately does not
 * claim a balance, budget, vendor list or complete task summary based on potentially partial data.
 */
export default function ProjectRecordPage({ id }: { id: string }) {
  const workspaceId = useAuthStore(s => s.currentWorkspaceId);
  const actor = useAuthStore(s => workspaceActor(s)?.uid || '');
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const clear = useUIStore(s => s.clearFocusRecord);
  const direct = useScopedRecord<Project>({ enabled: Boolean(id && workspaceId && actor), collection: 'projects', id,
    workspaceId, sessionKey: guest ? `guest:${guestSession() || ''}` : actor });
  const project = direct.status === 'found' ? direct.record : undefined;
  return <section className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6" aria-label="Linked project">
    <button type="button" onClick={clear} className="min-h-11 rounded-lg border border-[var(--line)] px-4 text-sm font-semibold">All projects</button>
    {(!workspaceId || !actor || direct.status === 'loading') && <p role="status">Loading the linked project…</p>}
    {direct.status === 'missing' && <p role="status">That project was not found in these books.</p>}
    {direct.status === 'error' && <div role="status">The linked project could not be checked. <button type="button" onClick={direct.retry} className="min-h-11 underline">Try again</button></div>}
    {project && <div className="rounded-xl border border-[var(--line)] bg-[var(--surface)] p-5" aria-current="true">
      <p className="text-xs font-semibold text-[var(--muted)]">Linked project</p>
      <h1 className="mt-1 text-2xl font-bold"><bdi>{project.name}</bdi></h1>
      <p className="mt-2 text-sm">{project.type} · {project.status}</p>
      {project.description && <p className="mt-3 whitespace-pre-wrap break-words">{project.description}</p>}
      <p className="mt-4 text-sm text-[var(--muted)]">This is a read-only record view. Figures are omitted because related data may be incomplete; use All projects for project actions.</p>
    </div>}
  </section>;
}
