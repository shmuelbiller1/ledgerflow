/**
 * FLO-Q Phase 5: the numbers behind Admin → Flo Intelligence.
 *
 * Every rate names its numerator and denominator. Verification is reported per check, and the
 * accounting-quality block keeps a wrong figure visible even when most answers are fine. All input is
 * `FloExecutionRecord` — metadata only — plus feedback ratings, so these functions are pure and testable.
 */
import type { FloExecutionRecord } from './types';
import { verificationReport, type VerificationReport } from './signals';

export interface Rate {
  numerator: number;
  denominator: number;
  /** 0–100 with two decimals; null when the denominator is zero (not "100%"). */
  percent: number | null;
}

export function rate(numerator: number, denominator: number): Rate {
  const safe = Math.max(0, denominator);
  return {
    numerator: Math.max(0, numerator),
    denominator: safe,
    percent: safe ? Number(((Math.max(0, numerator) / safe) * 100).toFixed(2)) : null,
  };
}

export interface RoutingShare {
  code: Rate;
  luna: Rate;
  terra: Rate;
  other: Rate;
  /** The denominator for every share: all executions in the window. */
  total: number;
}

export interface FloOverview {
  window: { from: string; to: string; days: number };
  questions: number;
  completion: Rate;
  latencyMs: { average: number; p95: number };
  cost: { providerCents: number; pricedCalls: number; unpricedExecutions: number; averageCents: number | null };
  positiveFeedback: Rate;
  negativeFeedback: Rate;
  fallback: Rate;
  warnings: { total: number; high: number; executions: number };
  reports: number;
  routing: RoutingShare;
  verification: VerificationReport;
}

function modelFamily(model: string | null | undefined): 'luna' | 'terra' | 'other' {
  const name = (model || '').toLowerCase();
  if (!name) return 'other';
  if (name.includes('luna')) return 'luna';
  if (name.includes('terra')) return 'terra';
  return 'other';
}

function routeBucket(record: FloExecutionRecord): 'code' | 'luna' | 'terra' | 'other' {
  if (record.route.path === 'code' || record.route.path === 'cache' || record.route.path === 'memory') return 'code';
  return modelFamily(record.models.resolved);
}

export interface FeedbackRatingRow {
  rating: 'up' | 'down';
  executionId: string;
  createdAt: string;
}

export function floOverview(
  records: readonly FloExecutionRecord[],
  feedback: readonly FeedbackRatingRow[],
  window: { from: string; to: string; days: number },
): FloOverview {
  const total = records.length;
  const completed = records.filter(record => record.outcome.completed).length;
  const latencies = records.map(record => record.latency.totalMs).sort((a, b) => a - b);
  const p95 = latencies.length ? latencies[Math.min(latencies.length - 1, Math.ceil(latencies.length * 0.95) - 1)] : 0;
  const providerCents = records.reduce((sum, record) => sum + (record.cost.providerCents ?? 0), 0);
  const pricedCalls = records.reduce((sum, record) => sum + (record.cost.providerCents === undefined ? 0 : 1), 0);
  const up = feedback.filter(row => row.rating === 'up').length;
  const down = feedback.filter(row => row.rating === 'down').length;
  const signals = records.flatMap(record => record.signals);
  const routingCounts = { code: 0, luna: 0, terra: 0, other: 0 };
  for (const record of records) routingCounts[routeBucket(record)] += 1;
  return {
    window,
    questions: total,
    completion: rate(completed, total),
    latencyMs: {
      average: latencies.length ? Math.round(latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length) : 0,
      p95,
    },
    cost: {
      providerCents,
      pricedCalls,
      unpricedExecutions: records.filter(record => record.cost.cents === null && record.route.path === 'model').length,
      averageCents: pricedCalls ? Number((providerCents / pricedCalls).toFixed(4)) : null,
    },
    positiveFeedback: rate(up, up + down),
    negativeFeedback: rate(down, up + down),
    fallback: rate(records.filter(record => record.fallbacks.count > 0).length, total),
    warnings: {
      total: signals.length,
      high: signals.filter(signal => signal.severity === 'high').length,
      executions: records.filter(record => record.signals.length > 0).length,
    },
    reports: feedback.filter(row => row.rating === 'down').length,
    routing: {
      code: rate(routingCounts.code, total),
      luna: rate(routingCounts.luna, total),
      terra: rate(routingCounts.terra, total),
      other: rate(routingCounts.other, total),
      total,
    },
    verification: verificationReport(records),
  };
}

export interface AccountingQuality {
  amountVerificationFailure: Rate;
  periodMatch: Rate;
  basisMatch: Rate;
  currencyMismatch: Rate;
  entityCorrection: Rate;
  /** Drafts accepted unchanged / decided drafts (accepted unchanged + edited + rejected). */
  draftAcceptance: Rate;
  draftCorrection: Rate;
  paidDocumentAttempts: number;
  lockedPeriodAttempts: number;
  duplicateProposalPrevention: Rate;
  unnecessaryClarification: Rate;
  receiptFieldCorrections: Rate;
  /** Answers handled by deterministic code without a model call. */
  codeWithoutAi: Rate;
}

/**
 * The rate over the checks that actually ran. `pick` returns both sides, so each caller states which one
 * is its numerator: a *match* rate counts PASS, a *failure* or *mismatch* rate counts FAIL over the same
 * denominator (PASS + FAIL, never the `unknown` checks, and never "all executions").
 */
function decided(
  records: readonly FloExecutionRecord[],
  pick: (record: FloExecutionRecord) => { pass: number; fail: number },
  side: 'pass' | 'fail' = 'pass',
): Rate {
  let numerator = 0;
  let denominator = 0;
  for (const record of records) {
    const value = pick(record);
    numerator += value[side];
    denominator += value.pass + value.fail;
  }
  return rate(numerator, denominator);
}

export function accountingQuality(records: readonly FloExecutionRecord[]): AccountingQuality {
  const withProposal = records.filter(record => record.proposal.drafted > 0);
  const acceptedUnchanged = withProposal.reduce((sum, r) => sum + r.proposal.acceptedUnchanged, 0);
  const edited = withProposal.reduce((sum, r) => sum + r.proposal.edited, 0);
  const rejected = withProposal.reduce((sum, r) => sum + r.proposal.rejected, 0);
  const codes = records.flatMap(record => [
    ...(record.refusals ?? []),
    ...record.tools.filter(tool => tool.status === 'refused' || tool.status === 'error').map(tool => tool.code || ''),
  ]).map(code => code.toUpperCase()).filter(Boolean);
  const clarifications = records.filter(record => record.clarification.asked);
  const unnecessary = clarifications.filter(record => record.clarification.toolsBeforeAsk === 0 &&
    record.proposal.drafted === 0 &&
    record.outcome.completed &&
    record.signals.some(signal => signal.code === 'MISSING_CAPABILITY' || signal.code === 'LATE_CLARIFICATION'));
  const ocrRecords = records.filter(record => record.ocrFieldsCorrected > 0 || record.signals.some(s => s.code === 'OCR_FIELD_CORRECTED'));
  const ocrCorrected = records.reduce((sum, record) => sum + record.ocrFieldsCorrected, 0);
  const duplicatesPrevented = records.reduce((sum, record) => sum + record.proposal.duplicatePrevented, 0);
  // Every draft that could have become a record: the ones the duplicate guard stopped, plus the ones it
  // let through. The prevention rate is the share of those that never became a draft.
  const seenDrafts = records.reduce((sum, record) => sum + record.proposal.drafted, 0);
  return {
    // Failure indicators count FAIL; the period/basis rates below count PASS (they are match rates).
    amountVerificationFailure: decided(records, record => ({
      pass: record.verification.amount === 'pass' ? 1 : 0,
      fail: record.verification.amount === 'fail' ? 1 : 0,
    }), 'fail'),
    periodMatch: decided(records, record => ({
      pass: record.verification.period === 'pass' ? 1 : 0,
      fail: record.verification.period === 'fail' ? 1 : 0,
    })),
    basisMatch: decided(records, record => ({
      pass: record.verification.basis === 'pass' ? 1 : 0,
      fail: record.verification.basis === 'fail' ? 1 : 0,
    })),
    currencyMismatch: decided(records, record => ({
      pass: record.verification.currency === 'pass' ? 1 : 0,
      fail: record.verification.currency === 'fail' ? 1 : 0,
    }), 'fail'),
    entityCorrection: decided(records, record => ({
      pass: record.verification.entity === 'pass' ? 1 : 0,
      fail: record.verification.entity === 'fail' ? 1 : 0,
    }), 'fail'),
    draftAcceptance: rate(acceptedUnchanged, acceptedUnchanged + edited + rejected),
    draftCorrection: rate(edited, acceptedUnchanged + edited + rejected),
    paidDocumentAttempts: codes.filter(code => /PAID|IMMUTABLE|RECONCILED/.test(code)).length,
    lockedPeriodAttempts: codes.filter(code => /LOCK|PERIOD/.test(code)).length,
    duplicateProposalPrevention: rate(duplicatesPrevented, duplicatesPrevented + seenDrafts),
    unnecessaryClarification: rate(unnecessary.length, records.length),
    receiptFieldCorrections: rate(ocrCorrected, ocrRecords.length),
    codeWithoutAi: rate(records.filter(record => record.route.path !== 'model').length, records.length),
  };
}

export interface PromptModelRow {
  promptVersion: string;
  model: string;
  tier: 'simple' | 'strong' | 'code';
  sampleSize: number;
  completion: Rate;
  amountFailure: Rate;
  negativeFeedback: number;
  averageLatencyMs: number;
  averageCostCents: number | null;
}

/** A comparison table across prompt and model versions, with its sample size stated per row. */
export function promptModelComparison(records: readonly FloExecutionRecord[], feedback: readonly FeedbackRatingRow[]): PromptModelRow[] {
  const downByExecution = new Set(feedback.filter(row => row.rating === 'down').map(row => row.executionId));
  const groups = new Map<string, FloExecutionRecord[]>();
  for (const record of records) {
    const tier = record.route.path !== 'model' ? 'code' : (record.route.modelTier || 'simple');
    const model = tier === 'code' ? 'deterministic code' : (record.models.resolved || 'unknown');
    const key = `${record.versions.promptVersion}|${model}|${tier}`;
    const rows = groups.get(key) ?? [];
    rows.push(record);
    groups.set(key, rows);
  }
  return [...groups.entries()].map(([key, rows]) => {
    const [promptVersion, model, tier] = key.split('|') as [string, string, PromptModelRow['tier']];
    const amount = decided(rows, record => ({
      pass: record.verification.amount === 'pass' ? 1 : 0,
      fail: record.verification.amount === 'fail' ? 1 : 0,
    }), 'fail');
    const costs = rows.map(record => record.cost.cents).filter((value): value is number => typeof value === 'number');
    return {
      promptVersion,
      model,
      tier,
      sampleSize: rows.length,
      completion: rate(rows.filter(record => record.outcome.completed).length, rows.length),
      amountFailure: amount,
      negativeFeedback: rows.filter(record => downByExecution.has(record.executionId)).length,
      averageLatencyMs: rows.length ? Math.round(rows.reduce((sum, record) => sum + record.latency.totalMs, 0) / rows.length) : 0,
      averageCostCents: costs.length ? Number((costs.reduce((sum, value) => sum + value, 0) / costs.length).toFixed(4)) : null,
    };
  }).sort((a, b) => b.sampleSize - a.sampleSize);
}

/** Funnel: which signal codes appear most, with their severity (the improvement queue's order). */
export function signalCounts(records: readonly FloExecutionRecord[]): Array<{ code: string; severity: string; count: number }> {
  const counts = new Map<string, { code: string; severity: string; count: number }>();
  for (const record of records) {
    for (const signal of record.signals) {
      const row = counts.get(signal.code) ?? { code: signal.code, severity: signal.severity, count: 0 };
      row.count += 1;
      const rank: Record<string, number> = { low: 1, medium: 2, high: 3 };
      if (rank[signal.severity] > rank[row.severity]) row.severity = signal.severity;
      counts.set(signal.code, row);
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count);
}
