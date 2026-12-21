/**
 * The AI gateway (strategic review, PLAN §9): every model call made for an AI task passes through
 * here. It (1) lets through only the payload fields the task declares, so nothing else in a request
 * reaches the model provider; (2) records each call — task, model, tokens, measured time, and the
 * cost from the dated price table (src/lib/ai/modelPricing.ts; an unpriced model is recorded as
 * unknown, never guessed) — so every AI result can be traced to what produced it.
 */
import { callCostCents } from '../../lib/ai/modelPricing';
import { retryWithBackoff, type RetryOptions } from '../utils/retryWithBackoff';

/** The fields each AI task may send to the model (read from AIBackendService's cases). */
export const AI_TASK_FIELDS: Record<string, readonly string[]> = {
  'strategic-analysis': ['mode', 'data'],
  'generate-forecast': ['transactions', 'horizon'],
  'map-transactions': ['transactions', 'accounts', 'context'],
  'analyze-trends': ['transactions', 'context'],
  'parse-query': ['query', 'context'],
  'parse-magic-entry': ['input', 'accounts', 'categories', 'patternContext'],
  'parse-receipt': ['base64Data', 'mimeType', 'context', 'fallbackCurrency'],
  'read-document': ['base64Data', 'mimeType', 'fallbackCurrency'],
  'parse-statement': ['content', 'mimeType', 'context'],
  'parse-personal-tax-profile': ['message'],
  'build-auto-rule': ['sentence', 'accounts', 'categories', 'projects'],
  'chat': ['query', 'ledgerSummary'],
  'parse-business-blueprint': ['description'],
};

/** Only the task's declared fields; an unknown task gets none. */
export function allowedPayload(task: string, payload: Record<string, unknown>): Record<string, unknown> {
  const fields = AI_TASK_FIELDS[task] || [];
  return Object.fromEntries(Object.entries(payload).filter(([key]) => fields.includes(key)));
}

export interface AiCallTrace {
  model: string;
  /** The model the caller asked for (equal to `model` unless a client maps one name to another). */
  requestedModel?: string;
  /** Provider-reported model revision, when the provider returns one (e.g. an OpenAI `model` field). */
  providerRevision?: string;
  inputTokens: number;
  outputTokens: number;
  /** Input tokens the provider served from its prompt cache (part of inputTokens) */
  cachedInputTokens?: number;
  ms: number;
  /** True when required provider token counts are absent or invalid; numeric token fields then
   * contain only validated known counts and are not a complete usage total. */
  tokenUsageIncomplete?: true;
  /** US cents; absent when the model has no price row or usage is incomplete. */
  costCents?: number;
  /** Provider-reported cost in US cents, when available; separate from the rate-table estimate. */
  providerCostCents?: number;
  ok: boolean;
}

interface GenerateResult { providerCostCents?: unknown; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; cachedContentTokenCount?: number } }
interface ModelsLike { generateContent: (req: { model: string } & Record<string, unknown>) => Promise<unknown> }

/** The client with each generateContent call measured and recorded in `traces`. */
export function tracedClient<T extends object>(client: T | null, traces: AiCallTrace[], now: () => number = () => performance.now()): T | null {
  if (!client) return null;
  const inner = (client as unknown as { models: ModelsLike }).models;
  const models: ModelsLike = {
    async generateContent(req) {
      const started = now();
      try {
        const result = await inner.generateContent(req) as GenerateResult & { model?: unknown };
        const usage = result?.usageMetadata;
        const tokenCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
        const inputTokens = tokenCount(usage?.promptTokenCount) ? usage.promptTokenCount : 0;
        const outputTokens = tokenCount(usage?.candidatesTokenCount) ? usage.candidatesTokenCount : 0;
        const cache = usage?.cachedContentTokenCount;
        const cachedInputTokens = tokenCount(cache) ? cache : 0;
        const complete = tokenCount(usage?.promptTokenCount) && tokenCount(usage?.candidatesTokenCount) &&
          (cache === undefined || (tokenCount(cache) && cache <= inputTokens));
        const cost = complete ? callCostCents(req.model, new Date().toISOString().slice(0, 10), inputTokens, outputTokens, cachedInputTokens) : undefined;
        const reported = result?.providerCostCents;
        const providerCost = typeof reported === 'number' && Number.isFinite(reported) && reported >= 0 ? reported : undefined;
        const revision = typeof result?.model === 'string' && result.model ? result.model : undefined;
        traces.push({ model: req.model, requestedModel: req.model, ...(revision ? { providerRevision: revision } : {}),
          inputTokens, outputTokens, ...(cachedInputTokens && complete ? { cachedInputTokens } : {}),
          ...(!complete ? { tokenUsageIncomplete: true as const } : {}),
          ...(providerCost === undefined ? {} : { providerCostCents: providerCost }),
          ms: Math.round(now() - started), ...(cost === undefined ? {} : { costCents: cost }), ok: true });
        return result;
      } catch (err) {
        const reported = err && typeof err === 'object' && 'providerCostCents' in err ? err.providerCostCents : undefined;
        const providerCost = typeof reported === 'number' && Number.isFinite(reported) && reported >= 0 ? reported : undefined;
        traces.push({ model: req.model, requestedModel: req.model, inputTokens: 0, outputTokens: 0, tokenUsageIncomplete: true, ms: Math.round(now() - started), ok: false,
          ...(providerCost === undefined ? {} : { providerCostCents: providerCost }) });
        throw err;
      }
    },
  };
  return new Proxy(client, { get: (target, key) => (key === 'models' ? new Proxy(inner, { get: (m, k) => (k === 'generateContent' ? models.generateContent : Reflect.get(m, k)) }) : Reflect.get(target, key)) });
}

/**
 * F-27: the client with each generateContent call retried with backoff when the provider fails in passing (a dropped
 * connection, a timeout, 429 or 5xx). A model call only reads — it suggests, the server posts — so asking again is
 * safe. Wrap the TRACED client (`withModelRetry(tracedClient(...))`) so every attempt is recorded with its own time,
 * and a failed attempt has unknown provider cost unless the provider reports it. A refusal (400, 401, 403) is final. Not used by the assistant
 * turn, which already falls back from the simple model to the strong one (assistantTurn.ts) and must not repeat a
 * step after a proposal.
 */
export function withModelRetry<T extends object>(client: T | null, options: RetryOptions = {}): T | null {
  if (!client) return null;
  const inner = (client as unknown as { models: ModelsLike }).models;
  const generateContent: ModelsLike['generateContent'] = req =>
    retryWithBackoff((_attempt, signal) => {
      const config = req.config && typeof req.config === 'object' ? req.config as Record<string, unknown> : {};
      // Google Gen AI's per-request abortSignal cancels an in-flight HTTP request; the retry helper
      // also races the promise against this deadline so even a transport that ignores abort cannot hang.
      return inner.generateContent({ ...req, config: { ...config, abortSignal: signal } });
    }, { attempts: 3, baseDelayMs: 500, maxDelayMs: 4_000, budgetMs: 30_000, ...options });
  return new Proxy(client, { get: (target, key) => (key === 'models' ? new Proxy(inner, { get: (m, k) => (k === 'generateContent' ? generateContent : Reflect.get(m, k)) }) : Reflect.get(target, key)) });
}
