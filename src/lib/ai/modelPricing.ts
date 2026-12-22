export interface ModelPrice {
  model: string;
  validFrom: string;
  validTo?: string;
  inputUsdPerMillion: number;
  outputUsdPerMillion: number;
  cachedInputUsdPerMillion?: number;
  source: string;
}

const GOOGLE = 'https://ai.google.dev/gemini-api/docs/pricing';
const GOOGLE_2026 = 'https://aistudio.google.com/docs/pricing';
const ZAI = 'https://docs.z.ai/guides/overview/pricing';
const OPENAI = 'https://openai.com/api/pricing/';

export const MODEL_PRICES: ModelPrice[] = [
  { model: 'gpt-6-luna', validFrom: '2026-11-23', inputUsdPerMillion: 0.1, outputUsdPerMillion: 0.5, cachedInputUsdPerMillion: 0.01, source: OPENAI },
  { model: 'gpt-6.1-terra', validFrom: '2026-11-23', inputUsdPerMillion: 1, outputUsdPerMillion: 5, cachedInputUsdPerMillion: 0.05, source: OPENAI },
  { model: 'gemini-2.5-flash', validFrom: '2025-06-17', inputUsdPerMillion: 0.3, outputUsdPerMillion: 2.5, source: GOOGLE },
  { model: 'gemini-3.5-flash-lite', validFrom: '2026-11-22', inputUsdPerMillion: 0.3, outputUsdPerMillion: 2.5, cachedInputUsdPerMillion: 0.03, source: GOOGLE_2026 },
  { model: 'gemini-3.8-flash', validFrom: '2026-11-22', validTo: '2026-12-31', inputUsdPerMillion: 0.75, outputUsdPerMillion: 3.75, cachedInputUsdPerMillion: 0.075, source: GOOGLE_2026 },
  { model: 'gemini-3.8-flash', validFrom: '2027-01-01', inputUsdPerMillion: 1.5, outputUsdPerMillion: 7.5, cachedInputUsdPerMillion: 0.15, source: GOOGLE_2026 },
  { model: 'glm-5.3-flash', validFrom: '2026-11-22', inputUsdPerMillion: 0.15, outputUsdPerMillion: 0.5, cachedInputUsdPerMillion: 0.03, source: ZAI },
  { model: 'glm-5.3-flashx', validFrom: '2026-11-22', inputUsdPerMillion: 0.37, outputUsdPerMillion: 1.25, cachedInputUsdPerMillion: 0.075, source: ZAI },
  { model: 'glm-5.3', validFrom: '2026-11-22', inputUsdPerMillion: 1.4, outputUsdPerMillion: 4.4, cachedInputUsdPerMillion: 0.26, source: ZAI },
  { model: 'glm-4.6v', validFrom: '2026-11-22', inputUsdPerMillion: 0.3, outputUsdPerMillion: 0.9, cachedInputUsdPerMillion: 0.05, source: ZAI },
  { model: 'glm-ocr', validFrom: '2026-11-22', inputUsdPerMillion: 0.03, outputUsdPerMillion: 0.03, source: ZAI },
];

export function priceOn(model: string, date: string): ModelPrice | undefined {
  return MODEL_PRICES.find(p => p.model === model && p.validFrom <= date && (!p.validTo || date <= p.validTo));
}

export function callCostCents(model: string, date: string, inputTokens: number, outputTokens: number, cachedInputTokens = 0): number | undefined {
  const price = priceOn(model, date);
  if (!price) return undefined;
  const cached = price.cachedInputUsdPerMillion === undefined ? 0 : Math.min(Math.max(cachedInputTokens, 0), inputTokens);
  const fresh = inputTokens - cached;
  // currency-fixed: USD (model providers price in US dollars)
  return (fresh * price.inputUsdPerMillion + cached * (price.cachedInputUsdPerMillion ?? 0) + outputTokens * price.outputUsdPerMillion) * 100 / 1_000_000;
}
