/**
 * A-38: the US economic-nexus thresholds (A-27) written as `entity-period` rules: a state's test,
 * its threshold and its dates. A rule firing means "this state's test exists and these are its
 * numbers" — the watch that compares a seller's year to it is `nexusWatch` in A-27's module, and no
 * rule here says a seller must register.
 */
import { US_NEXUS_THRESHOLDS } from '../../../areas/tax/domain/tax/usNexus';
import { rateRule, where, slug, type TaxEffect, type TaxRulePack, type NexusEffect } from './shared';
import type { Rule } from '../rules';
import { taxWords } from '../../../locales/areas/tax-words';

export function usNexusPack(): TaxRulePack {
  const rules: Array<Rule<TaxEffect>> = US_NEXUS_THRESHOLDS.map(row => {
    const effect: NexusEffect = { kind: 'nexus', thresholdCents: row.salesThresholdCents, transactions: row.transactions, test: row.test, ...(row.strict ? { strict: true } : {}) };
    const more = row.strict ? `${taxWords.t('usNexusPack.moreThan')} ` : '';
    return rateRule({
      id: `us-nexus-${slug(row.state)}-${slug(row.validFrom)}`,
      // currency-fixed: USD (US state sales-tax thresholds)
      name: row.salesThresholdCents === null ? row.transactions ? row.test === 'both' ? taxWords.t('usNexusPack.economicNexusNoSalesTax', { stateName: row.stateName, more, transactions: row.transactions }) : taxWords.t('usNexusPack.economicNexusNoSalesTax2', { stateName: row.stateName, more, transactions: row.transactions }) : row.test === 'both' ? taxWords.t('usNexusPack.economicNexusNoSalesTax3', { stateName: row.stateName }) : taxWords.t('usNexusPack.economicNexusNoSalesTax4', { stateName: row.stateName }) : row.transactions ? row.test === 'both' ? taxWords.t('usNexusPack.economicNexusTransactionsBothRequired', { stateName: row.stateName, more, salesThreshold: Math.round(row.salesThresholdCents / 100).toLocaleString('en-US'), transactions: row.transactions }) : taxWords.t('usNexusPack.economicNexusTransactions', { stateName: row.stateName, more, salesThreshold: Math.round(row.salesThresholdCents / 100).toLocaleString('en-US'), transactions: row.transactions }) : row.test === 'both' ? taxWords.t('usNexusPack.economicNexusBothRequired', { stateName: row.stateName, more, salesThreshold: Math.round(row.salesThresholdCents / 100).toLocaleString('en-US') }) : taxWords.t('usNexusPack.economicNexus', { stateName: row.stateName, more, salesThreshold: Math.round(row.salesThresholdCents / 100).toLocaleString('en-US') }),
      scope: 'entity-period',
      when: [where('country', ['US']), where('state', [row.state])],
      effect,
      validFrom: row.validFrom,
      ...(row.validTo ? { validTo: row.validTo } : {}),
      source: { authority: `${row.stateName} Department of Revenue`, url: row.source, retrieved: row.checked },
    });
  });
  return { id: 'us-nexus', name: taxWords.t('usNexusPack.usStateEconomicNexusThresholds'), rules, unmapped: [] };
}
