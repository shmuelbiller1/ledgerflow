import { AnalyticalMetrics } from "../types";
import { insightWords } from '../locales/areas/insight-words';

export interface StrategicFlag {
  id: string;
  type: 'critical' | 'warning' | 'positive' | 'info';
  title: string;
  directive: string;
  logic: string;
}

export interface PlaybookStep {
  id: string;
  title: string;
  description: string;
  status: 'pending' | 'completed' | 'blocked';
  priority: 'low' | 'medium' | 'high';
}

export interface ActionPlan {
  id: string;
  title: string;
  objective: string;
  icon: string;
  steps: PlaybookStep[];
  isTriggered: boolean;
}

export type FiscalPlaybook = ActionPlan;

/**
 * Deterministic Strategic Expert System
 * Replaces generative AI advice with hard financial logic.
 * Implements Layer 6: Decision & Optimization.
 */
export class StrategicExpertSystem {
  /**
   * Analyzes telemetry and returns high-fidelity deterministic directives.
   */
  static analyze(metrics: AnalyticalMetrics, mode: string): StrategicFlag[] {
    const flags: StrategicFlag[] = [];
    const kpis = metrics.kpis;
    const trends = metrics.trends;

    // 1. LIQUIDITY & RUNWAY (The most critical vectors)
    if (kpis.runwayMonths < 3 && kpis.expenses > 0) {
      flags.push({
        id: 'liq_critical',
        type: 'critical',
        title: insightWords.t('strategicExpertSystem.criticalLiquidityAlert'),
        directive: insightWords.t('strategicExpertSystem.freezeAllNonEssentialOpex'),
        logic: 'Runway < 90 days. Burn rate exceeds sustainable capital buffer.'
      });
    } else if (kpis.runwayMonths < 6) {
      flags.push({
        id: 'liq_warning',
        type: 'warning',
        title: insightWords.t('strategicExpertSystem.liquidityThresholdWarning'),
        directive: insightWords.t('strategicExpertSystem.optimizeCashConversionCycleReview'),
        logic: 'Runway < 180 days. Defensive posture recommended.'
      });
    }

    // 2. PROFITABILITY & GROWTH VECTORS
    const ebitdaMargin = kpis.revenue > 0 ? (metrics.kpis.netCash / kpis.revenue) : 0;
    
    if (ebitdaMargin < 0 && mode === 'stability') {
      flags.push({
        id: 'negative_ebitda',
        type: 'warning',
        title: insightWords.t('strategicExpertSystem.negativeOperatingMargin'),
        directive: insightWords.t('strategicExpertSystem.auditUnitEconomicsDirectCost'),
        logic: 'Expenses > Revenue in Stability mode. Structural burn detected.'
      });
    }

    if (trends.revenue > 20 && trends.burnRate > 30) {
      flags.push({
        id: 'hyper_growth_burn',
        type: 'warning',
        title: insightWords.t('strategicExpertSystem.inefficientScalingDetected'),
        directive: insightWords.t('strategicExpertSystem.operatingLeverageNegativeBurnOutpacing'),
        logic: 'Burn trend (30%+) > Revenue trend (20%). Inefficient capital deployment.'
      });
    }

    // 3. STABILITY & PREDICTABILITY
    const avgStability = metrics.periodicity.reduce((sum: number, p) => sum + p.confidence, 0) / (metrics.periodicity.length || 1);
    if (avgStability < 0.4 && metrics.timeSeries.length > 20) {
      flags.push({
        id: 'low_periodicity',
        type: 'info',
        title: insightWords.t('strategicExpertSystem.highTransactionVariance'),
        directive: insightWords.t('strategicExpertSystem.implementFixedBillingCyclesUnpredictability'),
        logic: 'Statistical confidence < 40%. High variance in cash outflow signals.'
      });
    }

    // 3b. TOPOLOGICAL INTEGRITY (Flow Entropy)
    // We assume metrics might eventually include raw links, but for now we look at graph centrality variance
    const flowDisorder = metrics.graphCentrality.length > 2 
      ? metrics.graphCentrality.reduce((varSum: number, node, _, arr) => varSum + Math.pow(node.score - (1/arr.length), 2), 0)
      : 0;
    
    if (flowDisorder > 0.15) {
      flags.push({
        id: 'flow_imbalance',
        type: 'warning',
        title: insightWords.t('strategicExpertSystem.accountFlowImbalance'),
        directive: insightWords.t('strategicExpertSystem.reviewCapitalAllocationStrategyResource'),
        logic: insightWords.t('strategicExpertSystem.flowVarianceExceedsSafetyThreshold')
      });
    }

    // 4. POSITIVE VECTORS
    if (kpis.netCash > 0 && trends.revenue > 10) {
      flags.push({
        id: 'positive_momentum',
        type: 'positive',
        title: insightWords.t('strategicExpertSystem.positiveFinancialOutlook'),
        directive: insightWords.t('strategicExpertSystem.maximizeRDAllocationSurplus'),
        logic: insightWords.t('strategicExpertSystem.positiveNetCash10Revenue')
      });
    }

    // Mode-specific overrides
    if (mode === 'exit') {
      flags.push({
        id: 'exit_directive',
        type: 'info',
        title: insightWords.t('strategicExpertSystem.exitStrategyPreparation'),
        directive: insightWords.t('strategicExpertSystem.focus12MonthEbitdaMultiples'),
        logic: insightWords.t('strategicExpertSystem.exitModeActive')
      });
    }

    // 5. CONCENTRATION RISK
    const topNode = metrics.graphCentrality[0];
    if (topNode && topNode.score > 0.4) {
      flags.push({
        id: 'graph_concentration',
        type: 'warning',
        title: insightWords.t('strategicExpertSystem.highAccountConcentration'),
        directive: insightWords.t('strategicExpertSystem.diversifyVendorDependencyRepresentsSystemic', { name: topNode.name }),
        logic: insightWords.t('strategicExpertSystem.flowScoreExceeds40Threshold', { score: (topNode.score * 100).toFixed(1) })
      });
    }

    return flags;
  }

  /**
   * Generates actionable multi-step plans based on situational context.
   */
  static getPlaybooks(metrics: AnalyticalMetrics): ActionPlan[] {
    const playbooks: ActionPlan[] = [];

    // Plan 1: Runway Extension (Triggered if < 6 months)
    if (metrics.kpis.runwayMonths < 6) {
      playbooks.push({
        id: 'runway_extension',
        title: insightWords.t('strategicExpertSystem.runwayExtensionPlan'),
        objective: 'Preserve liquidity and extend operational horizon to >9 months.',
        icon: 'ShieldCheck',
        isTriggered: true,
        steps: [
          { id: '1', title: insightWords.t('strategicExpertSystem.identifyDiscretionaryOutflow'), description: insightWords.t('strategicExpertSystem.auditAllNonEssentialVendor'), status: 'pending', priority: 'high' },
          { id: '2', title: insightWords.t('strategicExpertSystem.vendorRenegotiation'), description: insightWords.t('strategicExpertSystem.targetTop3VendorsPayment'), status: 'pending', priority: 'medium' },
          { id: '3', title: insightWords.t('strategicExpertSystem.inflowAcceleration'), description: insightWords.t('strategicExpertSystem.automateCollectionRemindersAllR'), status: 'pending', priority: 'high' }
        ]
      });
    }

    // Plan 2: Growth Efficiency (Triggered if Hyper-Growth mode)
    if (metrics.trends.revenue > 20 && metrics.kpis.revenue > metrics.kpis.expenses) {
      playbooks.push({
        id: 'growth_efficiency',
        title: insightWords.t('strategicExpertSystem.scalabilityAudit'),
        objective: insightWords.t('strategicExpertSystem.ensureOperationalInfrastructureScalesEfficiently'),
        icon: 'Zap',
        isTriggered: true,
        steps: [
          { id: '1', title: insightWords.t('strategicExpertSystem.cacAnalysis'), description: insightWords.t('strategicExpertSystem.verifyCustomerAcquisitionCostRemains'), status: 'pending', priority: 'high' },
          { id: '2', title: insightWords.t('strategicExpertSystem.automationOpportunities'), description: insightWords.t('strategicExpertSystem.identifyManualFinancialWorkflowsCan'), status: 'pending', priority: 'medium' }
        ]
      });
    }

    return playbooks;
  }
}
