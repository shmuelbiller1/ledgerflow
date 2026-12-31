import { labelKey } from '../../../lib/canonicalLineDimensions';
import { workspaceEditSession } from '../../../lib/guestActor';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { planJobName } from '../domain/jobNames';

type Read = () => Promise<Record<string, unknown> | undefined>;

/** What the project is called where it is kept; unknown when it cannot be read just now. */
async function savedName(read: Read): Promise<string | undefined> {
  try {
    const name = (await read())?.name;
    return typeof name === 'string' && name ? name : undefined;
  } catch { return undefined; }
}

/**
 * The name the server will give a project, so the screen shows it at once: with a number after it when another project has
 * the same one. Call `saved` when the save went through, with how to read the project again: it answers the name the server kept, which is another one when
 * somebody else took this name meanwhile, and puts the project and its label value on the screen as they were saved
 * (it changes nothing once another company or person is on the screen).
 */
export function jobNameOnScreen(name: string, id = ''): { name: string; saved: (read: Read) => Promise<string> } {
  const { projects, dimensionNodes } = useLedgerStore.getState();
  const project = projects.find(p => p.id === id);
  if (!name.trim() || (project && project.name === name)) return { name, saved: async () => name };
  const values = (dimensionNodes || []).filter(node => labelKey(node.dimensionId) === 'project');
  const plan = planJobName({ id, name, createdAt: project?.createdAt ?? new Date().toISOString(), ...(project ? { before: project.name } : {}) }, projects.filter(p => p.id !== id), values);
  const { value } = plan;
  const scope = () => { const now = workspaceEditSession(useAuthStore.getState()); return [now?.uid, now?.workspaceId, now?.sampleSession]; };
  const asked = scope();
  return {
    name: plan.name,
    saved: async read => {
      const kept = await savedName(read) ?? plan.name;
      if (scope().every((part, i) => part === asked[i])) useLedgerStore.setState(state => ({
        projects: state.projects.map(p => (p.id === id ? { ...p, name: kept } : p)),
        ...(value ? { dimensionNodes: [...(state.dimensionNodes || []).filter(node => node.id !== value.id || labelKey(node.dimensionId) !== 'project'), { ...value, description: kept }] } : {}),
      }));
      return kept;
    },
  };
}
