import React, { useState, useMemo, useId } from 'react';
import { BrainCircuit, ShieldCheck, Cpu, ArrowRight } from 'lucide-react';
import { MatchingEngine } from '../../lib/MatchingEngine';
import { useLedgerStore } from '../../stores/useLedgerStore';
import { useAuthStore } from '../../stores/useAuthStore';
import { LoadedEntriesOnlyNote } from './LoadedEntriesOnlyNote';
import { matchLayerText } from './matchLayerText';
import { useDialog } from '../../hooks/useDialog';
import { commonWords } from '../../locales/areas/common';
import { useArea } from '../../locales/useArea';
import { fillNodes } from '../../locales/fillNodes';

interface CategoryWhyPopoverProps {
  description: string;
  accountName?: string;
  className?: string;
}

export default function CategoryWhyPopover({ description, accountName, className = '' }: CategoryWhyPopoverProps) {
  const t = useArea(commonWords);
  const [isOpen, setIsOpen] = useState(false);
  const panelId = `${useId()}-why-panel`;
  const { dialogProps, titleId } = useDialog(() => setIsOpen(false), isOpen);

  const autoRules = useLedgerStore(s => s.autoRules);
  const analyticalPatternCache = useLedgerStore(s => s.analyticalPatternCache);
  const matchingThreshold = useLedgerStore(s => s.matchingThreshold);
  const transactions = useLedgerStore(s => s.transactions);
  const accounts = useLedgerStore(s => s.accounts);
  const dimensionNodes = useLedgerStore(s => s.dimensionNodes);
  const user = useAuthStore(s => s.user);
  useAuthStore(s => s.getCurrentWorkspace());

  const engine = useMemo(() => {
    return new MatchingEngine(
      autoRules || [],
      analyticalPatternCache || {},
      user?.uid,
      matchingThreshold || 0.8,
      transactions || [],
      dimensionNodes,
      accounts || []
    );
  }, [autoRules, analyticalPatternCache, user?.uid, matchingThreshold, transactions, dimensionNodes, accounts]);

  const debugInfo = useMemo(() => {
    if (!description) return null;
    return engine.debugResolveCategory(description);
  }, [engine, description]);

  if (!debugInfo) return null;

  const isManual = !debugInfo.accountName || debugInfo.accountName === 'Manual Review' || debugInfo.layer.includes('Manual') || debugInfo.layer.includes('Empty');
  const rawConf = debugInfo.confidence;

  let bandLabel = t('categoryWhyPopover.noEvidence');
  let badgeClasses = 'bg-[var(--surface)] text-[var(--faint)] border-[var(--line)]';

  if (!isManual && rawConf !== undefined && rawConf !== null && rawConf > 0) {
    const pct = Math.round(rawConf * 100);
    if (rawConf >= 0.75) {
      bandLabel = t('categoryWhyPopover.confident', { pct });
      badgeClasses = 'bg-[var(--pos)] text-[var(--on-pos)] border-[var(--pos)]/30';
    } else if (rawConf >= 0.40) {
      bandLabel = t('categoryWhyPopover.weakEvidence', { pct });
      badgeClasses = 'bg-[var(--warn)] text-[var(--on-warn)] border-[var(--warn-line)]';
    } else {
      bandLabel = t('categoryWhyPopover.noEvidence2', { pct });
      badgeClasses = 'bg-[var(--surface)] text-[var(--faint)] border-[var(--line)]';
    }
  }

  return (
    <div className={`relative inline-block ${className}`} role="presentation">
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        aria-controls={panelId}
        onClick={(e) => { e.stopPropagation(); setIsOpen(!isOpen); }}
        title={t('categoryWhyPopover.categoryResolutionAuditTrailWhy')}
        className="btn-quiet min-h-11 rounded-lg px-1.5 py-0.5 text-xs font-bold tracking-wider text-[var(--brass-text)] dark:text-[var(--brass-text)] bg-[var(--brass-soft)] hover:bg-[var(--brass-soft)] dark:hover:bg-[var(--brass)]/60 border border-[var(--brass-line)] cursor-pointer group"
      >
        <BrainCircuit size={10} className="text-[var(--brass-text)] group-hover:scale-110 transition-transform" />
        <span>{t('categoryWhyPopover.why')}</span>
      </button>

      {isOpen && (
        <>
          <button
            type="button"
            className="fixed inset-0 z-[100] border-0 bg-transparent p-0"
            aria-label={t('categoryWhyPopover.categoryResolutionAuditTrailWhy')}
            aria-hidden="true"
            tabIndex={-1}
            onClick={(e) => { e.stopPropagation(); setIsOpen(false); }}
          />
          <div {...dialogProps} id={panelId} onClickCapture={(e) => e.stopPropagation()} className="absolute top-full start-0 mt-1 z-[110] w-72 p-3 bg-[var(--surface)] text-[var(--faint)] rounded-xl shadow-2xl border border-[var(--brass)]/30 text-xs font-sans space-y-2 animate-in fade-in zoom-in-95 duration-100">
            <div className="flex items-center justify-between border-b border-[var(--line)] pb-1.5">
              <span id={titleId} className="font-bold text-xs uppercase tracking-wider text-[var(--brass-text)] flex items-center gap-1">
                <Cpu size={12} /> {t('categoryWhyPopover.resolutionAuditTrail')}
              </span>
              <span className={`text-xs font-mono px-1.5 py-0.5 rounded border font-bold ${badgeClasses}`}>
                {bandLabel}
              </span>
            </div>

            <div className="space-y-1">
              <div className="text-xs text-[var(--muted)]">
                {fillNodes(t('categoryWhyPopover.description'), { part: <span className="text-[var(--faint)] font-mono italic">"{description}"</span> })}
              </div>
              <div className="text-xs text-[var(--muted)] flex items-center gap-1">
                {fillNodes(t('categoryWhyPopover.resolvedAccount'), { accountName: <span className="font-bold text-[var(--text)]">{debugInfo.accountName || accountName || t('categoryWhyPopover.manualReview')}</span> })}
              </div>
            </div>

            <LoadedEntriesOnlyNote testId="category-why-loaded-only" what={t('categoryWhyPopover.pastEntriesExplanationLearnsFrom')} className="text-xs text-[var(--warn)]" />

            <div className="p-2 rounded bg-[var(--surface)]/80 border border-[var(--line)] text-xs space-y-1">
              <div className="text-xs uppercase tracking-wider text-[var(--brass-text)] font-bold">
                {t('categoryWhyPopover.matchingLayer')}
              </div>
              <div className="font-medium text-[var(--faint)] flex items-center gap-1">
                <ShieldCheck size={12} className="text-[var(--brass-text)] shrink-0" />
                <span>{matchLayerText(debugInfo.layer, t)}</span>
              </div>
            </div>

            {debugInfo.dimensions && Object.keys(debugInfo.dimensions).length > 0 && (
              <div className="space-y-1">
                <div className="text-xs uppercase tracking-wider text-[var(--muted)] font-bold">
                  {t('categoryWhyPopover.extractedLabels')}
                </div>
                <div className="flex flex-wrap gap-1">
                  {Object.entries(debugInfo.dimensions).map(([k, v]) => (
                    <span key={k} className="text-xs font-mono px-1.5 py-0.5 bg-[var(--brass)]/50 text-[var(--brass-text)] rounded border border-[var(--brass-line)]/50">
                      {k}: {v}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="text-xs text-[var(--muted)] italic pt-1 border-t border-[var(--line)] flex items-center gap-1">
              <ArrowRight size={9} className="text-[var(--brass-text)]" />
              {t('categoryWhyPopover.100DeterministicMatchingPipelineCost')}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
