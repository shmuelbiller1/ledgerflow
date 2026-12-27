import { Transaction } from '../../types';
import { normalizeSearchText } from '../textNormalization';
import { AlgorithmDefinition } from './types';
import { shellWords } from '../../locales/areas/shell-words';

export function fingerprintBusiness(transactions: readonly Transaction[]) {
    if (!transactions.length) return { industry: 'Unknown', confidence: 0, topTerms: [] as string[], termCounts: [] as number[] };
    
    // 1. Get terms
    const termFreq = new Map<string, number>();
    transactions.forEach(t => {
        const words = normalizeSearchText(t.description).match(/[\p{L}\p{M}]{3,}/gu) || [];
        words.forEach(w => termFreq.set(w, (termFreq.get(w) || 0) + 1));
    });

    // 2. Signatures
    const signatures = [
        { id: 'ecommerce', keywords: ['shopify', 'stripe', 'paypal', 'shipping', 'usps', 'fedex', 'ads', 'meta'] },
        { id: 'real_estate', keywords: ['rent', 'tenant', 'zillow', 'mortgage', 'plumbing', 'repairs'] },
        { id: 'software', keywords: ['aws', 'github', 'figma', 'vercel', 'gsuite', 'slack', 'software', 'cloud'] },
        { id: 'agency', keywords: ['upwork', 'fiverr', 'contractor', 'adobe', 'hosting', 'client', 'retainer'] }
    ];

    let bestMatch = shellWords.t('autoSetup.generalBusiness');
    let maxScore = 0;

    signatures.forEach(sig => {
        let score = 0;
        sig.keywords.forEach(kw => {
            if (termFreq.has(kw)) score += termFreq.get(kw)!;
        });
        if (score > maxScore) {
            maxScore = score;
            bestMatch = sig.id;
        }
    });

    const top = Array.from(termFreq.entries()).sort((x, y) => y[1] - x[1]).slice(0, 10);
    return { 
        industry: bestMatch, 
        confidence: Math.min(1, maxScore / Math.max(10, transactions.length)),
        topTerms: top.map(([term]) => term),
        termCounts: top.map(([, count]) => count)
    };
}

export const AUTO_SETUP_ALGO: AlgorithmDefinition = {
  id: 'auto_setup',
  domain: 'system',
  get name() { return shellWords.t('autoSetup.zeroSetupBooksIndustryFingerprinting'); },
  get description() { return shellWords.t('autoSetup.clustersMerchantTokensUsingTf'); },
  inputs: [],
  compute: (ctx, _inputs) => {
    const { transactions } = ctx;
    const start = performance.now();
    const result = fingerprintBusiness(transactions);
    const ms = performance.now() - start;

    return {
      metrics: [
        { label: shellWords.t('autoSetup.detectedIndustry'), value: result.industry, color: 'text-emerald-400' },
        { label: shellWords.t('autoSetup.confidence'), value: `${(result.confidence * 100).toFixed(0)}%` },
        { label: shellWords.t('autoSetup.executionTime'), value: `${ms.toFixed(2)} ms` }
      ],
      charts: [
          {
             data: result.topTerms.map((name, i) => ({ name, count: result.termCounts[i] })),
             config: { xKey: 'name', yKeys: [{ key: 'count', color: '#8b5cf6', name: shellWords.t('autoSetup.tfIdfWeight'), type: 'bar' }] }
          }
      ],
      insights: [
        `Analyzed ${transactions.length} records and fingerprinted the business as "${result.industry}".`,
        `Top distinguishing tokens: ${result.topTerms.join(', ')}`,
        'We can automatically construct the optimal chart of accounts for this industry before the user even reaches the dashboard.'
      ]
    };
  }
};
