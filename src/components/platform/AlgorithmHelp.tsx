import React from 'react';
import { algorithmPurpose } from '../../lib/algorithmPurpose';
import type { AlgorithmDefinition } from '../../lib/algorithms/types';
import ExpandableSection from '../ui/ExpandableSection';
import { toolsWords } from '../../locales/areas/tools';
import { useArea } from '../../locales/useArea';
const NOTES: Record<string, { method: string; example: string; limits: string }> = {
  planning_runway: { get method() { return toolsWords.t('algorithmHelp.reconstructsCashFromOpeningBalances'); }, get example() { return toolsWords.t('algorithmHelp.threeMonthWindowOneUnusually'); }, get limits() { return toolsWords.t('algorithmHelp.finiteRunwayAssumesMeasuredBurn'); } },
  planning_5: { get method() { return toolsWords.t('algorithmHelp.combinesCashReceivablesAfterSelected'); }, get example() { return toolsWords.t('algorithmHelp.30ReceivablesHaircutRetains70'); }, get limits() { return toolsWords.t('algorithmHelp.simplifiedScenarioInspiredBankingRatios'); } },
  'budget-vs-actual': { get method() { return toolsWords.t('algorithmHelp.selectsAccountLevelBudgetsWhose'); }, get example() { return toolsWords.t('algorithmHelp.select2026AnnualInspectAccount'); }, get limits() { return toolsWords.t('algorithmHelp.noMatchingAccountLevelBudgets'); } },
  ops_2: { get method() { return toolsWords.t('algorithmHelp.usesOpenInvoicesBillsRemaining'); }, get example() { return toolsWords.t('algorithmHelp.partiallyPaidInvoiceContributesOnly'); }, get limits() { return toolsWords.t('algorithmHelp.implementationAgesAgainstCurrentClock'); } },
  planning_4: { get method() { return toolsWords.t('algorithmHelp.groupsPostedCashAccountMovements'); }, get example() { return toolsWords.t('algorithmHelp.horizon90SimulationsX10050'); }, get limits() { return toolsWords.t('algorithmHelp.pastCashFlowVariationMay'); } },
  tax_set_aside: { get method() { return toolsWords.t('algorithmHelp.usesPostedIncomeExpenseActivity'); }, get example() { return toolsWords.t('algorithmHelp.choosingFlatTaxReserve20'); }, get limits() { return toolsWords.t('algorithmHelp.thesePresetsDoNotCover'); } },
  subset_sum_recon: { get method() { return toolsWords.t('algorithmHelp.looksCombinationsCandidateEntriesMatching'); }, get example() { return toolsWords.t('algorithmHelp.twoCandidatePaymentsMayAdd'); }, get limits() { return toolsWords.t('algorithmHelp.severalCombinationsCanShareSame'); } },
};
export function AlgorithmHelp({ algorithm, incomplete }: { algorithm: AlgorithmDefinition; incomplete: boolean }) {
  const t = useArea(toolsWords);
  const note = algorithm.help || NOTES[algorithm.id];
  return <ExpandableSection title={t('algorithmHelp.howToolWorks')} className="text-sm text-[var(--text)]">
    <div className="space-y-3">
      <p>{algorithmPurpose(algorithm)}</p>
      <p><strong>{t('algorithmHelp.dataScope')}</strong> {algorithm.help?.scope || t('algorithmHelp.currentlyLoadedWorkspaceLedgerAccount')}</p>
      {incomplete && algorithm.requires?.length !== 0 && <p role="status" className="text-[var(--warn)] dark:text-[var(--warn)]">{t('algorithmHelp.loadedDataIncompleteTreatThese')}</p>}
      <p><strong>{t('algorithmHelp.inputs')}</strong> {t('algorithmHelp.changeParametersExploreScenarioNumber')}</p>
      <ul className="list-disc pl-5">{algorithm.inputs.map(input => <li key={input.key}><strong>{input.label}:</strong> {input.kind === 'number' || !input.kind ? t('algorithmHelp.rangeStepDefault', { min: input.min, max: input.max, step: input.step ?? 1, defaultValue: String(input.defaultValue) }) : input.kind === 'select' ? t('algorithmHelp.chooseOne', { options: input.options.map(option => option.label).join('; ') }) : input.kind === 'dateRange' ? t('algorithmHelp.startEndDatesSuppliedReporting') : input.kind === 'account' ? t('algorithmHelp.selectLedgerAccountUseUnfiltered') : input.kind === 'text' ? t('algorithmHelp.pasteTextReads') : t('algorithmHelp.enableDisableAssumption')}</li>)}</ul>
      {note && <><p><strong>{t('algorithmHelp.method')}</strong> {note.method}</p><p><strong>{t('algorithmHelp.example')}</strong> {note.example}</p><p><strong>{t('algorithmHelp.limits')}</strong> {note.limits}</p></>}
      <p><strong>{t('algorithmHelp.readingResults')}</strong> {t('algorithmHelp.checkUnitEachMetricLabels')}</p>
      <p>{t('algorithmHelp.hebrewMixedEnglishHebrewLabels')}</p>
    </div>
  </ExpandableSection>;
}
