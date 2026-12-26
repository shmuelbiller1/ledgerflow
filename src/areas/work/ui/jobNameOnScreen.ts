import { labelKey } from '../../../lib/canonicalLineDimensions';
import { workspaceEditSession } from '../../../lib/guestActor';
import { useAuthStore } from '../../../stores/useAuthStore';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { planJobName } from '../domain/jobNames';

/**
 * The name the server will give a project, so the screen shows it at once: with a number after it when another project has
 * the same one. `saved` puts the renamed label value on the screen as well; call it when the save went through
 * (it does nothing once another company or person is on the screen).
 */
export function jobNameOnScreen(name: string, id = ''): { name: string; saved: () => void } {
  const { projects, dimensionNodes } = useLedgerStore.getState();
  const project = projects.find(p => p.id === id);
  if (!name.trim() || (project && project.name === name)) return { name, saved: () => {} };
  const values = (dimensionNodes || []).filter(node => labelKey(node.dimensionId) === 'project');
  const plan = planJobName({ id, name, createdAt: project?.createdAt ?? new Date().toISOString(), ...(project ? { before: project.name } : {}) }, projects.filter(p => p.id !== id), values);
  const { value } = plan;
  const scope = () => { const now = workspaceEditSession(useAuthStore.getState()); return [now?.uid, now?.workspaceId, now?.sampleSession]; };
  const asked = scope();
  return {
    name: plan.name,
    saved: () => { if (value && scope().every((part, i) => part === asked[i])) useLedgerStore.setState(state => ({ dimensionNodes: [...(state.dimensionNodes || []).filter(node => node.id !== value.id || labelKey(node.dimensionId) !== 'project'), value] })); },
  };
}
