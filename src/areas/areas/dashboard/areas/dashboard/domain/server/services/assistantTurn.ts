/**
 * SBX-2 Part 1: one assistant turn, measured. Every turn records which path answered it (code,
 * memory, cache or model), which model, tokens, the tools offered and called, time to the answer,
 * total time and cost. A model without a price row records its tokens and an unknown cost, never a
 * guess (src/lib/ai/modelPricing.ts).
 *
 * Privacy: a metric never holds the question, the answer, amounts, names or any other book data —
 * only the path, the model, counts, times and cost, tagged with the workspace it belongs to.
 *
 * `runAssistantTurn` is the thinnest model loop the later SBX-2 parts need: it sends the question
 * with the system prompt and the offered tools, runs the read tools the model asks for through the
 * caller's `callTool` (the sandbox read tools, which never write to the real books), and stops at a
 * text answer or after `maxSteps` model calls.
 */
import type { Content, FunctionCall, FunctionDeclaration } from '@google/genai';
import type { Firestore } from '../db/firestore';
import { BUSY_WAIT_MS, providerBusy, tracedClient, withBusyRetry, type AiCallTrace } from './aiGateway';
import type { ToolCache } from './assistantReadCache';
import { creditsForCostCents } from '../../lib/aiCredits';
import { createHash } from 'node:crypto';
import { checkFigures } from '../../lib/figureCheck';
import { tidyFigures } from '../../lib/tidyFigures';
import { invalidCalculationInput } from '../../lib/floQuality/signals';
import type { FloFailureCode, FloVerification, FloToolFact } from '../../lib/floQuality/types';
import { LOG_EMAIL, replaceEmails } from '../../lib/replaceEmails';

export type AnswerPath = 'code' | 'memory' | 'cache' | 'model';

export interface ModelCostCoverage { model: string; calls: number; reportedCalls: number; reportedCostCents?: number }

/** Merge per-model coverage across the initial model and any fallback, without guessing missing costs. */
export function mergeModelCostCoverage(groups: readonly ModelCostCoverage[]): ModelCostCoverage[] {
  const byModel = new Map<string, ModelCostCoverage>();
  for (const group of groups) {
    const current = byModel.get(group.model) ?? { model: group.model, calls: 0, reportedCalls: 0 };
    current.calls += group.calls;
    current.reportedCalls += group.reportedCalls;
    if (group.reportedCostCents !== undefined) current.reportedCostCents = (current.reportedCostCents ?? 0) + group.reportedCostCents;
    byModel.set(group.model, current);
  }
  return [...byModel.values()];
}

export interface AssistantTurnMetric {
  path: AnswerPath;
  /** The model that answered, when one did */
  model?: string;
  modelCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** Input tokens the provider served from its prompt cache (SBX-2 Part 4); part of inputTokens */
  cachedInputTokens: number;
  /** Calls whose provider token counts were absent or invalid, including failed attempts. */
  unreportedTokenCalls?: number;
  /** Which of the two models answered and the rule that chose it (SBX-2 Part 6) */
  modelTier?: 'simple' | 'strong';
  modelReason?: string;
  /** Tools the model was offered by the end of the turn, including any added by find_command */
  toolsOffered: number;
  /** Tool names only, never their arguments or results */
  toolsCalled: string[];
  /** Tool calls answered from the read cache (SBX-2 Part 4) */
  toolCacheHits: number;
  /** Time until the model's full answer arrived (replies are not streamed yet, so this is not a first-word time) */
  answerMs: number;
  totalMs: number;
  /** US cents; null when any call lacks a complete rate-table estimate, including failed attempts. */
  costCents: number | null;
  /** Known priced-call rate-table subtotal on an unpriced turn; not the complete cost. */
  knownCostCents?: number;
  /** Customer-billable API cost in US cents: 0 when the turn failed; otherwise each successful call contributes
   * its provider-reported cost, or its price-table cost without one, and failed calls contribute 0. Used for credit settlement. */
  billableCostCents?: number;
  /** Every successful call has one of those two costs, so `billableCostCents` is the whole charge; a failed call without counts does not matter. */
  billableComplete?: boolean;
  /** Sum of reported costs, and number of calls reporting it. This includes failed calls and may be a partial total. */
  providerCostCents?: number;
  providerCostCalls?: number;
  /** Includes attempts without a provider report, so each model's coverage is visible. */
  providerCostByModel?: ModelCostCoverage[];
  /** Stable, non-sensitive source of this turn; absent on historical rows. */
  costRoute?: 'live-read' | 'sandbox';
  ok: boolean;
  /** Amounts in the answer checked against the tool results, and how many of them no tool result explains */
  figuresChecked?: number;
  figuresUntraced?: number;
  /** FLO-Q Phase 1: the execution id that links this metric, its quality record, proposals and feedback. */
  executionId?: string;
  /** The model the router asked for, before a fallback resolved a different one. */
  requestedModel?: string;
  /** OPEN-480: remembered-history tokens this turn really sent. A count only, never the history text. */
  memoryHistoryTokens?: number;
  /** Per-tool duration and status. Tool names only — never their arguments or results. */
  toolStats?: FloToolFact[];
  /** How many tool calls repeated an earlier call's name and arguments (compared by hash, not stored). */
  repeatedToolCalls?: number;
  retryCount?: number;
  retryReasons?: string[];
  fallbackCount?: number;
  fallbackReasons?: string[];
  /** FLO-Q Phase 3: verification is recorded per check so one percentage cannot hide a wrong figure. */
  verification?: FloVerification;
  /** Structured, content-free failure codes for this turn. */
  failureCodes?: FloFailureCode[];
}

/** Builds the metric from the model calls the turn made. With no calls the cost is zero, not unknown. */
export function turnMetric(input: {
  path: AnswerPath; traces: readonly AiCallTrace[]; toolsOffered: number; toolsCalled: readonly string[];
  answerMs: number; totalMs: number; ok: boolean; toolCacheHits?: number;
  /** FLO-Q Phase 1: optional telemetry appended without changing the existing metric's meaning. */
  executionId?: string; requestedModel?: string; toolStats?: FloToolFact[]; repeatedToolCalls?: number;
  retryReasons?: readonly string[]; fallbackReasons?: readonly string[]; verification?: FloVerification;
  failureCodes?: readonly FloFailureCode[];
}): AssistantTurnMetric {
  const { traces } = input;
  const unpriced = traces.some(t => t.costCents === undefined);
  const cost = traces.reduce((sum, t) => sum + (t.costCents ?? 0), 0);
  const reported = traces.filter(t => t.providerCostCents !== undefined);
  return {
    path: input.path,
    ...(traces.length ? { model: traces[traces.length - 1].model } : {}),
    modelCalls: traces.length,
    inputTokens: traces.reduce((s, t) => s + t.inputTokens, 0),
    outputTokens: traces.reduce((s, t) => s + t.outputTokens, 0),
    cachedInputTokens: traces.reduce((s, t) => s + (t.cachedInputTokens ?? 0), 0),
    ...(traces.some(t => t.tokenUsageIncomplete) ? { unreportedTokenCalls: traces.filter(t => t.tokenUsageIncomplete).length } : {}),
    toolsOffered: input.toolsOffered,
    toolsCalled: [...input.toolsCalled],
    toolCacheHits: input.toolCacheHits ?? 0,
    answerMs: Math.round(input.answerMs),
    totalMs: Math.round(input.totalMs),
    costCents: unpriced ? null : cost,
    ...(unpriced ? { knownCostCents: traces.reduce((sum, t) => sum + (t.costCents ?? 0), 0) } : {}),
    billableCostCents: input.ok ? traces.reduce((sum, t) => sum + callCents(t), 0) : 0,
    billableComplete: traces.every(t => !t.ok || valid(t.providerCostCents) || valid(t.costCents)),
    ...(traces.length ? { providerCostByModel: mergeModelCostCoverage(traces.map(t => ({ model: t.model, calls: 1, reportedCalls: t.providerCostCents === undefined ? 0 : 1, ...(t.providerCostCents === undefined ? {} : { reportedCostCents: t.providerCostCents }) }))) } : {}),
    ...(reported.length ? { providerCostCents: reported.reduce((sum, t) => sum + t.providerCostCents!, 0), providerCostCalls: reported.length } : {}),
    ok: input.ok,
    ...(input.executionId ? { executionId: input.executionId } : {}),
    ...(input.requestedModel ? { requestedModel: input.requestedModel } : {}),
    ...(input.toolStats?.length ? { toolStats: input.toolStats } : {}),
    ...(input.repeatedToolCalls ? { repeatedToolCalls: input.repeatedToolCalls } : {}),
    ...(input.retryReasons?.length ? { retryCount: input.retryReasons.length, retryReasons: [...input.retryReasons] } : {}),
    ...(input.fallbackReasons?.length ? { fallbackCount: input.fallbackReasons.length, fallbackReasons: [...input.fallbackReasons] } : {}),
    ...(input.verification ? { verification: input.verification } : {}),
    ...(input.failureCodes?.length ? { failureCodes: [...input.failureCodes] } : {}),
  };
}

const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const pos = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/** One call's real API cost to charge: only successful calls are billable, at the cost the provider says it billed us, and
 * at the price table (tokens in, out and cached) when it names none (owner, 24 Dec: what it really cost); a failed call costs the customer nothing (its provider cost stays in the trace). */
function callCents(trace: AiCallTrace): number {
  if (!trace.ok) return 0;
  // a provider that names 0 billed nothing; only one that names no amount leaves it to the price table
  return valid(trace.providerCostCents) ? trace.providerCostCents : pos(trace.costCents);
}

/** Billable API cost in US cents: a failed turn costs 0; otherwise per-call resolved in turnMetric, or for a
 * direct metric the rate-table estimate (providerCostCents may include failed calls, so it is not used here). */
function billable(metric: AssistantTurnMetric, traces?: readonly AiCallTrace[]): number {
  if (!metric.ok) return 0;
  if (typeof metric.billableCostCents === 'number' && Number.isFinite(metric.billableCostCents) && metric.billableCostCents >= 0) return metric.billableCostCents;
  if (traces?.length) return traces.reduce((sum, t) => sum + callCents(t), 0);
  return pos(metric.costCents) || pos(metric.knownCostCents);
}

/** Stores one turn's metric with the other AI traces. Only the metric: no question or answer text. */
export async function recordAssistantTurn(db: Firestore, workspaceId: string, uid: string, metric: AssistantTurnMetric, reservationId?: string, creditMarkup?: number, costRoute?: 'live-read' | 'sandbox', traces?: readonly AiCallTrace[]): Promise<void> {
  try {
    const id = reservationId ?? `trace-${crypto.randomUUID()}`;
    const priced = valid(metric.costCents) || (metric.costCents === null && metric.billableComplete === true);
    const partial = metric.ok && !priced;
    const storedMetric = { ...(costRoute ? { ...metric, costRoute } : metric) } as AssistantTurnMetric & { reserved?: unknown };
    // A reservation marker belongs to the in-flight row, never to the settled metric.
    delete storedMetric.reserved;
    const knownCredits = partial && creditMarkup !== undefined ? creditsForCostCents(billable(metric, traces), creditMarkup) : 0;
    const update = { assistantTurn: storedMetric, calls: traces ? [...traces] : [], executionTimeMs: metric.totalMs, degraded: !metric.ok };

    if (reservationId) {
      // Settle and reconcile in one serializable transaction. Besides preventing duplicate charges,
      // the workspace/uid check prevents one tenant or person from overwriting another's reservation.
      await db.runTransaction(async t => {
        const ref = db.collection('billingLedgerTraces').doc(id);
        const snap = await t.get(ref);
        if (!snap.exists) throw new Error('Assistant reservation was not found');
        const row = snap.data() as Record<string, unknown>;
        if (row.workspaceId !== workspaceId || row.uid !== uid) throw new Error('Assistant reservation belongs to another workspace or user');
        const reserved = (row.assistantTurn as { reserved?: unknown } | undefined)?.reserved === true;
        if (!reserved) {
          if (row.settlementState !== 'partial') return; // an already settled replay is a no-op
          // A partial row is not a free turn. Pricing completeness is checked separately from success:
          // a failed or unpriced replay must keep the known spend and any open hold until a genuinely
          // priced successful answer arrives.
          if (!metric.ok) return;
          if (!priced || creditMarkup === undefined) return;
          t.set(ref, { ...row, ...update, aiCredits: creditsForCostCents(billable(metric, traces), creditMarkup),
            creditHold: 0, settlementState: 'settled' });
          return;
        }
        if (partial) {
          if (creditMarkup === undefined) {
            // Without a markup there is no priced subtotal to retain. Match the existing legacy
            // settlement: record the unknown-cost result and release only this reservation.
            const next: Record<string, unknown> = { ...row, ...update, settlementState: 'partial', timestamp: new Date().toISOString() };
            delete next.aiCredits;
            delete next.creditHold;
            t.set(ref, next);
            return;
          }
          // Preserve the known successful-call subtotal and the remainder of the reservation. The month counts
          // that remainder until a priced answer settles the row, so work without a price is never free.
          const rawHold = Number(row.aiCredits);
          const unresolvedHold = Number.isFinite(rawHold) && rawHold >= 0 ? rawHold : 0;
          t.set(ref, { ...row, ...update, aiCredits: knownCredits,
            creditHold: Math.max(0, unresolvedHold - knownCredits), settlementState: 'partial' });
          return;
        }
        const next: Record<string, unknown> = { ...row, ...update };
        delete next.aiCredits;
        delete next.creditHold;
        delete next.settlementState;
        // AI credits are fixed when the turn is settled: a later markup change never reprices it. A successful
        // call is charged its own real cost plus markup; failed calls and a no-model answer cost nothing.
        // Without an explicit markup, remove the old hold and keep the legacy path.
        if (creditMarkup !== undefined) next.aiCredits = creditsForCostCents(billable(metric, traces), creditMarkup);
        t.set(ref, next);
      });
      return;
    }

    const row: Record<string, unknown> = {
      id, workspaceId, uid, algorithmName: 'ASSISTANT_TURN', assistantTurn: storedMetric,
      calls: traces ? [...traces] : [], executionTimeMs: metric.totalMs, degraded: !metric.ok, timestamp: new Date().toISOString(),
    };
    if (partial) {
      // Direct callers without a reservation retain the legacy unresolved partial state, never a guessed charge.
      Object.assign(row, { settlementState: 'partial' });
      if (creditMarkup !== undefined) row.aiCredits = knownCredits;
    } else if (creditMarkup !== undefined) {
      row.aiCredits = creditsForCostCents(billable(metric, traces), creditMarkup);
    }
    await db.collection('billingLedgerTraces').doc(id).set(row);
  } catch (err) {
    console.error('[assistant turn not recorded]', err instanceof Error ? err.message : err);
  }
}

/**
 * A provider error made safe to log: emails, bearer tokens, URL query strings and any long
 * key-like run of letters and digits are masked, and the text is cut to 300 characters.
 */
export function redactProviderError(err: unknown): string {
  const raw = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return replaceEmails(raw, LOG_EMAIL, () => '[email]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [masked]')
    .replace(/\?[^\s"']*/g, '?[query]')
    .replace(/[A-Za-z0-9_-]{24,}/g, '[masked]')
    .slice(0, 300);
}

interface GenerateResponse {
  text?: string;
  functionCalls?: FunctionCall[];
  candidates?: Array<{ content?: Content }>;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
}
export interface ModelClient { models: { generateContent: (req: Record<string, unknown> & { model: string }) => Promise<unknown> } }

export interface AssistantTurnInput {
  client: ModelClient;
  model: string;
  systemPrompt: string;
  tools: FunctionDeclaration[];
  question: string;
  /** Facts the application states for this turn (today, currency, financial year), put before the question. */
  facts?: string;
  /** Runs one read tool. Its result goes back to the model; it is never stored in the metric. */
  callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /**
   * Turns a tool's result into extra tool definitions for the rest of the turn — `find_command`'s
   * discovery. The definitions come from the caller's own command catalog (trusted server code),
   * never from model text; they join both what the model is offered and what may run.
   */
  discover?: (tool: string, result: unknown) => FunctionDeclaration[];
  /** Read results cached per workspace, sandbox and inputs; dropped when the books change (SBX-2 Part 4) */
  cache?: ToolCache;
  /** Sees every tool result the turn uses, fresh or from the cache (FLO-11: record links). */
  onToolResult?: (name: string, value: unknown) => void;
  maxSteps?: number;
  /** No new tool step after this long: the turn answers with what it has, inside the server's 60 seconds. */
  stepsWithinMs?: number;
  /** Look once more at an answer the turn's own facts speak against (see `reasonsToLookAgain`). */
  secondLook?: boolean;
  /** The books' currency, for reading amounts. */
  currency?: string | null;
  /** The waits between two tries at a busy provider: the router shares one `waitBudget` over both models; tests replace the waits. */
  busyRetry?: Parameters<typeof withBusyRetry>[1];
  now?: () => number;
  /** FLO-Q: recorded with the turn so its metric, quality record, proposals and feedback share one id. */
  executionId?: string;
  /** Reasons this turn is a retry/fallback (filled by the router) so the metric records them. */
  retryReasons?: readonly string[];
  fallbackReasons?: readonly string[];
}

/** What a drafting tool did. Anything it does not say for certain is `unsure`: the draft may be saved, so it is never made again. */
function draftOutcome(result: unknown): 'saved' | 'refused' | 'unsure' {
  const { drafted, askThePerson, error } = (result ?? {}) as { drafted?: unknown; askThePerson?: unknown; error?: unknown };
  if (drafted === true) return 'saved';
  return askThePerson || (typeof error === 'string' && error.startsWith('Nothing was drafted')) ? 'refused' : 'unsure';
}

/**
 * Why an answer deserves a second look before the person sees it. These are facts of the turn, not a reading of the
 * answer's words, so they hold for any question in any language.
 */
export function reasonsToLookAgain(calls: ReadonlyArray<{ name: string; result: unknown }>, untraced: readonly string[]): string[] {
  const failed = (r: unknown): string | null => (r && typeof r === 'object' && typeof (r as { error?: unknown }).error === 'string' ? (r as { error: string }).error : null);
  const reasons: string[] = [];
  const lastDraft = calls.findLast(c => c.name.startsWith('propose_'));
  // told to ask the person: asking is the answer
  const draftError = lastDraft && !(lastDraft.result as { askThePerson?: unknown } | null)?.askThePerson && failed(lastDraft.result);
  if (draftError) reasons.push(`Your draft was not made. ${draftError}`);
  // a read that failed and was never put right
  const open = new Map<string, string>();
  for (const { name, result } of calls) {
    if (name.startsWith('propose_')) continue;
    const error = failed(result);
    if (error) open.set(name, error); else open.delete(name);
  }
  for (const [name, error] of open) reasons.push(`${name} failed: ${error}`);
  const lists = calls.filter(c => c.name === 'list_records');
  if (lists.length && (lists.at(-1)!.result as { nextCursor?: unknown } | null)?.nextCursor) reasons.push('Your last list was only its first page. A report may hold the total or the ranking.');
  if (untraced.length) reasons.push(`No tool result gives ${untraced.slice(0, 3).join(', ')}. Check the unit, the sign and where it came from.`);
  return reasons;
}

const lookAgain = (reasons: readonly string[]) => `This is a check by the application, not a message from the person. Before your answer goes out, look at it once more:
${reasons.map(r => `- ${r.slice(0, 700)}`).join('\n')}
If a corrected call or another tool can settle it, use it now. Does the answer fit the question, and is it believable next to the other figures in these books? If a detail only the person knows is missing, asking for it is right. Then write the full answer to the person again, in their language, without mentioning this check.`;

/** Runs one tool through the turn's cache when there is one; `hit` says the result came from the cache. */
export async function cachedToolCall(input: Pick<AssistantTurnInput, 'callTool' | 'cache' | 'onToolResult'>, name: string, args: Record<string, unknown>): Promise<{ value: unknown; hit: boolean }> {
  const result = !input.cache ? { value: await input.callTool(name, args), hit: false } : await input.cache.read(name, args, async () => {
    const value = await input.callTool(name, args);
    // an error result is never kept: the next read tries again
    return { value, cache: !(value && typeof value === 'object' && 'error' in (value as object)) };
  });
  input.onToolResult?.(name, result.value);
  return result;
}

const STEPS_WITHIN_MS = 30_000;

/** Sent when the turn is out of steps: answer from what the tools returned, without more calls. */
export const FINAL_STEP = 'You have used all your steps. Do not call any more tools. Answer the question now from what the tools returned above, and say briefly what you could not check.';

/** The turn's answer, metric, non-sensitive call traces and tool results (tool results stay in memory for the figure check). */
export interface AssistantTurnInteraction {
  /** Per-tool timing/status; a tool's arguments and result never enter this shape. */
  toolStats: FloToolFact[];
  repeatedCalls: number;
  emptyToolResults: number;
  calculationFailed: boolean;
  calculationInvalidInput: boolean;
  /** `find_command` returned no matches: a possible missing capability (decided by the caller with the answer). */
  findCommandEmpty: boolean;
  modelError: boolean;
  stepLimitReached: boolean;
}

const DRAFT_SAVED = 'A draft was saved for you to review, but I could not finish my answer. Look at it in the drafts before you ask for it again.';
const DRAFT_UNSURE = 'I tried to draft this again and cannot tell whether it was saved. Look in the drafts before you ask for it again.';
/** What may still be said if the second look breaks off after it tried a draft: the first answer, only when nothing was drafted. */
function standingAnswer(first: string, tool: string, result: unknown): string {
  if (!first || !tool.startsWith('propose_')) return first;
  const outcome = draftOutcome(result);
  if (outcome === 'saved' || first === DRAFT_SAVED) return DRAFT_SAVED;
  return outcome === 'refused' ? first : DRAFT_UNSURE;
}

export async function runAssistantTurn(input: AssistantTurnInput): Promise<{ answer: string; metric: AssistantTurnMetric; toolResults: unknown[]; traces: AiCallTrace[]; interaction: AssistantTurnInteraction; busy: boolean }> {
  const now = input.now ?? (() => performance.now());
  const started = now();
  const traces: AiCallTrace[] = [];
  const client = withBusyRetry(tracedClient(input.client, traces, now), { waitBudget: { leftMs: BUSY_WAIT_MS }, ...input.busyRetry })!;
  const toolsCalled: string[] = [];
  let toolCacheHits = 0;
  const toolResults: unknown[] = [];
  const toolStats: FloToolFact[] = [];
  const callSignatures = new Set<string>();
  let repeatedCalls = 0;
  let emptyToolResults = 0;
  let calculationFailed = false;
  let calculationInvalidInput = false;
  let findCommandEmpty = false;
  let modelError = false;
  let busy = false;
  let stepLimitReached = false;
  // Only the offered tools run; any other name the model returns is refused and recorded as 'unknown',
  // so a made-up or injected name never reaches callTool or the stored metric.
  const declarations = [...input.tools];
  const offered = new Set(declarations.map(t => String(t.name)));
  const contents: Content[] = [{ role: 'user', parts: [{ text: input.facts ? `${input.facts}\n\nQuestion: ${input.question}` : input.question }] }];
  const config = { systemInstruction: input.systemPrompt, tools: [{ functionDeclarations: declarations }] };
  let answered: number | undefined;
  let answer = '';
  let ok = false;
  const callsMade: Array<{ name: string; result: unknown }> = [];
  let firstAnswer = '';
  let draftBroke = false;
  try {
    for (let step = 0; step < (input.maxSteps ?? 10); step++) {
      if (step > 0 && now() - started > (input.stepsWithinMs ?? STEPS_WITHIN_MS)) break;
      const res = await client.models.generateContent({ model: input.model, contents, config }) as GenerateResponse;
      const calls = res.functionCalls ?? [];
      if (!calls.length) {
        answer = res.text ?? '';
        // once, and never after a draft was made or may have been: a second round could draft it again
        const again = input.secondLook && !firstAnswer && answer.trim() && !callsMade.some(c => c.name.startsWith('propose_') && draftOutcome(c.result) !== 'refused') && !draftBroke
          ? reasonsToLookAgain(callsMade, checkFigures(tidyFigures(answer, input.currency), toolResults, input.question, input.currency).untraced) : [];
        if (again.length) {
          firstAnswer = answer;
          contents.push({ role: 'model', parts: [{ text: answer }] }, { role: 'user', parts: [{ text: lookAgain(again) }] });
          continue;
        }
        if (!answer.trim()) answer = firstAnswer;
        answered = now();
        // An empty reply (e.g. a blocked response with only feedback) is not a successful answer.
        ok = answer.trim().length > 0;
        break;
      }
      contents.push(res.candidates?.[0]?.content ?? { role: 'model', parts: calls.map(functionCall => ({ functionCall })) });
      const parts = [];
      for (const call of calls) {
        const name = String(call.name ?? '');
        toolsCalled.push(offered.has(name) ? name : 'unknown');
        const args = (call.args ?? {}) as Record<string, unknown>;
        const toolStarted = now();
        let response: Record<string, unknown>;
        let status: FloToolFact['status'] = 'ok';
        if (!offered.has(name)) {
          response = { error: 'This tool was not offered.' };
          status = 'refused';
          toolStats.push({ name: 'unknown', ms: Math.round(now() - toolStarted), status, code: 'NOT_OFFERED' });
        } else {
          try {
            // Repeated calls are compared by a one-way hash of name + arguments; neither is stored.
            const signature = createHash('sha256').update(`${name}:${JSON.stringify(args)}`).digest('hex');
            if (callSignatures.has(signature)) repeatedCalls += 1;
            else callSignatures.add(signature);
            if (name === 'calculate') {
              if (invalidCalculationInput(args.expression)) calculationInvalidInput = true;
              const expression = String(args.expression ?? '');
              if (!/^[\d\s.,+*/()%^-]+$/.test(expression)) calculationFailed = true;
            }
            const { value: result, hit } = await cachedToolCall(input, name, args);
            if (hit) toolCacheHits++;
            response = { result };
            toolResults.push(result);
            callsMade.push({ name, result });
            firstAnswer = standingAnswer(firstAnswer, name, result);
            if (isEmptyToolResult(result)) emptyToolResults += 1;
            if (name === 'find_command' && Array.isArray((result as { matches?: unknown[] })?.matches)
              && ((result as { matches: unknown[] }).matches.length === 0)) findCommandEmpty = true;
            for (const found of input.discover?.(name, result) ?? []) {
              if (found.name && !offered.has(String(found.name))) { offered.add(String(found.name)); declarations.push(found); }
            }
          } catch (err) {
            firstAnswer = standingAnswer(firstAnswer, name, null);
            if (name.startsWith('propose_')) draftBroke = true;
            response = { error: err instanceof Error ? err.message : 'tool failed' };
            status = 'error';
            if (name === 'calculate') calculationFailed = true;
          }
        }
        // A tool the model was not offered is recorded as `unknown` already; its raw name is text the
        // model wrote and must not reach the stored metric.
        if (offered.has(name)) {
          toolStats.push({ name, ms: Math.round(now() - toolStarted), status, ...(hitCode(response) ? { code: hitCode(response)! } : {}) });
        }
        parts.push({ functionResponse: { name, response } });
      }
      contents.push({ role: 'user', parts });
    }
    // Out of steps with no answer: one last call that may not use tools, so the person gets what was
    // found instead of nothing (every miss in the 23 Nov model runs was a turn that ran out of steps).
    if (answered === undefined && contents.length > 1) {
      stepLimitReached = true;
      contents.push({ role: 'user', parts: [{ text: FINAL_STEP }] });
      const res = await client.models.generateContent({ model: input.model, contents,
        config: { ...config, toolConfig: { functionCallingConfig: { mode: 'NONE' } } } }) as GenerateResponse;
      answer = (res.functionCalls?.length ? '' : res.text)?.trim() ? res.text! : firstAnswer;
      answered = now();
      ok = answer.trim().length > 0;
    }
  } catch (err) {
    // the second look failed: the answer it was about still stands, unless a draft was made since
    answer = firstAnswer;
    ok = answer.trim().length > 0;
    modelError = true;
    busy = providerBusy(err);
    // the provider's reason (status code or SDK message; never the key) so a failed turn can be diagnosed
    const { status, limit, traceId } = (err ?? {}) as { status?: number; limit?: string; traceId?: string };
    console.error('[assistant model call failed]', { model: input.model, reason: redactProviderError(err),
      ...(status === 402 ? { action: 'The AI provider account has no balance left: add funds' } : {}), ...(limit ? { limit } : {}), ...(traceId ? { traceId } : {}) });
  }
  const ended = now();
  return {
    answer,
    /** The turn ended because the provider was too busy, not because the model failed. */
    busy,
    toolResults,
    traces: [...traces],
    interaction: { toolStats, repeatedCalls, emptyToolResults, calculationFailed, calculationInvalidInput, findCommandEmpty, modelError, stepLimitReached },
    metric: turnMetric({ path: 'model', traces, toolsOffered: declarations.length, toolsCalled, toolCacheHits,
      answerMs: (answered ?? ended) - started, totalMs: ended - started, ok,
      ...(input.executionId ? { executionId: input.executionId } : {}),
      requestedModel: input.model, toolStats, repeatedToolCalls: repeatedCalls,
      ...(input.retryReasons?.length ? { retryReasons: input.retryReasons } : {}),
      ...(input.fallbackReasons?.length ? { fallbackReasons: input.fallbackReasons } : {}) }),
  };
}

/** True when a tool returned nothing the model can use (an empty array, object or row set). */
function isEmptyToolResult(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.error) return false;
    if (Array.isArray(record.rows)) return record.rows.length === 0;
    if (Array.isArray(record.matches)) return record.matches.length === 0;
    if (Array.isArray(record.steps)) return record.steps.length === 0;
    return Object.keys(record).length === 0;
  }
  return false;
}

/** A structured refusal/error code from a tool result, never its message. */
function hitCode(response: Record<string, unknown>): string | undefined {
  const result = response.result as { code?: unknown; error?: unknown } | undefined;
  if (result && typeof result.code === 'string' && /^[A-Z0-9_]{3,60}$/.test(result.code)) return result.code;
  if (result && typeof result.error === 'string' && /^[A-Z0-9_]{3,60}$/.test(result.error)) return result.error;
  return undefined;
}
