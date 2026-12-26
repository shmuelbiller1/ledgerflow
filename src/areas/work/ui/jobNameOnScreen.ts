import { labelKey } from '../../../lib/canonicalLineDimensions';
import { useLedgerStore } from '../../../stores/useLedgerStore';
import { planJobName } from '../domain/jobNames';

/**
 * The name the server will give a project, so the screen shows it at once: with a number after it when another project has
 * the same one. `saved` puts the renamed label value on the screen as well; call it when the save went through.
 */
export function jobNameOnScreen(name: string, id = ''): { name: string; saved: () => void } {
  const { projects, dimensionNodes } = useLedgerStore.getState();
  const project = projects.find(p => p.id === id);
  if (!name.trim() || (project && project.name === name)) return { name, saved: () => {} };
  const values = (dimensionNodes || []).filter(node => labelKey(node.dimensionId) === 'project');
  const plan = planJobName({ id, name, createdAt: project?.createdAt ?? new Date().toISOString(), ...(project ? { before: project.name } : {}) }, projects.filter(p => p.id !== id), values);
  const { value } = plan;
  return {
    name: plan.name,
    saved: () => { if (value) useLedgerStore.setState(state => ({ dimensionNodes: [...(state.dimensionNodes || []).filter(node => node.id !== value.id || labelKey(node.dimensionId) !== 'project'), value] })); },
  };
}
