import { RecordInlineField } from '../ui/RecordInlineField';
import { ProjectInlineDetails } from './ProjectInlineDetails';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { isPostable, lineAmount } from '../../lib/txFilters';
import { isProjectLine } from '../../lib/projectLines';
import React,
 { useState, useMemo } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Project } from '../../types';
import { cn, formatCurrency } from '../../lib/utils';
import { GripVertical, CheckCircle, Target, Users, PlayCircle, Clock, Archive } from 'lucide-react';
import { percentWidthStyle, percentOf } from '../../lib/percentBar';
import { projectsWords } from '../../locales/areas/projects';
import { useArea } from '../../locales/useArea';
import { useBookCurrency } from '../../hooks/useBookCurrency';
import { stateWord } from '../../lib/stateWord';

interface ProjectPipelineProps {
  projects: Project[];
  
  onUpdateProject: (id: string, updates: Partial<Project>) => Promise<void>;
}

type PipelineStage = 'planning' | 'in_progress' | 'review' | 'completed' | 'archived';

const STAGES: { id: PipelineStage; label: string; icon: React.ElementType; color: string; borderColor: string }[] = [
  { id: 'planning', get label() { return projectsWords.t('projectPipeline.planning'); }, icon: Target, color: 'bg-[var(--surface)] text-[var(--text)]', borderColor: 'border-[var(--line)]' },
  { id: 'in_progress', get label() { return projectsWords.t('projectPipeline.progress'); }, icon: PlayCircle, color: 'bg-[var(--brass-soft)] text-[var(--brass-text)]', borderColor: 'border-[var(--brass-line)]' },
  { id: 'review', get label() { return projectsWords.t('projectPipeline.review'); }, icon: Clock, color: 'bg-[var(--warn-soft)] text-[var(--warn)]', borderColor: 'border-[var(--warn-line)]' },
  { id: 'completed', get label() { return projectsWords.t('projectPipeline.completed'); }, icon: CheckCircle, color: 'bg-[var(--pos)]/10 text-[var(--pos)]', borderColor: 'border-[var(--pos)]/30' },
  { id: 'archived', get label() { return projectsWords.t('projectPipeline.archived'); }, icon: Archive, color: 'bg-stone-100 text-stone-700', borderColor: 'border-stone-200' }
];

export default function ProjectPipeline({ projects, onUpdateProject }: ProjectPipelineProps) {
  const words = useArea(projectsWords);
  const bookCurrency = useBookCurrency();
  const transactions = useLedgerStore(state => state.transactions || []);
  const homeCurrency = useAuthStore(state => state.getCurrentWorkspace()?.currency);
  const dimensionNodes = useLedgerStore(state => state.dimensionNodes);
  
  const [draggedProjectId, setDraggedProjectId] = useState<string | null>(null);
  const [dragOverStage, setDragOverStage] = useState<string | null>(null);

  const handleDragStart = (e: React.DragEvent, id: string) => {
    e.dataTransfer.setData('text/plain', id);
    setDraggedProjectId(id);
  };

  const handleDragOver = (e: React.DragEvent, stageId: string) => {
    e.preventDefault();
    setDragOverStage(stageId);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOverStage(null);
  };

  const handleDrop = async (e: React.DragEvent, stageId: string) => {
    e.preventDefault();
    const id = e.dataTransfer.getData('text');
    setDragOverStage(null);
    setDraggedProjectId(null);

    const proj = projects.find(p => p.id === id);
    if (!proj || proj.pipelineStage === stageId) return;

    let newStatus: Project['status'];
    if (stageId === 'completed') newStatus = 'completed';
    else if (stageId === 'archived') newStatus = 'archived';
    else newStatus = 'active';

    await onUpdateProject(proj.id, { pipelineStage: stageId as PipelineStage, status: newStatus });
  };

  const grouped = useMemo(() => {
    const map: Record<PipelineStage, Project[]> = {
      planning: [],
      in_progress: [],
      review: [],
      completed: [],
      archived: []
    };

    projects.forEach(p => {
      const stage = p.pipelineStage || (p.status === 'completed' ? 'completed' : p.status === 'archived' ? 'archived' : 'planning');
      if (map[stage]) map[stage].push(p);
      else map['planning'].push(p);
    });

    Object.keys(map).forEach(key => {
      map[key as PipelineStage].sort((a, b) => (b.budgetCents || 0) - (a.budgetCents || 0));
    });

    return map;
  }, [projects]);

  const projectStats = useMemo(() => {
    const stats: Record<string, { actualCents: number, budgetCents: number, incomeCents: number, expenseCents: number }> = {};
    
    projects.forEach(p => {
      const projectTransactions = (transactions || []).filter(t => isPostable(t) && t.lines?.some(l => isProjectLine(l, p, dimensionNodes || [])));
      let income = 0;
      let expense = 0;

      projectTransactions.forEach(t => {
        t.lines?.filter(l => isProjectLine(l, p, dimensionNodes || [])).forEach(l => {
          const accName = (l.accountName || '').toLowerCase();
          const amt = Math.abs(lineAmount(l, t, homeCurrency));
          if (accName.includes('income') || accName.includes('revenue')) {
            income += amt;
          } else if (accName.includes('expense') || accName.includes('cost')) {
            expense += amt;
          }
        });
      });
      
      stats[p.id] = {
        actualCents: income - expense,
        budgetCents: p.budgetCents,
        incomeCents: income,
        expenseCents: expense
      };
    });
    
    return stats;
  }, [projects, transactions, dimensionNodes, homeCurrency]);

  return (
    <div className="flex gap-4 overflow-x-auto min-h-[700px] pb-8 custom-scrollbar pt-6" role="region" aria-label={words('projectPipeline.projectPipelineStages')} tabIndex={0}>{/* NOSONAR: S6845 — tabIndex on scrollable region is the intentional axe scrollable-region-focusable pattern */}
      {STAGES.map((stage) => {
        const stageProjects = grouped[stage.id];
        const totalBudget = stageProjects.reduce((sum, p) => sum + (p.budgetCents || 0), 0);
        
        return (
          <div 
            key={stage.id} 
            className={cn(
              "flex-1 min-w-[340px] max-w-[380px] flex flex-col h-full rounded-xl border p-4 transition-all duration-300 relative",
              dragOverStage === stage.id ? "bg-[var(--surface)] border-[var(--brass-line)] ring-4 ring-[var(--focus)]" : "bg-[var(--ink)]/50 border-[var(--line)]/60"
            )}
            onDragOver={(e) => handleDragOver(e, stage.id)}
            onDragLeave={handleDragLeave}
            onDrop={(e) => handleDrop(e, stage.id)}
          >
            {/* Stage Header */}
            <div className="flex items-center justify-between mb-4 px-2">
              <div className="flex items-center gap-3">
                <div className={cn("w-10 h-10 rounded-xl flex items-center justify-center border shadow-xs transition-transform hover:scale-105", stage.color, stage.borderColor)}>
                  <stage.icon size={18} className="opacity-90" />
                </div>
                <div>
                  <h2 className="font-bold text-[var(--text)] tracking-tight">{stage.label}</h2>
                  <p className="text-xs font-medium uppercase tracking-wider text-[var(--muted)] mt-0.5">{words('projectPipeline.projects', { count: stageProjects.length })}</p>
                </div>
              </div>
            </div>

            <div className="px-2 mb-4 space-y-1">
              <div className="flex justify-between items-end">
                <span className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest">{words('projectPipeline.totalBudget')}</span>
                <span className="font-mono font-black text-[var(--text)] tracking-tighter tabular-nums">{formatCurrency(totalBudget, bookCurrency)}</span>
              </div>
            </div>

            {/* Cards Area */}
            <div className="flex-1 space-y-4 relative overflow-y-auto pr-2 custom-scrollbar pb-20">
              <AnimatePresence>
                {stageProjects.map((project) => {
                  const stats = projectStats[project.id];
                  const progress = stats.budgetCents > 0 ? percentOf(stats.expenseCents, stats.budgetCents) : 0;

                  return (
                  <motion.div
                    layout
                    layoutId={project.id}
                    key={project.id}
                    draggable
                    onDragStart={(e) => handleDragStart(e as unknown as React.DragEvent<HTMLDivElement>, project.id!)}
                    initial={{ opacity: 0, scale: 0.95 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.9 }}
                    className={cn(
                      "bg-[var(--surface)] border rounded-xl p-5 cursor-grab active:cursor-grabbing hover:shadow-xl transition-all group relative overflow-hidden",
                      draggedProjectId === project.id ? "opacity-50 border-[var(--line)] border-dashed" : "border-[var(--line)]/80 shadow-sm hover:border-[var(--line)]"
                    )}
                  >
                    <div className="flex items-start justify-between mb-4">
                      <div>
                        <p className="text-xs font-bold text-[var(--muted)] uppercase tracking-widest mb-1">{stateWord(project.type)}</p>
                        <h3 className="font-black text-[var(--text)] leading-tight"><RecordInlineField collection="projects" record={project} field="name" label={words('projectPipeline.name', { name: project.name })} /></h3>
                        <ProjectInlineDetails project={project} />
                      </div>
                      <GripVertical size={14} className="text-[var(--faint)] opacity-100 md:opacity-0 md:group-hover:opacity-100 transition-opacity" />
                    </div>

                    <div className="pt-4 border-t border-[var(--line)] space-y-3">
                      <div className="flex items-end justify-between">
                        <div className="space-y-1">
                          <p className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{words('projectPipeline.budget')}</p>
                          <p className="text-xs font-bold text-[var(--text)] font-mono tabular-nums">
                            {formatCurrency(stats.budgetCents, bookCurrency)}
                          </p>
                        </div>
                        <div className="text-right">
                           <p className="text-xs font-bold uppercase tracking-wider text-[var(--muted)]">{words('projectPipeline.spent')}</p>
                          <span className="text-xs font-black font-mono tracking-tighter text-[var(--muted)] tabular-nums">
                            {formatCurrency(stats.expenseCents, bookCurrency)}
                          </span>
                        </div>
                      </div>

                      {/* Progress representation */}
                      <div className="h-1 w-full bg-[var(--surface)] rounded-full overflow-hidden">
                        <div 
                          className={cn(
                            "h-full rounded-full transition-all",
                            progress > 100 ? "bg-[var(--neg)]" : progress > 75 ? "bg-[var(--warn)]" : "bg-[var(--pos)]"
                          )}
                          style={percentWidthStyle(progress)}
                        />
                      </div>
                      <div className="flex justify-between items-center text-xs font-medium uppercase tracking-wider text-[var(--muted)]">
                         <span>{words('projectPipeline.used', { progress: progress.toFixed(0) })}</span>
                         <div className="flex items-center gap-1"><Users size={10} /> {words('projectPipeline.mbrs', { count: (project.splitRules || []).length || 1 })}</div>
                      </div>
                    </div>
                  </motion.div>
                )})}
              </AnimatePresence>

              {/* Empty state for the column */}
              {stageProjects.length === 0 && (
                <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 flex flex-col items-center justify-center text-center opacity-40 w-full h-full pointer-events-none">
                   <div className="w-12 h-12 bg-[var(--surface)] rounded-xl border-2 border-[var(--line)] border-dashed flex items-center justify-center mb-3">
                     <stage.icon size={20} className="text-[var(--muted)]" />
                   </div>
                   <p className="text-xs font-medium uppercase tracking-wider text-[var(--muted)]">{words('projectPipeline.dropHere')}</p>
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
