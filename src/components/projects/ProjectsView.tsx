import { Suspense } from 'react';
import { toast } from 'sonner';
import { screenLazy as lazy } from '../../lib/screenLazy';
import { useReportText } from '../reporting/useReportText';
import { usePartialReportInputs } from '../../hooks/usePartialReportInputs';
import { useScreenDataHealth } from '../../hooks/useScreenDataHealth';
import { useAuthStore } from '../../stores/useAuthStore';
import { useDataNeedsStore } from '../../stores/useDataNeedsStore';
import { ScreenDataNotice } from '../ui/ScreenDataNotice';
import { RecordInlineField } from '../ui/RecordInlineField';
import ProjectActivities from '../../areas/work/ui/ProjectActivities';
import { ProjectInlineDetails } from '../../areas/work/ui/ProjectInlineDetails';
import { BrainCircuit, Pencil, Plus, Search, FolderKanban, Trash2, Target, Users, BookOpen, DollarSign, BarChart3, Calendar, LayoutDashboard, List } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { cn, minorToMajor, parseAmountToCents, formatCurrency } from '../../lib/utils';
import { baseAbsoluteTotal, isPostable } from '../../lib/txFilters';
import AsyncButton from '../ui/AsyncButton';
import ProjectPipeline from '../../areas/work/ui/ProjectPipeline';
import { Labelled } from '../ui/Labelled';
import { EmptyState } from '../ui/EmptyState';
import { LoadingState } from '../ui/LoadingState';
import { projectTasksFromProject } from '../../areas/work/domain/projectTemplates';
import { splitRuleProblems, splitRulesSaveProblem, formatSplitPercentage } from '../../areas/work/domain/projectSplitRules';
import type { ProjectsModel } from './Projects';
import { inBackground } from '../../lib/inBackground';
import { percentWidthStyle, percentOf } from '../../lib/percentBar';
import { projectsWords } from '../../locales/areas/projects';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { stateWord } from '../../lib/stateWord';

const ProjectProfitability = lazy(() => import('../../areas/work/ui/ProjectProfitabilityView'));
function ProfitabilityTab({ transactions }: Pick<ProjectsModel, 'transactions'>) {
  const reportText = useReportText();
  const workspace = useAuthStore(s => s.currentWorkspaceId);
  const guest = useAuthStore(s => s.isGuest && !s.user);
  const current = useDataNeedsStore(s => s.loadedWorkspaceId === workspace);
  const health = useScreenDataHealth(['transactions']);
  const partial = usePartialReportInputs(['transactions']);
  const pending = <p role="status">{reportText('r.loading-report-records', 'Loading report records…')}</p>;
  if (!workspace || (!guest && !current)) return pending;
  if (health.failedKeys.length) return <ScreenDataNotice failedKeys={health.failedKeys} message={health.message} onRetry={health.retry} />;
  if (!health.ready) return pending;
  return <Suspense fallback={pending}>
    {partial && <p role="alert">{reportText('r.project-capped', 'Only part of the journal is loaded. Project figures and rankings are provisional.')}</p>}
    <ProjectProfitability transactions={transactions.filter(t => t.workspaceId === workspace)} partial={partial} formatCurrency={formatCurrency} /></Suspense>;
}

export function ProjectsView({ canWrite, withOccurrenceKeys, isProjectTx, formId, projects, transactions, loading, onUpdate, searchTerm, setSearchTerm, activeSubTab, setActiveSubTab, isNewProjectModalOpen, setIsNewProjectModalOpen, closeNewProjectModal, overlay1DialogProps, overlay1TitleId, editingProject, setEditingProject, closeEditProjectModal, overlay2DialogProps, overlay2TitleId, selectedProjectId, setSelectedProjectId, newProject, setNewProject, selectedTemplateId, projectTemplates, handleApplyTemplate, handleToggleProjectTask, handleSaveProjectTemplate, handleAddProject, handleUpdateProject, handleDeleteProject, filteredProjects, projectStats, resultsState, retryResults, selectedProject, projectVendors }: ProjectsModel) {
  const words = useArea(projectsWords);
  const reportText = useReportText();
  const projectCurrency = useBookCurrency();
  return (
    <div className="w-full space-y-6 max-w-[1600px] mx-auto pb-12">
      {/* Header with brand gold backdrop */}
      <div className="relative overflow-hidden bg-gradient-to-r from-[var(--brass-soft)] via-[var(--surface)]/40 to-[var(--panel)] p-6 rounded-2xl border border-[var(--brass-line)]/50 shadow-sm">
        <div className="absolute -top-16 -left-16 w-56 h-56 bg-[var(--brass)] opacity-10 rounded-full blur-3xl hidden md:block pointer-events-none" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[var(--brass-soft)] border border-[var(--brass-line)]/60 text-xs font-mono text-[var(--brass-text)] font-semibold mb-2 shadow-xs">
              <FolderKanban aria-hidden="true" size={12} />
              {words('projectsView.dimensionalCostArchitecture')}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-[var(--text)] tracking-tight">{words('projectsView.projectInitiativeTracking')}</h1>
            <p className="text-xs text-[var(--muted)] font-medium mt-1">{words('projectsView.initiativePerformanceManagementPairedMulti')}</p>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <div className="flex flex-wrap items-center bg-[var(--surface)]/80 p-1 rounded-xl border border-[var(--line)] shadow-inner backdrop-blur-sm">
              <button
                onClick={() => setActiveSubTab('pipeline')}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-semibold uppercase tracking-wider transition-all gap-1.5 flex items-center cursor-pointer",
                  activeSubTab === 'pipeline'
                    ? "bg-gradient-to-r from-[var(--brass)] via-[var(--brass-hover)] to-[var(--brass)] text-[var(--on-brass)] font-bold shadow-sm"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                )}
              >
                 <LayoutDashboard aria-hidden="true" size={13} /> {words('projectsView.board')}
              </button>
              <button
                onClick={() => setActiveSubTab('list')}
                className={cn(
                  "px-3 py-1.5 rounded-lg text-xs font-semibold uppercase tracking-wider transition-all gap-1.5 flex items-center cursor-pointer",
                  activeSubTab === 'list'
                    ? "bg-gradient-to-r from-[var(--brass)] via-[var(--brass-hover)] to-[var(--brass)] text-[var(--on-brass)] font-bold shadow-sm"
                    : "text-[var(--muted)] hover:text-[var(--text)]"
                )}
              >
                <List aria-hidden="true" size={13} /> {words('projectsView.list')}
              </button>
              <button type="button" aria-pressed={activeSubTab === 'profitability'} onClick={() => setActiveSubTab('profitability')}
                className="option-state min-h-11 rounded-lg px-3 text-xs font-semibold">{reportText('r.profitability', 'Profitability')}</button>
            </div>
            {activeSubTab !== 'profitability' && <div className="relative group">
              <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)] group-focus-within:text-[var(--brass-text)] transition-colors" size={14} />
              <input
                aria-label={words('projectsView.searchProjectsTags')}
                type="text"
                placeholder={words('projectsView.searchProjectsTags2')}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="input-field pl-9 pr-4 py-2 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-xs focus:outline-none focus:border-[var(--focus)] focus:ring-1 focus:ring-[var(--focus)] transition-all w-52 sm:w-60 text-[var(--text)] placeholder:text-[var(--faint)] font-medium"
              />
            </div>}
            {canWrite && (
              <button
                onClick={() => setIsNewProjectModalOpen(true)}
                className="h-9 px-4 bg-gradient-to-r from-[var(--brass)] via-[var(--brass-hover)] to-[var(--brass)] text-[var(--on-brass)] hover:opacity-95 rounded-xl text-xs font-bold transition-all active:scale-95 flex items-center gap-1.5 shadow-md hover:shadow-lg cursor-pointer"
              >
                <Plus aria-hidden="true" size={15} />
                {words('projectsView.initializeProject')}
              </button>
            )}
          </div>
        </div>
      </div>

      {activeSubTab !== 'profitability' && resultsState !== 'complete' && (
        <p role="status" className="flex flex-wrap items-center gap-3 rounded-xl border border-[var(--line)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--text)]">
          {words(resultsState === 'waiting' ? 'projectsView.olderEntriesBeingAdded' : 'projectsView.olderEntriesMissing')}
          {resultsState === 'partial' && <button type="button" onClick={retryResults} className="min-h-11 rounded-xl border border-[var(--line)] px-4 text-xs font-bold hover:bg-[var(--panel)]">{words('projectsView.tryAgain')}</button>}
        </p>
      )}

      {activeSubTab === 'profitability' ? <ProfitabilityTab transactions={transactions} /> : activeSubTab === 'pipeline' ? (
         <ProjectPipeline
           projects={filteredProjects}
           projectStats={projectStats}
           canWrite={canWrite}
           onUpdateProject={async (id, data) => { if (onUpdate) await onUpdate(id, data); }}
         />
      ) : (
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Project List */}
        <div className="xl:col-span-2 space-y-3">
          {loading && <LoadingState what={words('projectsView.projects')} />}
          {!loading && filteredProjects.length === 0 && (
            <EmptyState
              title={projects.length ? words('projectsView.noProjectsMatchSearch') : words('projectsView.noProjectsYet')}
              description={projects.length ? words('projectsView.tryOtherWordsClearSearch') : words('projectsView.projectGroupsIncomeCostsOne')}
              actionLabel={projects.length ? words('projectsView.clearSearch') : (canWrite ? words('projectsView.newProject') : undefined)}
              onAction={projects.length ? () => setSearchTerm('') : (canWrite ? () => setIsNewProjectModalOpen(true) : undefined)}
            />
          )}
          {filteredProjects.map((project) => {
            const stats = projectStats[project.id];
            const progress = stats.budgetCents > 0 ? percentOf(stats.expenseCents, stats.budgetCents) : 0;

            return (
              <motion.div
                key={project.id}
                layoutId={project.id}
                onClick={() => setSelectedProjectId(project.id)}
                className={cn(
                  "p-5 rounded-xl border transition-all cursor-pointer group relative overflow-hidden",
                  selectedProjectId === project.id
                    ? "bg-[var(--contrast-bg)] border-[var(--line)] text-[var(--contrast-fg)] shadow-xs"
                    : "bg-[var(--surface)] border-[var(--line)]/80 hover:border-[var(--line)] text-[var(--text)] shadow-3xs"
                )}
              >
                {selectedProjectId === project.id && (
                  <div className="absolute inset-0 technical-grid opacity-10 pointer-events-none" />
                )}

                  <div className="flex items-start justify-between mb-4 relative z-10">
                    <div className="flex items-center gap-4">
                      <button type="button" aria-pressed={selectedProjectId === project.id} aria-label={words('projectsView.showProject', { name: project.name })}
                        onClick={(e) => { e.stopPropagation(); setSelectedProjectId(project.id); }}
                        className="option-state w-11 h-11 shrink-0 rounded-lg flex items-center justify-center border border-[var(--line)] transition-all">
                        <FolderKanban aria-hidden="true" size={18} />
                      </button>
                      <div dir="auto">
                        <ProjectInlineDetails project={project} canWrite={canWrite} />
                        <h2 className="font-bold text-sm tracking-tight"><RecordInlineField collection="projects" record={project} field="name" canEdit={canWrite} label={words('projectPipeline.name', { name: project.name })} /></h2>
                        <div className="flex items-center gap-1.5 mt-1">
                          <span className={cn("px-1.5 py-0.5 rounded text-xs font-bold uppercase tracking-wider", selectedProjectId === project.id ? "bg-[var(--surface)]/10 text-[var(--contrast-fg)]" : "bg-[var(--elevated)] text-[var(--text)]")}>
                            {stateWord(project.type)}
                          </span>
                          <span className={cn("px-1.5 py-0.5 rounded text-xs font-bold uppercase tracking-wider border", selectedProjectId === project.id ? "border-white/10 text-[var(--contrast-fg)]/80" : "border-[var(--line)] text-[var(--muted)]")}>
                            {stateWord(project.status)}
                          </span>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-4">
                      {canWrite && <div className="flex items-center gap-1 bg-[var(--surface)]/5 p-0.5 rounded-lg border border-[var(--line)]/10">
                        <button
                          aria-label={words('projectsView.editProject', { name: project.name })}
                          onClick={(e) => {
                            e.stopPropagation();
                            setEditingProject(project);
                          }}
                          className={cn(
                            "p-1.5 rounded-md transition-all",
                            selectedProjectId === project.id ? "text-[var(--contrast-fg)]/80 hover:text-[var(--contrast-fg)] hover:bg-[var(--surface)]/10" : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--ink)]"
                          )}
                        >
                          <Pencil aria-hidden="true" size={12} />
                        </button>
                        <AsyncButton
                          aria-label={words('projectsView.deleteProject', { name: project.name })}
                          onClick={async (e) => {
                            e?.stopPropagation();
                            inBackground(handleDeleteProject(project.id));
                          }}
                          className={cn(
                            "p-1.5 rounded-md transition-all",
                            selectedProjectId === project.id ? "text-[var(--contrast-fg)]/80 hover:text-[var(--neg)] hover:bg-[var(--surface)]/10" : "text-[var(--muted)] hover:text-[var(--neg)] hover:bg-[var(--neg)]/10"
                          )}
                        >
                          <Trash2 aria-hidden="true" size={12} />
                        </AsyncButton>
                      </div>}
                      <div className="text-right">
                        <p className={cn("text-xs font-bold uppercase tracking-wider mb-0.5", selectedProjectId === project.id ? "text-[var(--contrast-fg)]/75" : "text-[var(--muted)]")}>{words('projectsView.netImpact')}</p>
                        <p className={cn("text-base font-bold font-mono tracking-tight", stats.actualCents < 0 ? (selectedProjectId === project.id ? "text-[var(--neg)]" : "font-semibold text-[var(--neg)] dark:text-[var(--neg)]") : (selectedProjectId === project.id ? "text-[var(--pos)]" : "font-semibold text-[var(--pos)] dark:text-[var(--pos)]"))}>
                          {formatCurrency(stats.actualCents, projectCurrency)}
                        </p>
                      </div>
                    </div>
                  </div>

                <div className="grid grid-cols-3 gap-4 mb-4 relative z-10 pt-2 border-t border-[var(--line)]/10">
                  <div className="space-y-0.5">
                    <p className={cn("text-xs font-bold uppercase tracking-wider", selectedProjectId === project.id ? "text-[var(--contrast-fg)]/75" : "text-[var(--muted)]")}>{words('projectsView.allocated')}</p>
                    <p className="font-semibold font-mono text-xs tabular-nums">{formatCurrency(stats.budgetCents, projectCurrency)}</p>
                  </div>
                  <div className="space-y-0.5">
                    <p className={cn("text-xs font-bold uppercase tracking-wider", selectedProjectId === project.id ? "text-[var(--contrast-fg)]/75" : "text-[var(--muted)]")}>{words('projectsView.costBurn')}</p>
                    <p className="font-semibold font-mono text-xs tabular-nums">{formatCurrency(stats.expenseCents, projectCurrency)}</p>
                  </div>
                  <div className="space-y-0.5">
                    <p className={cn("text-xs font-bold uppercase tracking-wider", selectedProjectId === project.id ? "text-[var(--contrast-fg)]/75" : "text-[var(--muted)]")}>{words('projectsView.usage')}</p>
                    <p className="font-semibold font-mono text-xs">{progress.toFixed(1)}%</p>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className={cn("h-1.5 w-full rounded-full overflow-hidden relative z-10", selectedProjectId === project.id ? "bg-[var(--surface)]/20" : "bg-[var(--line)]")}>
                  <motion.div
                    initial={{ width: 0 }}
                    animate={percentWidthStyle(progress)}
                    className={cn(
                      "h-full rounded-full",
                      selectedProjectId === project.id
                        ? "bg-[var(--surface)]"
                        : (progress > 90 ? "bg-[var(--neg)]" : progress > 70 ? "bg-[var(--warn)]" : "bg-[var(--brass)]")
                    )}
                  />
                </div>
              </motion.div>
            );
          })}
        </div>

        {/* Project Detail Sidebar */}
        <div className="space-y-4">
          <AnimatePresence mode="wait">
            {selectedProject ? (
              <motion.div
                key={selectedProject.id}
                initial={{ opacity: 0, scale: 0.98 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.98 }}
                className="bg-[var(--surface)] rounded-xl border border-[var(--line)]/80 shadow-3xs p-5 relative overflow-hidden"
              >
                <div className="absolute inset-0 technical-grid opacity-[0.01] pointer-events-none" />
                <div className="relative z-10">
                  <div className="flex items-center justify-between mb-4 pb-2 border-b border-[var(--line)]">
                    <div>
                      <h3 className="text-xs font-bold uppercase tracking-widest text-[var(--muted)]">{words('projectsView.collaborators')}</h3>
                      <h2 className="text-sm font-black text-[var(--text)] tracking-tight mt-0.5">{selectedProject.name}</h2>
                    </div>
                    <div className="w-8 h-8 bg-[var(--ink)] border border-[var(--line)]/60 rounded-lg flex items-center justify-center">
                      <Users aria-hidden="true" size={14} className="text-[var(--muted)]" />
                    </div>
                  </div>

                  <div className="space-y-2">
                    {projectVendors.length > 0 ? projectVendors.map(vendor => (
                      <div key={vendor.id} className="flex items-center justify-between p-3 bg-[var(--ink)] rounded-xl border border-[var(--line)]/60 hover:border-[var(--line)] transition-all">
                        <div className="flex items-center gap-3">
                          <div className="w-8 h-8 rounded-lg bg-[var(--contrast-bg)] flex items-center justify-center text-[var(--contrast-fg)] font-black text-xs shadow-3xs">
                            {vendor.name[0]}
                          </div>
                          <div>
                            <p className="text-xs font-bold text-[var(--text)]">{vendor.name}</p>
                            <p className="text-xs text-[var(--muted)] uppercase tracking-wider font-bold">{stateWord(vendor.type)}</p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="text-xs font-bold font-mono text-[var(--text)] col-span-1 tabular-nums">
                            {formatCurrency(
                              transactions.filter(t =>
                                isPostable(t) && selectedProject && isProjectTx(t, selectedProject) &&
                                (t.metadata?.vendorId === vendor.id || t.payee?.toLowerCase() === vendor.name.toLowerCase())
                              ).reduce((sum, t) => sum + baseAbsoluteTotal(t, projectCurrency), 0), projectCurrency
                            )}
                          </p>
                          <p className="text-xs text-[var(--muted)] uppercase tracking-wider">{words('projectsView.settled')}</p>
                        </div>
                      </div>
                    )) : (
                      <div className="text-center py-10 bg-[var(--ink)]/50 rounded-xl border border-dashed border-[var(--line)]">
                        <div className="w-10 h-10 bg-[var(--ink)] border border-[var(--line)] rounded-lg flex items-center justify-center mx-auto mb-3 opacity-60">
                          <BrainCircuit aria-hidden="true" size={18} className="text-[var(--muted)]" />
                        </div>
                        <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider">{words('projectsView.noActiveProjectMembers')}</p>
                      </div>
                    )}
                  </div>

                  <div className="mt-5 pt-4 border-t border-[var(--line)]">
                    <div className="flex items-center gap-2 mb-3">
                      <div className="w-1.5 h-4 bg-[var(--brass)] rounded-full" />
                      <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">{words('projectsView.splitTranches')}</h2>
                    </div>

                    <div className="space-y-3">
                      {selectedProject.splitRules && withOccurrenceKeys(selectedProject.splitRules, rule => JSON.stringify([rule.partnerId, rule.partnerName, rule.percentage])).map(({ item: rule, key }) => (
                        <div key={key} className="space-y-1">
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-semibold text-[var(--muted)]">{rule.partnerName}</span>
                            <span className="text-xs font-bold font-mono text-[var(--text)]">{formatSplitPercentage(rule.percentage)}%</span>
                          </div>
                          <div className="h-1 w-full bg-[var(--line)] rounded-full overflow-hidden">
                            <div className="h-full bg-[var(--brass)]" style={percentWidthStyle(rule.percentage)} />
                          </div>
                          {/* R-10 (#924): the line says what is wrong with it, in the place the number is */}
                          {splitRuleProblems(selectedProject.splitRules ?? []).filter(problem => 'line' in problem && problem.line === selectedProject.splitRules!.indexOf(rule) + 1).map(problem => (
                            <p key={problem.kind} role="alert" className="text-xs text-[var(--negative,var(--muted))]">{problem.message}</p>
                          ))}
                        </div>
                      ))}
                      {!selectedProject.splitRules?.length && (
                        <p className="text-xs text-[var(--muted)] font-bold italic">{words('projectsView.noSplitAllocationsConfigured')}</p>
                      )}
                      {/* and the set as a whole: a share set that does not add to 100 splits nothing */}
                      {Boolean(selectedProject.splitRules?.length) && splitRulesSaveProblem(selectedProject.splitRules!) && (
                        <p role="status" data-testid="split-rules-total" className="text-xs text-[var(--muted)]">
                          {splitRulesSaveProblem(selectedProject.splitRules!)}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* A-126: Project Tasks & Save as Template */}
                  <div className="mt-5 pt-4 border-t border-[var(--line)] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--text)]">{words('projectsView.templateTasksBudgets')}</h2>
                      {canWrite && <button
                        type="button"
                        onClick={() => { if (canWrite) void handleSaveProjectTemplate(selectedProject).catch(() => toast.error(words('projects.failedUpdateProject'))); }}
                        className="text-xs font-bold uppercase tracking-wider text-[var(--brass-text)] dark:text-[var(--brass-text)] hover:underline"
                      >
                        {words('projectsView.saveAsTemplate')}
                      </button>}
                    </div>
                    {projectTasksFromProject(selectedProject).length === 0 ? (
                      <p className="text-xs text-[var(--muted)] italic">{words('projectsView.noChecklistTasksAttachedProject')}</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {projectTasksFromProject(selectedProject).map(task => (
                          <li key={task.id} className="flex items-center justify-between gap-2 text-xs">
                            <label className="inline-flex items-center gap-2 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={task.done}
                                disabled={!canWrite}
                                onChange={() => { if (canWrite) void handleToggleProjectTask(selectedProject, task.id).catch(() => toast.error(words('projects.failedUpdateProject'))); }}
                                className="rounded border-[var(--line)]"
                              />
                              <span className={task.done ? 'line-through text-[var(--muted)]' : 'text-[var(--text)]'}>
                                {task.title}
                              </span>
                            </label>
                            <span className="tabular-nums font-mono text-xs text-[var(--muted)]">
                              {formatCurrency(task.budgetCents, projectCurrency)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <ProjectActivities project={selectedProject} canWrite={canWrite} onSave={onUpdate} />

                  <div className="mt-6 pt-4 border-t border-[var(--line)]">
                    <div className="min-w-0 space-y-1"><button className="disabled:cursor-not-allowed disabled:opacity-50 w-full min-h-11 bg-[var(--contrast-bg)] hover:brightness-95 text-[var(--contrast-fg)] rounded-xl font-bold uppercase tracking-wider text-xs transition-all flex items-center justify-center gap-2 shadow-3xs cursor-pointer" type="button" disabled aria-describedby="brief-help" title={words('projectsView.projectBriefGenerationNotAvailable')} aria-label={words('projectsView.generateBrief')}>
                      <BarChart3 aria-hidden="true" size={12} className="text-[var(--faint)]" />
                      {words('projectsView.generateBrief')}
                    </button>
            <p id="brief-help" className="text-xs text-[var(--muted)] max-w-sm">{words('projectsView.projectBriefGenerationNotAvailable')}</p></div>
                  </div>
                </div>
              </motion.div>
            ) : (
              <div className="bg-[var(--surface)]/30 rounded-xl border border-dashed border-[var(--line)] p-4 md:p-8 text-center h-full flex flex-col items-center justify-center">
                <div className="w-12 h-12 bg-[var(--surface)] rounded-lg shadow-3xs flex items-center justify-center text-[var(--muted)] border border-[var(--line)] mx-auto mb-4">
                  <BrainCircuit aria-hidden="true" size={20} />
                </div>
                <h2 className="text-xs font-bold text-[var(--text)] mb-1 uppercase tracking-wider">{words('projectsView.selectInitiative')}</h2>
                <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-wider max-w-[200px] mx-auto leading-relaxed">
                  {words('projectsView.selectWorkflowFolderFromLeft')}
                </p>
              </div>
            )}
          </AnimatePresence>
        </div>
      </div>
      )}

      {/* New Project Modal */}
      {canWrite && isNewProjectModalOpen && (
        <div {...overlay1DialogProps} className="fixed inset-0 z-[300] flex items-center justify-center p-4 bg-[var(--surface)]/60 backdrop-blur-md">
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            className="w-full max-w-xl bg-[var(--ink)] border border-[var(--line)] rounded-xl shadow-2xl overflow-hidden"
          >
            <div className="p-4 md:p-8 border-b border-[var(--line)] flex items-center justify-between">
              <div>
                <h2 id={overlay1TitleId} className="text-xl font-black text-[var(--text)] uppercase italic font-display">{words('projectsView.initializeProject')}</h2>
                <p className="text-[var(--muted)] text-xs font-medium uppercase tracking-wider mt-1">{words('projectsView.deployingNewObjectiveIntoLedger')}</p>
              </div>
              <button
                aria-label={words('projectsView.closeNewProjectDialog')}
                onClick={closeNewProjectModal}
                className="p-2 text-[var(--muted)] hover:text-[var(--text)] transition-colors"
              >
                <Plus aria-hidden="true" size={24} className="rotate-45" />
              </button>
            </div>

            <div className="p-4 md:p-8 space-y-6">
              <div className="space-y-2">
                <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-[0.3em] px-1" label={words('projectsView.projectTemplateOptional')}>
                  <select
                    value={selectedTemplateId}
                    onChange={(e) => handleApplyTemplate(e.target.value)}
                    className="input-field w-full p-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-sm font-bold text-[var(--text)] focus:outline-none focus:border-[var(--focus)] transition-all"
                  >
                    <option value="">{words('projectsView.blankProjectNoTemplate')}</option>
                    {projectTemplates.map(tpl => (
                      <option key={tpl.id} value={tpl.id}>
                        {words('projectsView.tasks', { name: tpl.name, count: tpl.tasks.length, amount: formatCurrency(tpl.budgetCents, projectCurrency) })}
                      </option>
                    ))}
                  </select>
                </Labelled>
              </div>

              <div className="space-y-2">
                <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-[0.3em] px-1" label={words('projectsView.protocolName')}>
                  <input
                    type="text"
                    dir="auto"
                    value={newProject.name}
                    onChange={(e) => setNewProject({ ...newProject, name: e.target.value })}
                    placeholder={words('projectsView.eGProjectOverlord')}
                    className="input-field w-full p-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-sm font-bold focus:outline-none focus:border-[var(--focus)] transition-all"
                  />
                </Labelled>
              </div>

              <div className="space-y-4">
                <div id={`${formId}-new-type`} className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest px-1">{words('projectsView.projectType')}</div>
                <div role="group" aria-labelledby={`${formId}-new-type`} className="grid grid-cols-2 gap-3">
                  {[
                    { id: 'general', label: words('projectsView.general'), icon: FolderKanban },
                    { id: 'book', label: words('projectsView.publication'), icon: BookOpen },
                    { id: 'event', label: words('projectsView.event'), icon: Calendar },
                    { id: 'campaign', label: words('projectsView.campaign'), icon: Target }
                  ].map((type) => (
                    <button
                      key={type.id}
                      aria-pressed={newProject.type === type.id}
                      onClick={() => setNewProject({ ...newProject, type: type.id as unknown as "book" | "event" | "campaign" | "general" | undefined })}
                      className={cn(
                        "option-state min-h-11 flex items-center gap-3 p-4 rounded-xl border transition-all text-left",
                        newProject.type === type.id
                          ? "bg-[var(--brass)] border-[var(--brass)] text-[var(--on-brass)] shadow-lg"
                          : "bg-[var(--surface)] border-[var(--line)] text-[var(--text)] hover:border-[var(--brass)]/50"
                      )}
                    >
                      <type.icon size={18} />
                      <span className="text-sm font-bold">{type.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <Labelled labelClassName="text-xs font-black text-[var(--muted)] uppercase tracking-[0.3em] px-1" label={words('projectsView.strategicDescription')}>
                  <textarea
                    dir="auto"
                    value={newProject.description || ''}
                    onChange={(e) => setNewProject({ ...newProject, description: e.target.value })}
                    placeholder={words('projectsView.intelligenceBriefingProjectGoals')}
                    className="input-field w-full p-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-sm font-medium focus:outline-none focus:border-[var(--focus)] transition-all h-24"
                  />
                </Labelled>
              </div>
            </div>

            <div className="p-4 md:p-8 bg-[var(--ink)]/30 border-t border-[var(--line)] flex items-center justify-end gap-4">
              <button
                onClick={closeNewProjectModal}
                className="px-6 py-3 text-xs font-medium uppercase tracking-wider text-[var(--muted)] hover:text-[var(--text)] transition-colors"
              >
                {words('projectsView.cancel')}
              </button>
              <AsyncButton
                onClick={handleAddProject}
                disabled={!newProject.name}
                loadingText={words('projectsView.processing')}
                className="px-8 py-3 bg-[var(--brass)] text-[var(--on-brass)] rounded-xl text-xs font-medium uppercase tracking-wider hover:bg-[var(--brass-hover)]/90 transition-all shadow-xl disabled:opacity-50"
              >
                {words('projectsView.initializeProtocol')}
              </AsyncButton>
            </div>
          </motion.div>
        </div>
      )}

      {/* Edit Project Modal */}
      {canWrite && editingProject && (
        <div {...overlay2DialogProps} className="fixed inset-0 z-[300] flex items-center justify-center p-4 bg-[var(--surface)]/60 backdrop-blur-md">
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 20 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            className="w-full max-w-xl bg-[var(--ink)] border border-[var(--line)] rounded-xl shadow-2xl overflow-hidden"
          >
            <div className="p-4 md:p-8 border-b border-[var(--line)] flex items-center justify-between">
              <div>
                <h2 id={overlay2TitleId} className="text-xl font-black text-[var(--text)] uppercase italic font-display">{words('projectsView.configureProject')}</h2>
                <p className="text-[var(--muted)] text-xs font-medium uppercase tracking-wider mt-1">{words('projectsView.ruleSettingsProjectMatrix', { id: editingProject.id.slice(0, 8) })}</p>
              </div>
              <button
                aria-label={words('projectsView.closeProjectConfigurationDialog')}
                onClick={closeEditProjectModal}
                className="p-2 text-[var(--muted)] hover:text-[var(--text)] transition-colors"
              >
                <Plus aria-hidden="true" size={24} className="rotate-45" />
              </button>
            </div>

            <div className="p-4 md:p-8 space-y-6">
              <div className="space-y-2">
                <Labelled labelClassName="text-xs font-bold text-[var(--muted)] uppercase tracking-widest px-1" label={words('projectsView.protocolName')}>
                  <input
                    type="text"
                    dir="auto"
                    value={editingProject.name}
                    onChange={(e) => setEditingProject({ ...editingProject, name: e.target.value })}
                    className="input-field w-full p-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-sm font-bold focus:outline-none focus:border-[var(--focus)] transition-all"
                  />
                </Labelled>
              </div>

              <div className="space-y-4">
                <div id={`${formId}-status`} className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest px-1">{words('projectsView.status')}</div>
                <div role="group" aria-labelledby={`${formId}-status`} className="grid grid-cols-3 gap-3">
                  {[
                    { id: 'active', label: words('projectsView.active'), color: 'ledger-success' },
                    { id: 'completed', label: words('projectsView.done'), color: 'ledger-accent' },
                    { id: 'archived', label: words('projectPipeline.archived'), color: 'ledger-muted' }
                  ].map((status) => (
                    <button
                      key={status.id}
                      aria-pressed={editingProject.status === status.id}
                      onClick={() => setEditingProject({ ...editingProject, status: status.id as unknown as "completed" | "archived" | "active" })}
                      className="option-state p-3 rounded-lg border border-[var(--line)] bg-[var(--surface)] text-xs font-medium uppercase tracking-wider text-[var(--muted)] hover:border-[var(--brass-line)] hover:text-[var(--text)]"
                    >
                      {status.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-4">
                <div id={`${formId}-edit-type`} className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest px-1">{words('projectsView.projectType')}</div>
                <div role="group" aria-labelledby={`${formId}-edit-type`} className="grid grid-cols-2 gap-3">
                    {[
                      { id: 'general', label: words('projectsView.general'), icon: FolderKanban },
                      { id: 'book', label: words('projectsView.publication'), icon: BookOpen },
                      { id: 'event', label: words('projectsView.event'), icon: Calendar },
                      { id: 'campaign', label: words('projectsView.campaign'), icon: Target }
                    ].map((type) => (
                      <button
                        key={type.id}
                        aria-pressed={editingProject.type === type.id}
                        onClick={() => setEditingProject({ ...editingProject, type: type.id as unknown as "book" | "event" | "campaign" | "general" })}
                        className={cn(
                          "option-state min-h-11 flex items-center gap-3 p-4 rounded-xl border transition-all text-left",
                          editingProject.type === type.id
                            ? "bg-[var(--brass)] border-[var(--brass)] text-[var(--on-brass)] shadow-lg"
                            : "bg-[var(--surface)] border-[var(--line)] text-[var(--text)] hover:border-[var(--brass)]/50"
                        )}
                      >
                        <type.icon size={18} />
                        <span className="text-sm font-bold">{type.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-6">
                <div className="space-y-2">
                  <label htmlFor={`${formId}-budget`} className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest px-1">{words('projectsView.budgetAllocation')}</label>
                  <div className="relative">
                    <DollarSign aria-hidden="true" size={14} className="absolute left-4 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
                    <input
                      id={`${formId}-budget`}
                      type="number"
                      value={minorToMajor(editingProject.budgetCents, projectCurrency)}
                      onChange={(e) => setEditingProject({ ...editingProject, budgetCents: parseAmountToCents(e.target.value, { currency: projectCurrency }) })}
                      className="input-field w-full pl-10 pr-4 py-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-sm font-bold focus:outline-none focus:border-[var(--focus)] transition-all"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <Labelled labelClassName="text-xs font-bold text-[var(--muted)] uppercase tracking-widest px-1" label={words('projectsView.strategicDescription')}>
                  <textarea
                    dir="auto"
                    value={editingProject.description || ''}
                    onChange={(e) => setEditingProject({ ...editingProject, description: e.target.value })}
                    className="input-field w-full p-4 bg-[var(--surface)] border border-[var(--line)] rounded-xl text-sm font-medium focus:outline-none focus:border-[var(--focus)] transition-all h-24"
                  />
                </Labelled>
              </div>
            </div>

            <div className="p-4 md:p-8 bg-[var(--ink)]/30 border-t border-[var(--line)] flex items-center justify-end gap-4">
              <button
                onClick={closeEditProjectModal}
                className="px-6 py-3 text-xs font-medium uppercase tracking-wider text-[var(--muted)] hover:text-[var(--text)] transition-colors"
              >
                {words('projectsView.cancel')}
              </button>
              <AsyncButton
                onClick={handleUpdateProject}
                disabled={!editingProject.name}
                loadingText={words('projectsView.committing')}
                className="px-8 py-3 btn-tonal rounded-xl text-xs font-medium uppercase tracking-wider transition-all shadow-xl disabled:opacity-50"
              >
                {words('projectsView.saveModifications')}
              </AsyncButton>
            </div>
          </motion.div>
        </div>
      )}
    </div>
  );
}
