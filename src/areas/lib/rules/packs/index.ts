/**
 * A-38 / PLAN §10: every tax table this lane owns, written as rule packs. One place lists them, one
 * function reads them all, and one check holds them to their promises: every rule has a source, a
 * status of 'calculation' (nothing here is reviewed or filing-ready), and no two rules of the same
 * pack overlap in time on the same facts with a different rate.
 *
 * The packs are content for `evaluateRules`; the engine (AI #1's lane) decides when to read them.
 */
import type { Rule } from '../rules';
import { lintRule } from '../lint';
import { usSalesTaxPack } from './usSalesTaxPack';
import { canadaVatPack } from './canadaVatPack';
import { euVatPack } from './euVatPack';
import { ukVatPack } from './ukVatPack';
import { ilVatPack } from './ilVatPack';
import { usNexusPack } from './usNexusPack';
import { productTaxabilityPack } from './productTaxabilityPack';
import { filingPack } from './filingPack';
import { registrationThresholdPack } from './registrationThresholdPack';
import { marketplaceChannelPack } from './marketplacePack';
import { ilWithholdingPack } from './ilWithholdingPack';
import { caFilingPack } from './caFilingPack';
import { euReverseChargePack } from './euReverseChargePack';
import { ukSchemesPack } from './ukSchemesPack';
import { usUseTaxPack } from '../../../areas/tax/domain/tax/usUseTax';
import { ilImportServicesPack } from '../../../areas/tax/domain/tax/ilImportServices';
import { ilForeignResidentServicesPack } from '../../../areas/tax/domain/tax/ilForeignResidentServices';
import { ilVatFrequencyPack } from '../../../areas/tax/domain/tax/ilVatFilingFrequency';
import { usSalesTaxHolidayPack } from './usSalesTaxHolidayPack';
import type { TaxEffect, TaxRulePack, UnmappedRow } from './shared';

export { usSalesTaxPack } from './usSalesTaxPack';
export { canadaVatPack } from './canadaVatPack';
export { euVatPack, categoriesInWords } from './euVatPack';
export { ukVatPack } from './ukVatPack';
export { ilVatPack } from './ilVatPack';
export { usNexusPack } from './usNexusPack';
export { productTaxabilityPack, stateSalesRuleIds } from './productTaxabilityPack';
export { registrationThresholdPack } from './registrationThresholdPack';
export { marketplaceChannelPack, marketplaceRuleId } from './marketplacePack';
export { ilWithholdingPack } from './ilWithholdingPack';
export { caFilingPack } from './caFilingPack';
export { euReverseChargePack, EU_MEMBER_STATES, EU_MEMBER_STATE_CODES } from './euReverseChargePack';
export { ukSchemesPack, ukStandardRuleIds } from './ukSchemesPack';
export { usUseTaxPack } from '../../../areas/tax/domain/tax/usUseTax';
export { ilImportServicesPack } from '../../../areas/tax/domain/tax/ilImportServices';
export { ilForeignResidentServicesPack } from '../../../areas/tax/domain/tax/ilForeignResidentServices';
export { ilVatFrequencyPack } from '../../../areas/tax/domain/tax/ilVatFilingFrequency';
export { usSalesTaxHolidayPack } from './usSalesTaxHolidayPack';
// the packs' own tooling (A-59, A-60): what the source pages answered, and what changed since a snapshot
export {
  ruleSourceIndex, checkRuleSources, sourceReportLines, sourceReportSummary, sourceReportMarkdown,
  type RuleSourceEntry, type SourceCheckResult, type SourceCheckStatus, type SourceReport, type CheckRuleSourcesOptions,
} from '../sourceCheck';
export {
  snapshotRule, diffRuleSnapshots, diffIsEmpty, packDiffMarkdown, RULE_DIFF_FIELDS,
  type RuleSnapshot, type RulePackDiff, type ChangedField,
} from '../packDiff';
export {
  usLocalRatePack, localRateKey,
  type LocalKeyAttribute, type LocalRateEffect, type LocalRateKeyResult,
} from './usLocalRatePack';
export { filingPack } from './filingPack';
export { rateRule, where, slug, type TaxEffect, type TaxRulePack, type RateEffect, type NexusEffect, type RegistrationThresholdEffect, type RegistrationThresholdWindow, type UnmappedRow, type FilingEffect, type MarketplaceEffect, type WithholdingDefaultEffect, type ReverseChargeEffect, type FlatRateSchemeEffect, type UseTaxEffect, type SchemeThresholdEffect, type ForeignResidentServicesEffect, type SalesTaxHolidayEffect } from './shared';

/** Every pack, in the order a screen should list them. */
export function taxRulePacks(): TaxRulePack[] {
  return [
    ilVatPack(), usSalesTaxPack(), usNexusPack(), productTaxabilityPack(), canadaVatPack(), ukVatPack(), euVatPack(),
    registrationThresholdPack(), filingPack(), marketplaceChannelPack(), ilWithholdingPack(),
    caFilingPack(), euReverseChargePack(), ukSchemesPack(), usUseTaxPack(), ilImportServicesPack(), ilForeignResidentServicesPack(), ilVatFrequencyPack(),
    usSalesTaxHolidayPack(),
  ];
}

/** Every rule in every pack. */
export function allTaxRules(): Array<Rule<TaxEffect>> {
  return taxRulePacks().flatMap(pack => pack.rules);
}

/** The rows no pack could turn into a rule, with the pack they came from. */
export function unmappedTaxRows(): Array<UnmappedRow & { pack: string }> {
  return taxRulePacks().flatMap(pack => pack.unmapped.map(u => ({ ...u, pack: pack.id })));
}

export interface PackProblem {
  pack: string;
  rule?: string;
  problem: string;
}

/**
 * What a pack must be able to say about itself. A problem here is a bug in the pack, not a tax
 * opinion: it never decides a rate. A-110: the per-rule shape (id, name, scope, conditions, dates,
 * source, status, targets) is `lintRule`'s own check, so the screen, the script and the tests read
 * one linter instead of three; this function adds what only the whole set can see — a duplicate id
 * across packs, a target no pack defines, and two rules of one pack overlapping with different rates.
 */
export function taxRulePackProblems(packs: readonly TaxRulePack[] = taxRulePacks()): PackProblem[] {
  const problems: PackProblem[] = [];
  // a target may name a rule in another pack (an exemption switches off a state's own rate rule)
  const allIds = new Set(packs.flatMap(p => p.rules.map(r => r.id)));
  const seen = new Set<string>();
  for (const pack of packs) {
    if (!pack.id || !pack.name) problems.push({ pack: pack.id, problem: 'the pack needs an id and a name' });
    for (const rule of pack.rules) {
      for (const problem of lintRule(rule, { pack: pack.id })) {
        problems.push({ pack: pack.id, ...(problem.rule ? { rule: problem.rule } : {}), problem: problem.problem });
      }
      if (seen.has(rule.id)) problems.push({ pack: pack.id, rule: rule.id, problem: 'duplicate rule id' });
      seen.add(rule.id);
      for (const target of rule.targets || []) {
        if (!allIds.has(target)) problems.push({ pack: pack.id, rule: rule.id, problem: `targets ${target}, which no pack defines` });
      }
    }
    problems.push(...overlaps(pack));
  }
  return problems;
}

/** The same facts answered twice with two different rates at the same time. */
function overlaps(pack: TaxRulePack): PackProblem[] {
  const problems: PackProblem[] = [];
  // the same tax (same effect name) on the same facts twice with different rates is a conflict;
  // two different taxes that accumulate (Canada's GST and PST) are exactly what the graph is for
  const rates = pack.rules.flatMap(rule => (rule.combine === 'accumulate' && rule.effect.kind === 'rate'
    ? [{ rule, rate: rule.effect.rate, key: `${rule.scope}|${rule.effect.name}|${rule.when.map(c => `${c.attribute}:${(c.values || []).join(',')}`).join('&')}` }]
    : []));
  for (const { rule, rate, key } of rates) {
    for (const other of rates) {
      if (other.rule === rule || other.key !== key) continue;
      const startsBeforeOtherEnds = !rule.validTo || !other.rule.validFrom || rule.validTo >= other.rule.validFrom;
      const endsAfterOtherStarts = !other.rule.validTo || rule.validFrom <= other.rule.validTo;
      if (startsBeforeOtherEnds && endsAfterOtherStarts && rate !== other.rate) {
        problems.push({ pack: pack.id, rule: rule.id, problem: `overlaps ${other.rule.id} with a different rate` });
      }
    }
  }
  return problems;
}
