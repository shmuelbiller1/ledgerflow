import { Transaction, ChartAccount } from "../types";
import { TruthEngine } from '../modules/integrity/TruthEngine';

import { addMonths } from "date-fns";

import { predictHoltWinters } from "../lib/algorithms";
import { parseLocalDate } from '../lib/utils';
import { isPostable, calculateTransactionImpact, isInflow, isOutflow } from '../lib/txFilters';
import { byCodeUnit } from '../lib/codeUnitOrder';
import { minorToMajor } from '../lib/currencyMinorUnits';
import { shellWords } from '../locales/areas/shell-words';
import { screenLocale } from '../lib/monthTitle';

export class StrategicEngine {
  static getForecast(transactions: Transaction[], accounts: ChartAccount[], startingCashCents?: number, currency?: string) {
    const monthlyInflow: Record<string, number> = {};
    const monthlyOutflow: Record<string, number> = {};
    const accountMap = new Map(accounts.map(a => [a.id, a]));
    
    transactions.filter(isPostable).forEach(t => {
      const month = t.date.substring(0, 7);
      const impact = calculateTransactionImpact(t, accountMap, currency);
      
      if (impact > 0) {
        monthlyInflow[month] = (monthlyInflow[month] || 0) + minorToMajor(impact, currency);
      } else if (impact < 0) {
        monthlyOutflow[month] = (monthlyOutflow[month] || 0) + minorToMajor(Math.abs(impact), currency);
      }
    });

    const months = Array.from(new Set([...Object.keys(monthlyInflow), ...Object.keys(monthlyOutflow)])).sort(byCodeUnit);
    const inflowValues = months.map(m => monthlyInflow[m] || 0);
    const outflowValues = months.map(m => monthlyOutflow[m] || 0);

    if (inflowValues.length < 4) return null;

    // Use Holt-Winters for superior forecasting over simple linear trend
    const forecastInflow = predictHoltWinters(inflowValues, 3, 6);
    const forecastOutflow = predictHoltWinters(outflowValues, 3, 6);

    const projections = [];
    // PR-048: the projected balance must start from the cash the business actually holds, not the
    // last month's net income/expense (an income-statement figure). The caller passes the sum of the
    // cash accounts' balances in minor units; without it we fall back to the old net-based start.
    let currentBalance = typeof startingCashCents === 'number'
      ? minorToMajor(startingCashCents, currency)
      : inflowValues[inflowValues.length - 1] - outflowValues[outflowValues.length - 1];
    const now = new Date();

    for (let i = 0; i < 6; i++) {
      const futureMonth = addMonths(now, i + 1);
      const inflow = Math.max(0, forecastInflow[i]);
      const outflow = Math.max(0, forecastOutflow[i]);
      currentBalance += (inflow - outflow);
      
      projections.push({
        month: futureMonth.toLocaleDateString(screenLocale(), { month: 'short', year: 'numeric' }),
        inflow: inflow,
        outflow: outflow,
        balance: currentBalance
      });
    }

    const trend = forecastInflow[5] - forecastOutflow[5];

    return {
      projections,
      insights: [
        shellWords.t('strategicEngine.forecastGeneratedViaHoltWinters'),
        trend > 0 ? shellWords.t('strategicEngine.momentumIndicatesPositiveCapitalGrowth') : shellWords.t('strategicEngine.cautionNetDeficitProjectedFuture')
      ],
      riskLevel: trend > 0 ? "low" : "medium",
      recommendations: [
        trend < 0 ? shellWords.t('strategicEngine.reviewVariableCostsOffsetProjected') : shellWords.t('strategicEngine.allocateSurplusLongTermCapital')
      ]
    };
  }

  static analyzeUnitEconomics(items: import("../types").InventoryItem[], transactions: Transaction[], accounts: ChartAccount[], currency: string | undefined) {
    if (!items.length) return [];

    const now = new Date().getTime();
    const accountMap = new Map(accounts.map(a => [a.id, a]));

    const totalInventoryValue = items.reduce((sum, item) => sum + (item.unitCostCents * (item.quantityAtHand || 0)), 0) || 1;
    
    // 1. UNIT ECONOMICS LEARNING POOL
    const postableTxs = transactions.filter(isPostable);
    const expenses = postableTxs.filter(t => isOutflow(t, accountMap));
    const absOverhead = Math.abs(expenses.reduce((sum, t) => sum + calculateTransactionImpact(t, accountMap, currency), 0));

    // 2. TEMPORAL VENDOR SOURCING GRAPH (Self-learning from history)
    const sourcingGraph: Record<string, Record<string, { price: number, weight: number, date: number }>> = {};
    
    postableTxs.forEach(t => {
      const desc = (t.description || '').toLowerCase();
      const vendor = (t.payee || "Market Source").toUpperCase();
      const impact = Math.abs(calculateTransactionImpact(t, accountMap, currency));
      if (impact === 0) return;
      const tDate = parseLocalDate(t.date).getTime();
      
      // Learning Weight: Decays over time (Recency Bias)
      const ageInDays = (now - tDate) / (1000 * 60 * 60 * 24);
      const recencyWeight = Math.max(0.1, Math.exp(-ageInDays / 90)); // 90-day half-life

      items.forEach(item => {
        const itemNameLower = item.name.toLowerCase();
        const skuLower = item.sku.toLowerCase();
        
        if (desc.includes(itemNameLower) || desc.includes(skuLower)) {
          if (!sourcingGraph[item.id]) sourcingGraph[item.id] = {};
          
          // Data Chain Filter: Only accept as unit price if roughly within market range (50% - 500% of base)
          const isPlausibleUnitPrice = impact > (item.unitCostCents * 0.5) && impact < (item.unitCostCents * 5);
          
          if (isPlausibleUnitPrice) {
            const existing = sourcingGraph[item.id][vendor];
            if (!existing || tDate > existing.date) {
              sourcingGraph[item.id][vendor] = { price: impact, weight: recencyWeight, date: tDate };
            }
          }
        }
      });
    });

    // 5. DETERMINISTIC CONSOLIDATION
    const analyzedItems = items.map(item => {
      const itemNameLower = item.name.toLowerCase();
      const skuLower = (item.sku || '').toLowerCase(); // an imported item may not carry a SKU: match by name only
      
      // RELATIONAL DATA DISCOVERY (SKU prioritized over description)
      const itemTransactions = postableTxs.filter(t => {
        const desc = (t.description || '').toLowerCase();
        const matchesSku = skuLower && (desc.includes(skuLower) || t.id.includes(skuLower));
        const matchesName = desc.includes(itemNameLower);
        return matchesSku || matchesName;
      });
      
      const sales = itemTransactions.filter(t => isInflow(t, accountMap));
      const salesCount = sales.length;
      const totalOps = itemTransactions.length;

      // DYNAMIC LANDED COST (Refined)
      const directExpenses = expenses.filter(t => {
        const desc = (t.description || '').toLowerCase();
        return desc.includes(itemNameLower) || (skuLower && desc.includes(skuLower));
      });
      
      const directCostTotal = Math.abs(directExpenses.reduce((sum, t) => sum + calculateTransactionImpact(t, accountMap, currency), 0));
      const directAllocation = item.quantityAtHand > 0 ? directCostTotal / item.quantityAtHand : 0;

      // VELOCITY-AWARE OVERHEAD (New)
      // Items with higher turn rate share less overhead per cycle
      const stockValue = item.unitCostCents * (item.quantityAtHand || 0);
      const weight = stockValue / totalInventoryValue;
      
      // Calculate Velocity: Days since first transaction vs total sales
      const firstTx = itemTransactions.length > 0 
        ? itemTransactions.reduce((min, t) => {
            const time = parseLocalDate(t.date).getTime();
            return time < min ? time : min;
          }, Infinity) 
        : now;
      const monthsActive = Math.max(1, (now - firstTx) / (1000 * 60 * 60 * 24 * 30.44));
      const monthlyVelocity = salesCount / monthsActive;
      const velocityFactor = Math.max(0.5, Math.min(2.0, 1 / (monthlyVelocity + 0.1))); // High velocity = low overhead load

      const indirectAllocation = item.quantityAtHand > 0 ? (absOverhead * weight * velocityFactor) / item.quantityAtHand : 0;

      // ARBITRAGE INTELLIGENCE
      const vendors = sourcingGraph[item.id] || {};
      const vendorList = Object.entries(vendors).sort((a, b) => a[1].price - b[1].price);
      const bestOption = vendorList[0] ? { name: vendorList[0][0], price: vendorList[0][1].price } : null;
      const worstOption = vendorList.length > 1 ? { name: vendorList[vendorList.length-1][0], price: vendorList[vendorList.length-1][1].price } : null;
      
      const potentialSaving = bestOption && bestOption.price < item.unitCostCents 
        ? item.unitCostCents - bestOption.price 
        : 0;

      // ANOMALY ENGINE & CONVERGENCE
      const purchasePrices = itemTransactions.filter(t => isOutflow(t, accountMap)).map(t => Math.abs(calculateTransactionImpact(t, accountMap, currency)));
      let volatility = 0;
      let convergence = 0; // 1 = perfectly stable prices across sources
      
      if (purchasePrices.length > 2) {
        const avg = purchasePrices.reduce((a, b) => a + b, 0) / (purchasePrices.length || 1);
        const variance = purchasePrices.reduce((acc, p) => acc + Math.pow(p - avg, 2), 0) / (purchasePrices.length || 1);
        const stdDev = Math.sqrt(variance);
        volatility = stdDev / (avg || 1);
        convergence = Math.max(0, 1 - (volatility * 2));
      }

      // INTEGRITY SCORE (Refined)
      const volumeScore = Math.min(40, totalOps * 2.5);
      const varietyScore = Math.min(30, Object.keys(vendors).length * 15);
      const recencyScore = vendorList.length > 0 
        ? vendorList.reduce((max, v) => v[1].weight > max ? v[1].weight : max, 0) * 30 
        : 0;
      const baseIntegrity = volumeScore + varietyScore + recencyScore;
      const integrity = Math.round(baseIntegrity * (0.8 + (convergence * 0.2)));

      const trueCost = item.unitCostCents + directAllocation + indirectAllocation;
      const margin = item.unitPriceCents - trueCost;
      const marginPct = (margin / (item.unitPriceCents || 1)) * 100;

      // STRATEGIC VALUE (Velocity + Margin Stability)
      const profitContribution = (salesCount * margin) / 100;
      const stratValue = Number(((profitContribution * 0.1) + (marginPct / 5) + (monthlyVelocity / 2)).toFixed(2));

      // TRUE EOQ VIA INTEGRITY ENGINE
      const annualDemandEstimate = Math.round(monthlyVelocity * 12);
      let eoq = 0;
      try {
        // Assume $20 cost per order, and 20% of unit cost holding cost
        const orderCost = 2000;
        const holdingCost = Math.max(1, Math.round(item.unitCostCents * 0.2));
        eoq = TruthEngine.calculateEconomicOrderQuantity(Math.max(1, annualDemandEstimate), orderCost, holdingCost);
      } catch {
        // Safe fallback
      }

      return {
        ...item,
        isAnalysisAccurate: integrity > 35,
        integrityScore: Math.min(100, integrity),
        confidence: integrity > 85 ? 'Verified' : integrity > 60 ? 'High' : 'Speculative',
        anomaly: volatility > 0.45,
        convergence: Number(convergence.toFixed(2)),
        trajectory: purchasePrices.length > 2 ? (purchasePrices[purchasePrices.length-1] > purchasePrices[0] ? 1 : -1) : 0,
        landedCostStructure: {
          base: item.unitCostCents,
          direct: Math.round(directAllocation),
          indirect: Math.round(indirectAllocation)
        },
        arbitrage: {
          bestVendor: bestOption?.name || shellWords.t('strategicEngine.marketAverage'),
          bestPrice: bestOption?.price || 0,
          worstPrice: worstOption?.price || 0,
          saving: Math.round(potentialSaving)
        },
        trueCostCents: Math.round(trueCost),
        marginCents: Math.round(margin),
        marginPercentage: Number(marginPct.toFixed(1)),
        resilience: marginPct > 55 ? 'High Margin' : marginPct > 35 ? 'Stable' : marginPct > 15 ? 'Normal' : 'Critical',
        strategicValue: stratValue,
        eoq,
        maturityIndex: Math.round((integrity * 0.6) + (convergence * 40))
      };
    });

    const strategicTotal = analyzedItems.reduce((acc, i) => acc + i.strategicValue, 0) || 1;
    return analyzedItems.map(item => ({
      ...item,
      isCoreDriver: (item.strategicValue / strategicTotal) > 0.05
    })).sort((a, b) => b.strategicValue - a.strategicValue);
  }
}
