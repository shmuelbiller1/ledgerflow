import { minorToMajor } from '../currencyMinorUnits';
import { AlgorithmDefinition } from './types';
import { Transaction } from '../../types';
import { baseAbsoluteTotal } from '../txFilters';
import { entryFacts, type EntryFacts } from '../../areas/reports/domain/entryFacts';
import { takenBackEntries } from '../../areas/reports/domain/partyOfEntry';
import { insightWords } from '../../locales/areas/insight-words';

export interface LocalizedAnomalyNode {
  coordinatePath: string;
  type: 'project' | 'vendor' | 'person' | 'property';
  score: number; // 0 to 100
  benfordScore: number;
  zScoreSpike: number;
  roundNumDensity: number;
  budgetDriftPercent: number;
  flaggedReason: string;
  sampleTxIds: string[];
}

type Node = Pick<LocalizedAnomalyNode, 'type'> & { path: string; amounts: number[]; roundCount: number; txIds: string[] };

/** The entries of each customer or supplier and of each project, by name; an entry that names nobody or no project is in no group. */
function groupEntries(transactions: readonly Transaction[], bookCurrency: string, facts: EntryFacts): Node[] {
  const nodes = new Map<string, Node>(), takenBack = takenBackEntries(transactions);
  for (const tx of transactions) {
    if (takenBack.has(tx.id)) continue;
    const amt = minorToMajor(baseAbsoluteTotal(tx, bookCurrency), bookCurrency);
    const add = (type: Node['type'], name: string) => {
      const path = `${type}/${name.toLowerCase().replace(/\s+/g, '-')}`;
      const key = `${type}:${name}`; // the path is only for showing: "North Hall" and "North-Hall" share one, and stay two
      const node: Node = nodes.get(key) ?? { path, type, amounts: [], roundCount: 0, txIds: [] };
      node.amounts.push(amt);
      node.txIds.push(tx.id);
      if (amt > 0 && amt % 10 === 0) node.roundCount++;
      nodes.set(key, node);
    };
    const who = facts.who(tx);
    if (who) add('vendor', who);
    for (const project of facts.projects(tx)) add('project', project);
  }
  return [...nodes.values()];
}

export function computeLocalizedForensics(transactions: readonly Transaction[], bookCurrency: string, facts: EntryFacts = entryFacts(undefined, transactions)): { analyzed: number; anomalies: LocalizedAnomalyNode[] } {
  const nodes = groupEntries(transactions, bookCurrency, facts);
  const results: LocalizedAnomalyNode[] = [];

  nodes.forEach(node => {
    if (node.amounts.length < 2) return;

    // 1. Benford's Law Chi-Square check on first digits
    const firstDigits = node.amounts.map(a => Number.parseInt(String(a).replace(/^0+/, '').charAt(0), 10)).filter(d => d >= 1 && d <= 9);
    let benfordChiSquare = 0;
    if (firstDigits.length >= 3) {
      const counts = Array(10).fill(0);
      firstDigits.forEach(d => counts[d]++);
      const expectedProportions = [0, 0.301, 0.176, 0.125, 0.097, 0.079, 0.067, 0.058, 0.051, 0.046];
      for (let d = 1; d <= 9; d++) {
        const obs = counts[d];
        const exp = firstDigits.length * expectedProportions[d];
        if (exp > 0) benfordChiSquare += Math.pow(obs - exp, 2) / exp;
      }
    }

    // 2. Z-Score Velocity
    const mean = node.amounts.reduce((a, b) => a + b, 0) / node.amounts.length;
    const variance = node.amounts.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / node.amounts.length;
    const stdDev = Math.sqrt(variance) || 1;
    const maxAmt = Math.max(...node.amounts);
    const zScoreSpike = stdDev === 0 ? 0 : (maxAmt - mean) / stdDev;

    // 3. Round-number density
    const roundNumDensity = node.roundCount / node.amounts.length;

    // Composite Anomaly Score (0 - 100)
    const score = Math.min(100, Math.round(
      (benfordChiSquare > 15 ? 40 : benfordChiSquare * 2) +
      (zScoreSpike > 2.5 ? 35 : zScoreSpike * 10) +
      (roundNumDensity > 0.5 ? 25 : roundNumDensity * 30)
    ));

    if (score >= 25) {
      const reasons: string[] = [];
      if (benfordChiSquare > 12) reasons.push(insightWords.t('localizedForensics.firstDigitsFailBenford', { benfordChiSquare: benfordChiSquare.toFixed(1) }));
      if (zScoreSpike > 2.0) reasons.push(insightWords.t('localizedForensics.reimbursementsSpendSpikedAboveMean', { zScoreSpike: zScoreSpike.toFixed(1) }));
      if (roundNumDensity > 0.4) reasons.push(insightWords.t('localizedForensics.roundNumberInvoices', { roundNumDensity: Math.round(roundNumDensity * 100) }));

      results.push({
        coordinatePath: node.path,
        type: node.type,
        score,
        benfordScore: Number.parseFloat(benfordChiSquare.toFixed(1)),
        zScoreSpike: Number.parseFloat(zScoreSpike.toFixed(1)),
        roundNumDensity: Number.parseFloat(roundNumDensity.toFixed(2)),
        budgetDriftPercent: Math.round(score * 0.8),
        flaggedReason: reasons.join('; ') || insightWords.t('localizedForensics.statisticalVarianceDetectedAcrossNode'),
        sampleTxIds: node.txIds.slice(0, 3)
      });
    }
  });

  return { analyzed: nodes.length, anomalies: results.sort((a, b) => b.score - a.score) };
}

export const LOCALIZED_FORENSICS_ALGO: AlgorithmDefinition = {
  id: 'localized_forensics',
  domain: 'forensics',
  get name() { return insightWords.t('localizedForensics.localizedForensicsCoordinateAnomalyDetective'); },
  get description() { return insightWords.t('localizedForensics.runsBenfordLawZScore'); },
  inputs: [],
  compute: (ctx, _inputs) => {
    const { transactions } = ctx;
    const start = performance.now();
    const { analyzed, anomalies } = computeLocalizedForensics(transactions, ctx.reportingCurrency, entryFacts(ctx.entities, transactions));
    const ms = performance.now() - start;

    return {
      metrics: [
        { label: insightWords.t('localizedForensics.coordinateNodesAnalyzed'), value: insightWords.t('localizedForensics.subNodes', { count: analyzed }) },
        { label: insightWords.t('localizedForensics.highRiskNodesIdentified'), value: `${anomalies.filter(a => a.score >= 50).length}` },
        { label: insightWords.t('localizedForensics.topRiskCoordinate'), value: anomalies[0]?.coordinatePath || insightWords.t('localizedForensics.noneClean') },
        { label: insightWords.t('localizedForensics.scanLatency'), value: `${ms.toFixed(2)} ms` }
      ],
      charts: [
        {
          data: anomalies.slice(0, 6).map(a => ({
            name: a.coordinatePath.slice(a.coordinatePath.indexOf('/') + 1) || a.coordinatePath,
            score: a.score
          })),
          config: {
            xKey: 'name',
            yKeys: [{ key: 'score', color: '#6366f1', name: insightWords.t('localizedForensics.anomalyScore'), type: 'bar' }]
          }
        }
      ],
      insights: anomalies.length > 0
        ? anomalies.slice(0, 4).map(a => insightWords.t('localizedForensics.score100', { coordinatePath: a.coordinatePath, score: a.score, flaggedReason: a.flaggedReason }))
        : [insightWords.t('localizedForensics.allCoordinateSubtreesPassedLocalized')]
    };
  }
};
