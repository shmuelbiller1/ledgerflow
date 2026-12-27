import { useKeptState } from '../../hooks/useKeptState';
import { workspaceActor } from '../../lib/guestActor';
import { deleteProjectWithUndo } from '../../lib/projectUndo';
import { useDialog, useGuardedClose } from '../../hooks/useDialog';
import { useState, useMemo, useId, useCallback } from 'react';
import { Project, Transaction } from '../../types';

import { safeConfirm } from '../../lib/utils';
import { useProjectResults } from '../../areas/work/ui/useProjectResults';
import { projectSuppliers } from '../../areas/reports/domain/projectSuppliers';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { toast } from 'sonner';
import { useAuthStore } from '../../stores/useAuthStore';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { isProjectEntry } from '../../areas/work/domain/projectLines';
import { inlineRecordAdapter } from '../../lib/inlineRecordAdapter';
import { jobNameOnScreen } from '../../areas/work/ui/jobNameOnScreen';
import { jobReader } from '../../areas/work/domain/jobNames';
import { useCommandDispatcher } from '../../hooks/useSystemContext';
import { useEntityOperations } from '../../hooks/useEntityOperations';
import { useLedgerCollections } from '../../hooks/useLedgerCollections';
import {
  allProjectTemplates,
  instantiateProjectFromTemplate,
  projectTasksFromProject,
  saveProjectAsTemplateMetadata,
} from '../../areas/work/domain/projectTemplates';
import { ProjectsView } from './ProjectsView';
import { useUIStore } from '../../stores/useUIStore';
import ProjectRecordPage from '../../areas/work/ui/ProjectRecordPage';
import { projectsWords } from '../../locales/areas/projects';
import { useArea } from '../../locales/useArea';
import { useCurrentRole } from '../../hooks/useCurrentRole';
function withOccurrenceKeys<T>(items: T[], keyForItem: (item: T) => string) {
  const occurrences = new Map<string, number>();
  return items.map(item => {
    const contentKey = keyForItem(item);
    const occurrence = occurrences.get(contentKey) ?? 0;
    occurrences.set(contentKey, occurrence + 1);
    return { item, key: JSON.stringify([contentKey, occurrence]) };
  });
}

const PROJECT_FORM_FIELDS = ['name', 'status', 'type', 'budgetCents', 'description'] as const;

function useProjectsModel() {
  const words = useArea(projectsWords);
  // With no current workspace the save fails and keeps the draft; a viewer inside a workspace stays read-only.
  const hasWorkspace = useAuthStore(s => Boolean(s.currentWorkspaceId));
  const canWrite = useCurrentRole() !== 'viewer' || !hasWorkspace;
  const formId = useId();
  const user = useAuthStore(workspaceActor);
  const projects = useLedgerStore(s => s.projects);
  const transactions = useLedgerStore(s => s.transactions);
  const bills = useLedgerStore(s => s.bills);
  useLedgerStore(s => s.budgets);
  const vendors = useLedgerStore(s => s.vendors);
  const payments = useLedgerStore(s => s.payments);
  const vendorCredits = useLedgerStore(s => s.vendorCredits);
  const accounts = useLedgerStore(s => s.accounts);
  const homeCurrency = useBookCurrency();
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const jobs = useMemo(() => jobReader(projects, dimensionNodes || []), [projects, dimensionNodes]);
  const isProjectTx = useCallback((t: Transaction, p: Project) => isProjectEntry(t, p, dimensionNodes || [], jobs), [dimensionNodes, jobs]);
  const { loading } = useLedgerCollections('bills', 'budgets', 'payments', 'vendorCredits', 'vendors');
  useCommandDispatcher();
  const { addEntity, updateEntity } = useEntityOperations();
  const onAdd = (data: Partial<Project>) => addEntity('projects', { ...data, ...(data.name ? { name: jobNameOnScreen(data.name).name } : {}) });
  const onUpdate = async (id: string, data: Partial<Project>, openedAs?: Project) => {
    const job = data.name ? jobNameOnScreen(data.name, id) : null;
    const sent = job ? { ...data, name: job.name } : data;
    const answer = await updateEntity('projects', id, openedAs ? { ...sent, openedAs } : sent);
    if (answer) await job?.saved(() => inlineRecordAdapter.read({ collection: 'projects', id }));
    return answer;
  };
  const onDelete = async (id: string) => {
    return deleteProjectWithUndo(id);
  };
  const [searchTerm, setSearchTerm] = useKeptState('projects.search', '');
  const [activeSubTab, setActiveSubTab] = useState<'pipeline' | 'list' | 'profitability'>('pipeline');
  const [isNewProjectModalOpen, setIsNewProjectModalOpen] = useState(false);
  const [editingProject, setProjectForm] = useState<Project | null>(null);
  /** the project as the form was opened with it */
  const [openedProject, setOpenedProject] = useState<Project | null>(null);
  const setEditingProject = (project: Project | null) => {
    if (project?.id !== openedProject?.id) setOpenedProject(project);
    setProjectForm(project);
  };
  const [_saving, setSaving] = useState(false);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);

  const [newProject, setNewProject] = useState<Partial<Project>>({
    name: '',
    description: '',
    type: 'general',
    status: 'active',
    budgetCents: 0
  });
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const newProjectDirty = Boolean(
    (newProject.name || '').trim() ||
    (newProject.description || '').trim() ||
    (newProject.type && newProject.type !== 'general') ||
    (newProject.budgetCents || 0) !== 0 ||
    selectedTemplateId,
  );
  const closeNewProjectModal = useGuardedClose(
    newProjectDirty,
    words('projects.project'),
    () => {
      setIsNewProjectModalOpen(false);
      setSelectedTemplateId('');
      setNewProject({
        name: '',
        description: '',
        type: 'general',
        status: 'active',
        budgetCents: 0,
      });
    },
    isNewProjectModalOpen,
  );
  const { dialogProps: overlay1DialogProps, titleId: overlay1TitleId } = useDialog(closeNewProjectModal, isNewProjectModalOpen);

  const baseEditingProject = projects.find(p => p.id === editingProject?.id);
  const editProjectDirty = Boolean(
    editingProject && baseEditingProject && (
      editingProject.name !== baseEditingProject.name ||
      editingProject.status !== baseEditingProject.status ||
      editingProject.type !== baseEditingProject.type ||
      (editingProject.budgetCents || 0) !== (baseEditingProject.budgetCents || 0) ||
      (editingProject.description || '') !== (baseEditingProject.description || '')
    ),
  );
  const closeEditProjectModal = useGuardedClose(
    editProjectDirty,
    words('projects.project'),
    () => setEditingProject(null),
    Boolean(editingProject),
  );
  const { dialogProps: overlay2DialogProps, titleId: overlay2TitleId } = useDialog(closeEditProjectModal, !!editingProject);
  const projectTemplates = useMemo(() => allProjectTemplates(projects), [projects]);

  const handleApplyTemplate = (tplId: string) => {
    setSelectedTemplateId(tplId);
    const tpl = projectTemplates.find(t => t.id === tplId);
    if (!tpl) return;
    setNewProject(prev => ({
      ...instantiateProjectFromTemplate(tpl, prev.name?.trim() ? prev.name : tpl.name),
    }));
  };

  const handleToggleProjectTask = async (project: Project, taskId: string) => {
    const updatedTasks = projectTasksFromProject(project).map(t =>
      t.id === taskId ? { ...t, done: !t.done } : t);
    await onUpdate(project.id, {
      metadata: { ...(project.metadata || {}), tasks: updatedTasks },
    });
  };

  const handleSaveProjectTemplate = async (project: Project) => {
    const nextMetadata = saveProjectAsTemplateMetadata(project, `${project.name} Template`);
    await onUpdate(project.id, { metadata: nextMetadata });
    toast.success(words('projects.savedTemplateFutureProjects', { name: project.name }));
  };

  const handleAddProject = async () => {
    if (!newProject.name || !onAdd) return;
    setSaving(true);
    try {
      const createdAt = new Date().toISOString();
      const ref = await onAdd({ ...newProject, uid: user?.uid || '', createdAt });
      if (!ref) throw new Error(words('projects.projectWasNotSaved'));
      setIsNewProjectModalOpen(false);
      setNewProject({
        name: '',
        description: '',
        type: 'general',
        status: 'active',
        budgetCents: 0
      });
      toast.success(words('projects.projectInitializedSuccessfully'));
    } catch {
      toast.error(words('projects.failedInitializeProject'));
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateProject = async () => {
    if (!editingProject || !openedProject || !onUpdate) return;
    setSaving(true);
    try {
      // only what this form changed: a colleague's tasks, or another field of theirs, stay
      const changed = PROJECT_FORM_FIELDS.filter(field => (editingProject[field] ?? null) !== (openedProject[field] ?? null));
      if (changed.length) await onUpdate(editingProject.id, Object.fromEntries(changed.map(field => [field, editingProject[field]])), openedProject);
      setEditingProject(null);
      toast.success(words('projects.projectUpdatedSuccessfully'));
    } catch {
      toast.error(words('projects.failedUpdateProject'));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteProject = async (id: string) => {
    if (!onDelete) return;
    const project = projects.find(p => p.id === id);
    if (!project) return;

    const referencingTxs = transactions.filter(t => isProjectTx(t, project));
    const referencingBills = (bills || []).filter(b => b.projectId === id || b.metadata?.projectId === id);

    let confirmMsg = words('projects.youSureYouWantDelete');
    if (referencingTxs.length > 0 || referencingBills.length > 0) {
      confirmMsg = words('projects.warningTransactionSBillS', { count: referencingTxs.length, count2: referencingBills.length, name: project.name });
    }

    if (!safeConfirm(confirmMsg)) return;
    try {
      await onDelete(id);
      if (selectedProjectId === id) setSelectedProjectId(null);
    } catch {
      toast.error(words('projects.deletionFailed'));
    }
  };

  const filteredProjects = useMemo(() => {
    return projects.filter(p => {
      const term = searchTerm.toLowerCase();
      if (!term) return true;
      const searchStr = `${p.name || ''} ${p.description || ''} ${p.tags?.join(' ') || ''} ${p.metadata ? JSON.stringify(p.metadata) : ''}`.toLowerCase();
      return searchStr.includes(term);
    });
  }, [projects, searchTerm]);

  const { results: projectStats, state: resultsState, retry: retryResults } = useProjectResults(projects);

  const selectedProject = useMemo(() =>
    projects.find(p => p.id === selectedProjectId),
  [projects, selectedProjectId]);

  const projectVendors = useMemo(() => {
    if (!selectedProjectId) return [];
    const selectedP = projects.find(p => p.id === selectedProjectId);
    if (!selectedP) return [];

    return projectSuppliers(selectedProjectId, vendors, { bills, payments, vendorCredits }, { transactions, accounts, nodes: dimensionNodes || [], projects, homeCurrency });
  }, [selectedProjectId, projects, transactions, accounts, bills, payments, vendorCredits, vendors, dimensionNodes, homeCurrency]);

  return { canWrite, withOccurrenceKeys, formId, projects, transactions, loading, onUpdate, searchTerm, setSearchTerm, activeSubTab, setActiveSubTab, isNewProjectModalOpen, setIsNewProjectModalOpen, closeNewProjectModal, overlay1DialogProps, overlay1TitleId, editingProject, setEditingProject, closeEditProjectModal, overlay2DialogProps, overlay2TitleId, selectedProjectId, setSelectedProjectId, newProject, setNewProject, selectedTemplateId, projectTemplates, handleApplyTemplate, handleToggleProjectTask, handleSaveProjectTemplate, handleAddProject, handleUpdateProject, handleDeleteProject, filteredProjects, projectStats, resultsState, retryResults, selectedProject, projectVendors };
}

export type ProjectsModel = NonNullable<ReturnType<typeof useProjectsModel>>;

export default function Projects() {
  const requestedId = useUIStore(s => s.focusRecord?.type === 'project' ? s.focusRecord.id : null);
  return requestedId ? <ProjectRecordPage id={requestedId} /> : <ProjectList />;
}

function ProjectList() {
  const model = useProjectsModel();
  return <ProjectsView {...model} />;
}
