/**
 * SBX-2 Part 6: two models, chosen by a written rule, and the model that reads receipts.
 *
 * All three model names must be configured explicitly, be priced, and have a reachable provider.
 * Missing or invalid configuration never falls back to another provider.
 *
 * The rule, in order (the first that applies decides; `reason` is logged with the turn):
 * 1. `ambiguous`: the router found the request vague or holding several questions, or it is vague
 *    itself ("something", "looks off", "fix the books", "sort out", "clean up").
 * 2. `high-risk`: the request names a high-risk action (delete, void, write off, reverse, merge, refund,
 *    dispose, revalue, close a period, or a change to "all"/"every" record), or the command it reads as
 *    is marked `risk: 'high'` (the same flag that makes the person confirm it alone with two-step sign-in).
 * 3. `several-steps`: two or more actions in one request, words that chain steps ("then", "after
 *    that", "and also", "for each"), or analysis that needs several dependent reads and a judgement
 *    ("why", "should", "afford", "forecast", "compare", "versus", "trend", "summarise").
 * 4. `long`: over 300 characters.
 * 5. otherwise `simple`.
 * If the simple model fails (no answer, an error, the step limit) before drafting any step, the turn is retried once on the
 * strong model with reason `simple-model-failed`. A turn is never moved to a *cheaper* model, and a
 * plan limit refuses the turn instead (Part 7).
 *
 * Gemini is used only when explicitly configured; other models require their compatible endpoint.
 */
import type { AnyCommandDefinition } from '../commands/types';
import { priceOn } from '../../lib/ai/modelPricing';
import { findAssistantCommands } from './assistantCatalog';
import { openAiCompatibleClient } from './openAiCompatibleClient';
import type { ModelClient } from './assistantTurn';

export type ModelTier = 'simple' | 'strong';
export interface ModelChoice { tier: ModelTier; model: string; reason: string }

export const DEFAULT_ASSISTANT_MODELS = {
  simple: 'gpt-6-luna',
  strong: 'gpt-6.1-terra',
  ocr: 'gpt-6-luna',
} as const;

export const isGeminiModel = (model: string) => /^gemini-[a-z0-9.-]+$/.test(model);

/** A model the assistant may use: priced today, and reachable (Gemini, or another provider's endpoint is set). */
export function isApprovedModel(model: string, env: Record<string, string | undefined> = process.env, day = new Date().toISOString().slice(0, 10)): boolean {
  if (!/^(?:[a-z0-9][a-z0-9.-]*\/)?[a-z0-9][a-z0-9.-]*$/.test(model) || !priceOn(model, day)) return false;
  if (isGeminiModel(model)) return true;
  try {
    const url = new URL(env.ASSISTANT_MODEL_BASE_URL || '');
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch { return false; }
}

/**
 * Receipts can have a key of their own, and an address of their own, so their use and cost are controlled apart from Flo's.
 * Another address never gets the main key: without a key of its own it is called without one, and refuses.
 */
function receiptEnv(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const address = env.ASSISTANT_MODEL_OCR_BASE_URL?.trim(), key = env.ASSISTANT_MODEL_OCR_API_KEY?.trim();
  if (!address && !key) return env;
  return { ...env, ASSISTANT_MODEL_BASE_URL: address || env.ASSISTANT_MODEL_BASE_URL, ASSISTANT_MODEL_API_KEY: key || undefined };
}

/** Missing, invalid or unreachable model configuration is represented as unavailable, not a fallback. */
export function assistantModels(env: Record<string, string | undefined> = process.env, day = new Date().toISOString().slice(0, 10)) {
  const pick = (name: string | undefined, from = env) => {
    const model = name?.trim().toLowerCase();
    return model && isApprovedModel(model, from, day) ? model : '';
  };
  return {
    simple: pick(env.ASSISTANT_MODEL_SIMPLE),
    strong: pick(env.ASSISTANT_MODEL_STRONG),
    ocr: pick(env.ASSISTANT_MODEL_OCR, receiptEnv(env)),
  };
}

/** The model that proposes a new business's setup, and its thinking level. No model named: setup by AI is not offered. */
export function setupModel(env: Record<string, string | undefined> = process.env, day = new Date().toISOString().slice(0, 10)): { model: string; thinking?: string; seconds: number } | null {
  const model = env.ASSISTANT_MODEL_SETUP?.trim().toLowerCase();
  if (!model || !isApprovedModel(model, env, day)) return null;
  const thinking = env.ASSISTANT_MODEL_SETUP_THINKING?.trim().toLowerCase();
  // the server stops a request after 60 seconds (vercel.json `maxDuration`); more only helps once that is raised too
  const asked = Number(env.ASSISTANT_MODEL_SETUP_SECONDS);
  const seconds = Number.isInteger(asked) && asked >= 20 && asked <= 280 ? asked : 52;
  return { model, ...(thinking && /^[a-z]{2,10}$/.test(thinking) ? { thinking } : {}), seconds };
}

const HIGH_RISK = /\b(delete|deleting|remove|void|voiding|write ?offs?|writing off|written off|reverse|reversing|reversal|merge|merging|refund|dispose|disposal|revalue|close (the |a )?(period|month|year|books)|all|every|bulk)\b/i;
const ACTIONS = /\b(create|record|make|add|set ?up|move|write ?off|fix|delete|remove|send|pay|post|change|update|edit|cancel|void|refund|approve|reconcile|draft|apply|transfer|issue|merge|reverse|split)\b/gi;
const CHAIN = /\b(then|after that|afterwards|and also|for each|followed by)\b/i;
const VAGUE = /\b(something|anything|stuff|things?|looks? off|weird|wrong|fix (the|my) books|sort (it |things |this )?out|clean ?up|tidy)\b/i;
const ANALYSIS = /\b(why|should|afford|forecast|predict|compare|comparison|versus|vs|trend|summari[sz]e|summary|explain why|what if)\b/i;
const LONG = 300;

/**
 * Which model answers a turn the router sent to the model. `routerReason` is the router's own reason
 * (assistantRouter.ts); `commands` are the commands the person may draft (to read their risk flag).
 */
export function chooseModel(question: string, routerReason: string, commands: readonly AnyCommandDefinition[],
  models = assistantModels()): ModelChoice {
  // 26 Nov 2026 model test (docs/eval/LUNA-VS-TERRA-2026-11-26.md, 59 questions twice): the simple model matched
  // the strong one on vague, several-step and long questions at about 1/7.5 of the cost, and drafted complete
  // requests better. 29 Nov (owner): high-risk requests start simple too. In the runs the strong model made the
  // same bad risky drafts as the simple one (6 of 6) at about 3x the cost (104 questions: 47.6c vs 17.5c); what
  // protects the books is the approval step and the server's refusals (paid-invoice void, owing-customer delete,
  // merge without "same business"). The strong model stays the backup: a simple turn that fails, or whose
  // figures the books do not back, is retried once on it (assistantRouter.answerTurn). The reason is kept so the
  // metric still shows what kind of question it was.
  const simple = (reason: string): ModelChoice => ({ tier: 'simple', model: models.simple, reason });
  const text = question.trim().replace(/\s+/g, ' ');
  const [closest] = findAssistantCommands(commands, text, 1, { strict: true });
  const closestRisk = closest ? commands.find(command => command.name === closest.command)?.risk : undefined;
  if (HIGH_RISK.test(text) || closestRisk === 'high') return simple('high-risk');
  if (routerReason === 'vague' || routerReason === 'several-questions' || VAGUE.test(text)) return simple('ambiguous');
  if ((text.match(ACTIONS) ?? []).length >= 2 || CHAIN.test(text) || ANALYSIS.test(text)) return simple('several-steps');
  if (text.length > LONG) return simple('long');
  return simple('simple');
}

/**
 * One client for the turn: Gemini models go to Google, any other approved model to the configured
 * OpenAI-compatible endpoint. Null when a model the turn may need has no way to be reached.
 */
function clientForModels(gemini: ModelClient | null, env: Record<string, string | undefined>, permitted: string[], required: string[], timeoutMs?: number): ModelClient | null {
  if (required.some(model => !model)) return null;
  const needsGemini = required.some(isGeminiModel);
  if (needsGemini && !gemini) return null;
  const other = env.ASSISTANT_MODEL_BASE_URL ? openAiCompatibleClient({ baseUrl: env.ASSISTANT_MODEL_BASE_URL, apiKey: env.ASSISTANT_MODEL_API_KEY, timeoutMs }) : null;
  return { models: { generateContent: req => {
    const model = String(req.model);
    if (!model || !permitted.includes(model)) throw new Error('model is not configured');
    const target = isGeminiModel(model) ? gemini : other;
    if (!target) throw new Error('no client for this model');
    return target.models.generateContent(req);
  } } };
}

export function routedModelClient(gemini: ModelClient | null, env: Record<string, string | undefined> = process.env): ModelClient | null {
  const models = assistantModels(env);
  // a receipt model with its own key or address is reached only through `routedOcrModelClient`
  const ocr = receiptEnv(env) === env ? [models.ocr] : [];
  return clientForModels(gemini, env, [models.simple, models.strong, ...ocr], [models.simple, models.strong]);
}

/** OCR can use its configured model without requiring unrelated assistant models. This client is
 * restricted to that one priced, reachable model; it does not authorize or meter an OCR request. */
export function routedOcrModelClient(gemini: ModelClient | null, env: Record<string, string | undefined> = process.env): ModelClient | null {
  const { ocr } = assistantModels(env);
  return clientForModels(gemini, receiptEnv(env), [ocr], [ocr]);
}

/** A client restricted to the setup model. */
export function routedSetupModelClient(gemini: ModelClient | null, env: Record<string, string | undefined> = process.env): ModelClient | null {
  const chosen = setupModel(env), model = chosen?.model ?? '';
  return clientForModels(gemini, env, [model], [model], chosen ? chosen.seconds * 1000 : undefined);
}
