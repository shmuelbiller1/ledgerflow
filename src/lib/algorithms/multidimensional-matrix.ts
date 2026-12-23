import { AlgorithmDefinition } from './types';
import { storedLineDimension } from '../dimensionUtils';
import { lineAmount } from '../txFilters';
import { minorToMajor } from '../currencyMinorUnits';
import type { Transaction, TransactionLine } from '../../types';
import { insightWords } from '../../locales/areas/insight-words';

/** The label kinds a line carries itself or takes from its entry: whatever this business named them. */
function labelsOnLine(line: TransactionLine, tx: Transaction): string[] {
  const kinds = new Set([...Object.keys(line.dimensions || {}), ...Object.keys(tx.dimensions || {})]);
  for (const tag of [...(line.tags || []), ...(tx.tags || [])]) if (tag?.includes(':')) kinds.add(tag.split(':')[0]);
  for (const kind of ['project', 'location', 'class', 'department']) kinds.add(kind);
  const names = [...kinds].map(kind => kind.normalize('NFC').toLowerCase().trim());
  return [...new Set(names)].filter(kind => kind && kind !== 'category' && labelValue(line, tx, kind) !== null);
}

const labelValue = (line: TransactionLine, tx: Transaction, kind: string): string | null => {
  const value = storedLineDimension(line, tx, kind);
  return value && value !== 'Unassigned' ? value : null;
};

/** The label used on the most lines (the first by name when two are used equally), or null when no line has one. */
export function mostUsedLabel(transactions: readonly Transaction[]): string | null {
  const uses = new Map<string, number>();
  for (const tx of transactions) for (const line of tx.lines || []) for (const kind of labelsOnLine(line, tx)) uses.set(kind, (uses.get(kind) || 0) + 1);
  return [...uses].sort(([a, m], [b, n]) => n - m || a.localeCompare(b, 'en'))[0]?.[0] ?? null;
}

export const MULTIDIMENSIONAL_MATRIX: AlgorithmDefinition = {
  id: 'dimensional_ledger',
  domain: 'finance',
  get name() { return insightWords.t('multidimensionalMatrix.dimensionalLedgerOlapCubeEngine'); },
  get description() { return insightWords.t('multidimensionalMatrix.groupsDebitSideYourEntries'); },
  inputs: [
    { key: 'minVolume', get label() { return insightWords.t('multidimensionalMatrix.minimumVolumeShow'); }, min: 0, max: 10000, step: 100, defaultValue: 500 }
  ],
  compute: (ctx, inputs: { "minVolume": number; [key: string]: unknown }) => {
    const { transactions, reportingCurrency } = ctx;
    const start = performance.now();
    const label = mostUsedLabel(transactions);
    // Debits only: an entry labelled on both sides nets to zero, which would hide every value it touches.
    const byValue = new Map<string, number>();
    const accounts = new Set<string>();
    for (const tx of label ? transactions : []) for (const line of tx.lines || []) {
      const value = labelValue(line, tx, label!);
      const amount = lineAmount(line, tx, reportingCurrency);
      if (value === null || amount <= 0) continue;
      byValue.set(value, (byValue.get(value) || 0) + amount);
      accounts.add(line.accountId);
    }
    const ms = performance.now() - start;
    const chartData = [...byValue]
      .map(([name, minor]) => ({ name, volume: minorToMajor(minor, reportingCurrency) }))
      .filter(row => row.volume >= inputs.minVolume);

    return {
      metrics: [
        { label: insightWords.t('autoSetup.executionTime'), value: `${ms.toFixed(2)} ms` },
        { label: insightWords.t('multidimensionalMatrix.labelAnalysed'), value: label ?? 'None' },
        { label: insightWords.t('multidimensionalMatrix.valuesActivity'), value: byValue.size },
        { label: insightWords.t('multidimensionalMatrix.accountsInvolved'), value: accounts.size }
      ],
      charts: [
         {
             data: chartData,
             config: {
                 xKey: 'name',
                 yKeys: [
                     { key: 'volume', color: '#10b981', name: insightWords.t('multidimensionalMatrix.totalVolume', { reportingCurrency }), type: 'bar' }
                 ]
             }
         }
      ],
      insights: label
        ? [
            `Grouped ${transactions.length} transactions by '${label}', the label used on the most lines.`,
            'Any label works the same way: add one in Settings, put it on your lines, and it can be analysed here.'
          ]
        : ['No line carries a label yet. Add a label in Settings (a project, branch, vehicle or client job, for example) and put it on your lines.']
    };
  }
};
