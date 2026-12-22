import { normalizeSearchText } from './textNormalization';
import { AhoCorasick, optimizedTransactionSimilarity, BayesianClassifier, SpellChecker } from './algorithms';
import { Transaction, AutoRule, DimensionNode, ChartAccount } from '../types';
import { extractMultiDimensionalLabels, expandDeepLabels, decomposeHierarchicalLabel } from './dimensionUtils';

export interface AnalyticalPattern {
  accountName: string;
  tags?: string[];
  dimensions?: Record<string, string>;
}

export interface MatchingClaim {
  accountName: string;
  confidence: number;
  status: 'AUTO_POSTED' | 'REVIEW_REQUIRED';
  provenance: {
    layer: string;
    description: string;
    evidence: string;
  };
  tags?: string[];
  dimensions?: Record<string, string>;
}

export class MatchingEngine {
  private ac: AhoCorasick | null = null;
  private dimAc: AhoCorasick | null = null;
  private rules: AutoRule[] = [];
  private analyticalCache: Record<string, AnalyticalPattern> = {};
  private bayes: BayesianClassifier;
  private spellChecker: SpellChecker;
  private analyticalSalt: string;
  private threshold: number;
  private dimensionNodes: DimensionNode[] = [];
  private accounts: ChartAccount[] = [];

  constructor(
    rules: AutoRule[], 
    analyticalCache: Record<string, AnalyticalPattern> = {},
    analyticalSalt = '', 
    threshold = 0.85, 
    allTransactions?: Transaction[], 
    dimensionNodes?: DimensionNode[],
    accounts?: ChartAccount[]
  ) {
    this.rules = rules;
    this.analyticalCache = analyticalCache;
    this.analyticalSalt = analyticalSalt;
    this.threshold = threshold;
    this.dimensionNodes = dimensionNodes || [];
    this.accounts = accounts || [];
    
    this.bayes = new BayesianClassifier();
    this.spellChecker = new SpellChecker(Object.keys(analyticalCache));

    if (rules.length > 0) {
      const patterns = rules.flatMap(r => {
        const patternsToMatch = [];
        if (r.condition.vendor) patternsToMatch.push(r.condition.vendor);
        if (r.condition.descriptionContains) patternsToMatch.push(r.condition.descriptionContains);
        return patternsToMatch.map(p => ({ pattern: p, ruleId: r.id }));
      });
      
      if (patterns.length > 0) {
        this.ac = new AhoCorasick(patterns);
      }
    }

    if (this.dimensionNodes.length > 0) {
      const dimPatterns = this.dimensionNodes.flatMap(node => {
        const patterns = [...(node.aliases || [])];
        if (node.description && node.description.length > 3) patterns.push(node.description);
        patterns.push(node.id);
        return patterns.map(p => ({ pattern: p, ruleId: node.id }));
      });
      
      if (dimPatterns.length > 0) {
        this.dimAc = new AhoCorasick(dimPatterns);
      }
    }

    Object.entries(analyticalCache).forEach(([description, data]) => {
      if (data.accountName && !this.isAccountArchivedOrInactive(data.accountName)) {
        this.bayes.train(description, data.accountName);
      }
    });

    if (allTransactions && allTransactions.length > 0) {
      allTransactions.forEach(t => {
        if (!t.deletedAt && t.status !== 'void' && t.lines && t.lines.length > 0) {
          t.lines.forEach(line => {
            if (
              line.accountName && 
              line.accountName !== 'Uncategorized' && 
              line.accountName !== 'Manual Review' &&
              !this.isAccountArchivedOrInactive(line.accountId || line.accountName)
            ) {
              const descToTrain = line.description || (t.lines.length === 1 ? t.description : undefined);
              if (descToTrain) {
                this.bayes.train(descToTrain, line.accountName);
              }
            }
          });
        }
      });
    }
  }

  public setAccounts(accounts: ChartAccount[]): void {
    this.accounts = accounts;
  }

  public isAccountArchivedOrInactive(nameOrId: string, accountsOverride?: ChartAccount[]): boolean {
    const list = (accountsOverride && accountsOverride.length > 0) ? accountsOverride : this.accounts;
    if (!list || list.length === 0 || !nameOrId) return false;
    const lower = nameOrId.toLowerCase();
    const acc = list.find(a => a.id === nameOrId || a.name.toLowerCase() === lower);
    if (!acc) return false;
    return (acc as ChartAccount & { archived?: boolean; isArchived?: boolean }).archived === true || (acc as ChartAccount & { archived?: boolean; isArchived?: boolean }).isArchived === true || acc.isActive === false;
  }

  resolveCategory(description: string, accountsOverride?: ChartAccount[]): { accountName: string, tags?: string[], dimensions?: Record<string, string> } | null {
    const lowerDesc = normalizeSearchText(description).trim();
    if (!lowerDesc) return null;

    const extractedLabels = extractMultiDimensionalLabels(description);
    const baseDimensions: Record<string, string> = { ...extractedLabels.dimensions };
    const baseTags: string[] = [...extractedLabels.tags];

    const packageResult = (
      accountName: string, 
      extraTags?: string[], 
      extraDims?: Record<string, string>
    ) => {
      const isArchivedOrInactive = this.isAccountArchivedOrInactive(accountName, accountsOverride);
      const finalAccountName = isArchivedOrInactive ? 'Manual Review' : accountName;

      const dec = decomposeHierarchicalLabel(accountName);
      if (dec.depth > 1) {
        baseDimensions['category'] = dec.fullPath;
        baseTags.push(dec.fullPath);
      }
      if (isArchivedOrInactive) {
        baseDimensions['category'] = accountName;
        baseTags.push('ARCHIVED_ACCOUNT_FALLTHROUGH');
      }

      const combinedDims = { ...baseDimensions, ...(extraDims || {}) };
      const combinedTags = expandDeepLabels([...baseTags, ...(extraTags || [])]);
      return {
        accountName: finalAccountName,
        tags: combinedTags.length > 0 ? combinedTags : undefined,
        dimensions: Object.keys(combinedDims).length > 0 ? combinedDims : undefined
      };
    };

    if (this.dimAc) {
      const dimMatches = this.dimAc.search(description);
      if (dimMatches.length > 0) {
        for (const matchId of dimMatches) {
          const node = this.dimensionNodes.find(n => n.id === matchId);
          if (node && !baseDimensions[node.dimensionId]) {
            baseDimensions[node.dimensionId] = node.id;
          }
        }
      }
    }

    if (this.ac) {
      const matches = this.ac.search(description);
      if (matches.length > 0) {
        const matchId = matches[0];
        const rule = this.rules.find(r => r.id === matchId);
        if (rule?.action.targetCategory) {
          return packageResult(
            rule.action.targetCategory,
            rule.action.targetTags,
            rule.action.targetDimensions
          );
        }
      }
    }

    const exactCache = this.analyticalCache[lowerDesc];
    if (exactCache) {
      return packageResult(exactCache.accountName, exactCache.tags, exactCache.dimensions);
    }

    const partialMatches = Object.entries(this.analyticalCache)
      .filter(([key]) => key.length >= 4 && lowerDesc.includes(key))
      .sort((a, b) => b[0].length - a[0].length);
    if (partialMatches.length > 0) {
      const best = partialMatches[0][1];
      return packageResult(best.accountName, best.tags, best.dimensions);
    }
    
    if (lowerDesc.length > 3) {
      let bestFuzzy = { accountName: null as string | null, tags: [] as string[] | undefined, dimensions: undefined as Record<string, string> | undefined, score: 0 };
      const descWords = new Set(lowerDesc.split(/\s+/).filter(w => w.length > 2));

      for (const [key, val] of Object.entries(this.analyticalCache)) {
        if (key.length < 3) continue;
        
        const similarity = optimizedTransactionSimilarity(lowerDesc, key);
        const keyWords = key.split(/\s+/).filter((w: string) => w.length > 2);
        const overlapCount = keyWords.filter((w: string) => descWords.has(w)).length;
        const overlapScore = keyWords.length > 0 ? overlapCount / (keyWords.length || 1) : 0;

        const score = (similarity * 0.7) + (overlapScore * 0.3);

        if (score > this.threshold && score > bestFuzzy.score) {
          bestFuzzy = { accountName: val.accountName, tags: val.tags, dimensions: val.dimensions, score };
        }
      }
      if (bestFuzzy.accountName) {
        return packageResult(bestFuzzy.accountName, bestFuzzy.tags, bestFuzzy.dimensions);
      }
    }

    if (lowerDesc.length > 5) {
      const prediction = this.bayes.classifyHierarchical(lowerDesc);
      if (prediction && prediction.confidence > this.threshold) {
        return packageResult(prediction.category);
      }
    }

    const typoCorrection = this.spellChecker.findClosest(lowerDesc, 2);
    if (typoCorrection) {
      const match = this.analyticalCache[typoCorrection];
      if (match) return packageResult(match.accountName, match.tags, match.dimensions);
    }

    return packageResult('Manual Review', ['UNRESOLVED_ENTRY']);
  }

  debugResolveCategory(description: string): { accountName: string; layer: string; confidence?: number; dimensions?: Record<string, string> } {
    const lowerDesc = normalizeSearchText(description).trim();
    if (!lowerDesc) return { accountName: 'Manual Review', layer: 'Empty Input' };

    let dimensionReason = '';
    const extractedLabels = extractMultiDimensionalLabels(description);
    const baseDimensions: Record<string, string> = { ...extractedLabels.dimensions };
    if (extractedLabels.deepPaths.length > 0) {
      dimensionReason = ` (Deep Labels: ${extractedLabels.deepPaths.join(', ')})`;
    }
    
    if (this.dimAc) {
      const dimMatches = this.dimAc.search(description);
      if (dimMatches.length > 0) {
        const foundAliases: string[] = [];
        for (const matchId of dimMatches) {
          const node = this.dimensionNodes.find(n => n.id === matchId);
          if (node) {
            if (!baseDimensions[node.dimensionId]) {
              baseDimensions[node.dimensionId] = node.id;
            }
            if (!foundAliases.includes(node.id)) {
              foundAliases.push(node.id);
            }
          }
        }
        if (foundAliases.length > 0) {
          dimensionReason += ` (Matched alias: ${foundAliases.join(', ')})`;
        }
      }
    }

    const packageDebug = (accountName: string, layer: string, confidence?: number, extraDims?: Record<string, string>) => {
      const isArchivedOrInactive = this.isAccountArchivedOrInactive(accountName);
      const finalAccountName = isArchivedOrInactive ? 'Manual Review' : accountName;
      const finalLayer = isArchivedOrInactive 
        ? `${layer} (Archived/Inactive Account -> Fallthrough to Manual Review)`
        : layer + dimensionReason;

      const dec = decomposeHierarchicalLabel(accountName);
      if (dec.depth > 1) {
        baseDimensions['category'] = dec.fullPath;
      }
      if (isArchivedOrInactive) {
        baseDimensions['category'] = accountName;
      }

      const combined = { ...baseDimensions, ...(extraDims || {}) };
      return {
        accountName: finalAccountName,
        layer: finalLayer,
        confidence,
        dimensions: Object.keys(combined).length > 0 ? combined : undefined
      };
    };

    if (this.ac) {
      const matches = this.ac.search(description);
      if (matches.length > 0) {
        const matchId = matches[0];
        const rule = this.rules.find(r => r.id === matchId);
        if (rule?.action.targetCategory) {
          const ruleName = rule.condition.vendor || rule.condition.descriptionContains || rule.id;
          return packageDebug(rule.action.targetCategory, 'Rule: ' + ruleName, 1.0, rule.action.targetDimensions);
        }
      }
    }

    const exactCache = this.analyticalCache[lowerDesc];
    if (exactCache) {
      return packageDebug(exactCache.accountName, 'Exact Cache Pattern Match', 1.0, exactCache.dimensions);
    }

    const partialMatches = Object.entries(this.analyticalCache)
      .filter(([key]) => key.length >= 4 && lowerDesc.includes(key))
      .sort((a, b) => b[0].length - a[0].length);
    if (partialMatches.length > 0) {
      const best = partialMatches[0][1];
      return packageDebug(best.accountName, 'Partial Cache Pattern', 0.95, best.dimensions);
    }
    
    if (lowerDesc.length > 3) {
      let bestFuzzy = { accountName: null as string | null, dimensions: undefined as Record<string, string> | undefined, score: 0 };
      const descWords = new Set(lowerDesc.split(/\s+/).filter(w => w.length > 2));

      for (const [key, val] of Object.entries(this.analyticalCache)) {
        if (key.length < 3) continue;
        
        const similarity = optimizedTransactionSimilarity(lowerDesc, key);
        const keyWords = key.split(/\s+/).filter((w: string) => w.length > 2);
        const overlapCount = keyWords.filter((w: string) => descWords.has(w)).length;
        const overlapScore = keyWords.length > 0 ? overlapCount / (keyWords.length || 1) : 0;

        const score = (similarity * 0.7) + (overlapScore * 0.3);

        if (score > this.threshold && score > bestFuzzy.score) {
          bestFuzzy = { accountName: val.accountName, dimensions: val.dimensions, score };
        }
      }
      if (bestFuzzy.accountName) {
        return packageDebug(bestFuzzy.accountName, 'Fuzzy Jaro-Winkler Metric', Number(bestFuzzy.score.toFixed(2)), bestFuzzy.dimensions);
      }
    }

    if (lowerDesc.length > 5) {
      const detailed = this.bayes.classifyDetailed(lowerDesc);
      if (detailed && !detailed.isAbstained && detailed.confidence > this.threshold) {
        const hierarchical = this.bayes.classifyHierarchical(lowerDesc);
        const targetCategory = hierarchical ? hierarchical.category : detailed.bestCategory;
        return packageDebug(targetCategory, 'Bayesian Auto-Learning Model', Number(detailed.confidence.toFixed(2)));
      }
    }

    const typoCorrection = this.spellChecker.findClosest(lowerDesc, 2);
    if (typoCorrection) {
      const match = this.analyticalCache[typoCorrection];
      if (match) {
        return packageDebug(match.accountName, `Typo Correction: ${typoCorrection}`, 0.8, match.dimensions);
      }
    }

    const detailedDiagnostic = lowerDesc.length > 5 ? this.bayes.classifyDetailed(lowerDesc) : null;
    let fallbackReason = 'Fallback Manual Intervention';
    if (detailedDiagnostic?.isAbstained) {
      if (detailedDiagnostic.abstainReason === 'NEAR_UNIFORM_PRIOR') {
        fallbackReason = `Fallback Manual Intervention (Abstained: uniform prior, no discriminative evidence)`;
      } else if (detailedDiagnostic.abstainReason === 'MARGIN_TOO_LOW') {
        fallbackReason = `Fallback Manual Intervention (Abstained: margin ${(detailedDiagnostic.margin * 100).toFixed(1)}% < 10%)`;
      }
    }
    return packageDebug('Manual Review', fallbackReason, 0.0);
  }

  resolveMerchant(description: string, knownMerchants: { id: string, name: string }[]): string {
    const cleanDesc = normalizeSearchText(description)
      .replace(/\b(sq \*|visa|pos|purchase|txn|val|int|ext|csh)\b/g, '')
      .replace(/[^\p{L}\p{M}\p{N} ]/gu, ' ')
      .trim();
    
    if (cleanDesc.length === 0) return description;

    let bestMatch = { id: description, score: 0 };
    
    for (const merchant of knownMerchants) {
      const merchantName = normalizeSearchText(merchant.name);
      
      if (cleanDesc.includes(merchantName) || merchantName.includes(cleanDesc)) {
        const intersectionRatio = Math.min(cleanDesc.length, merchantName.length) / Math.max(cleanDesc.length, merchantName.length);
        if (intersectionRatio > 0.8) return merchant.id;
      }

      const compositeScore = optimizedTransactionSimilarity(cleanDesc, merchantName);
      
      if (compositeScore > 0.88 && compositeScore > bestMatch.score) {
        bestMatch = { id: merchant.id, score: compositeScore };
      }
    }
    
    return bestMatch.id;
  }

  groupTransactions<T extends { description: string }>(transactions: T[]): Map<string, T[]> {
    const groups = new Map<string, T[]>();
    
    transactions.forEach(tx => {
      const merchantId = this.resolveMerchant(tx.description, []);
      if (!groups.has(merchantId)) groups.set(merchantId, []);
      groups.get(merchantId)!.push(tx);
    });
    
    return groups;
  }

  async suggestCategoriesAsync(transactions: Transaction[], onProgress?: (pct: number) => void): Promise<Map<string, { accountName: string, dimensions?: Record<string, string> }>> {
    const suggestions = new Map<string, { accountName: string, dimensions?: Record<string, string> }>();
    const chunkSize = 200;
    
    for (let i = 0; i < transactions.length; i += chunkSize) {
      const chunk = transactions.slice(i, i + chunkSize);
      chunk.forEach(tx => {
        const ruleMatch = this.resolveCategory(tx.description);
        if (ruleMatch) {
          suggestions.set(tx.id, {
            accountName: ruleMatch.accountName,
            dimensions: ruleMatch.dimensions
          });
        }
      });
      
      if (onProgress) {
        onProgress(Math.min(100, Math.round(((i + chunk.length) / (transactions.length || 1)) * 100)));
      }

      await new Promise(resolve => setTimeout(resolve, 0));
    }

    return suggestions;
  }

  resolveClaim(description: string): MatchingClaim {
    const debug = this.debugResolveCategory(description);
    const confidence = debug.confidence ?? (debug.layer.startsWith('Rule') || debug.layer.startsWith('Exact') ? 1.0 : 0.7);
    const isHighConfidence = confidence >= this.threshold && (debug.layer.startsWith('Rule') || debug.layer.startsWith('Exact'));

    return {
      accountName: debug.accountName,
      confidence,
      status: isHighConfidence ? 'AUTO_POSTED' : 'REVIEW_REQUIRED',
      provenance: {
        layer: debug.layer,
        description,
        evidence: `Matched via ${debug.layer} (confidence: ${(confidence * 100).toFixed(0)}%)`
      },
      dimensions: debug.dimensions
    };
  }

  suggestCategories(transactions: Transaction[]): Map<string, string> {
    const suggestions = new Map<string, string>();
    
    transactions.forEach(tx => {
      const ruleMatch = this.resolveCategory(tx.description);
      if (ruleMatch) {
        suggestions.set(tx.id, ruleMatch.accountName);
        return;
      }
    });

    return suggestions;
  }
}
