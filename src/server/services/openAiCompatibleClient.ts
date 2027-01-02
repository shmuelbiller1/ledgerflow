/**
 * SBX-2: lets the assistant loop (assistantTurn.ts, written against the Gemini request shape) call
 * an OpenAI-compatible Chat Completions endpoint such as the Arena API. It translates one
 * `generateContent` request into `/chat/completions` and the reply back, including tool calls and
 * token usage, so the same measured loop runs on either provider.
 *
 * The API key is not handled here: the session's network proxy adds `Authorization: Bearer` for the
 * configured host, so `apiKey` is only a placeholder the endpoint never sees from this code.
 */
import { EXTERNAL_TIMEOUT_MS } from '../utils/externalTimeouts';
import { guardEffectsHttp } from '../../areas/platform/server';
import type { Content, FunctionDeclaration } from '@google/genai';
import type { ModelClient } from './assistantTurn';

type ChatPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ChatPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> }
  | { role: 'tool'; tool_call_id: string; content: string };

interface ChatReply {
  /** The model the provider actually served; it can differ from the requested name. */
  model?: string;
  choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> } }>;
  usage?: { cost?: unknown; prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
}

/** Gemini `contents` → OpenAI `messages`. Tool call ids are made from position, which is stable within a turn. */
export function toChatMessages(systemPrompt: string, contents: Content[]): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: 'system', content: systemPrompt }];
  let callNo = 0;
  const pending: string[] = [];
  for (const content of contents) {
    const parts = content.parts ?? [];
    const calls = parts.filter(p => p.functionCall);
    const responses = parts.filter(p => p.functionResponse);
    if (content.role === 'model' && calls.length) {
      messages.push({ role: 'assistant', content: null, tool_calls: calls.map(p => {
        const id = `call_${callNo++}`;
        pending.push(id);
        return { id, type: 'function' as const, function: { name: String(p.functionCall!.name), arguments: JSON.stringify(p.functionCall!.args ?? {}) } };
      }) });
    } else if (responses.length) {
      for (const p of responses) messages.push({ role: 'tool', tool_call_id: pending.shift() ?? `call_${callNo++}`, content: JSON.stringify(p.functionResponse!.response ?? {}) });
    } else if (content.role !== 'model' && parts.some(p => p.inlineData)) {
      // an image (receipt reading): sent as a data URL part beside the text, never dropped
      messages.push({ role: 'user', content: parts.flatMap((p): ChatPart[] => {
        if (p.inlineData?.data) return [{ type: 'image_url', image_url: { url: `data:${p.inlineData.mimeType ?? 'application/octet-stream'};base64,${p.inlineData.data}` } }];
        return p.text ? [{ type: 'text', text: p.text }] : [];
      }) });
    } else {
      messages.push({ role: content.role === 'model' ? 'assistant' : 'user', content: parts.map(p => p.text ?? '').join('') } as ChatMessage);
    }
  }
  return messages;
}

export function toChatTools(declarations: FunctionDeclaration[]) {
  return declarations.map(d => ({ type: 'function' as const, function: {
    name: d.name, description: d.description ?? '',
    parameters: (d as { parametersJsonSchema?: unknown }).parametersJsonSchema ?? d.parameters ?? { type: 'object', properties: {} },
  } }));
}

/**
 * The JSON schema as OpenAI-style structured output accepts it: every object says `additionalProperties:
 * false` and lists every property as required, and a property that was optional may be null instead.
 * Gemini takes the schema as written; OpenAI (and Arena, which serves the same models) refuses the whole
 * request with 400 invalid_json_schema, so no receipt could be read there (found 27 Nov 2026).
 */
export function closedSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(closedSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) out[k] = k === 'properties' ? v : closedSchema(v);
  if (src.type === 'object' && src.properties && typeof src.properties === 'object') {
    const required = new Set(Array.isArray(src.required) ? src.required as string[] : []);
    const properties: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(src.properties as Record<string, unknown>)) {
      const closed = closedSchema(value) as Record<string, unknown>;
      // an optional field stays optional by being allowed to be null
      properties[key] = required.has(key) || typeof closed.type !== 'string' ? closed : { ...closed, type: [closed.type, 'null'] };
    }
    out.properties = properties;
    out.required = Object.keys(properties);
    out.additionalProperties = false;
  }
  return out;
}

/** usage.cost is USD; absence, strings, negative or non-finite values are never inferred. */
function reportedCostCents(usd: unknown): number | undefined {
  return typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 && Number.isFinite(usd * 100) ? usd * 100 : undefined;
}

/** A refused model call: its status, and what the provider said about waiting. Never its body, which can hold prompts. */
export type ModelEndpointError = Error & { providerCostCents?: number; status?: number; retryAfterMs?: number; limit?: string; traceId?: string };
/** A header value that is safe to log: a short code or id, nothing else. */
const shortHeader = (value: string | null | undefined) => (value && /^[\w.-]{1,80}$/.test(value) ? value : undefined);

export function openAiCompatibleClient(options: { baseUrl: string; apiKey?: string; fetchImpl?: typeof fetch; timeoutMs?: number }): ModelClient {
  const doFetch = guardEffectsHttp(options.fetchImpl ?? fetch);
  return { models: { async generateContent(req) {
    const config = (req.config ?? {}) as { systemInstruction?: string; maxOutputTokens?: number; reasoningEffort?: string; tools?: Array<{ functionDeclarations?: FunctionDeclaration[] }>; responseMimeType?: string; responseJsonSchema?: unknown; abortSignal?: AbortSignal; toolConfig?: { functionCallingConfig?: { mode?: string } } };
    const declarations = (config.tools ?? []).flatMap(t => t.functionDeclarations ?? []);
    const body = {
      model: req.model,
      messages: toChatMessages(String(config.systemInstruction ?? ''), (req.contents ?? []) as Content[]),
      ...(declarations.length ? { tools: toChatTools(declarations) } : {}),
      // an answer without a limit makes the provider set money aside for the longest one
      ...(config.maxOutputTokens ? { max_completion_tokens: config.maxOutputTokens } : {}),
      ...(config.reasoningEffort ? { reasoning_effort: config.reasoningEffort } : {}),
      // Gemini's "no function calls" setting: the tools stay (the history refers to them), none may be called
      ...(declarations.length && config.toolConfig?.functionCallingConfig?.mode === 'NONE' ? { tool_choice: 'none' } : {}),
      // a JSON reply was asked for (receipt reading): the schema when given, else JSON mode
      ...(config.responseMimeType === 'application/json'
        ? { response_format: config.responseJsonSchema ? { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema: closedSchema(config.responseJsonSchema) } } : { type: 'json_object' } }
        : {}),
    };
    const res = await doFetch(`${options.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.apiKey ?? 'injected-by-proxy'}` },
      body: JSON.stringify(body),
      // Keep both deadlines: the retry budget must cancel the actual HTTP call, while the
      // transport timeout still bounds direct callers that have no retry budget.
      signal: config.abortSignal
        ? AbortSignal.any([config.abortSignal, AbortSignal.timeout(options.timeoutMs ?? EXTERNAL_TIMEOUT_MS.ai)])
        : AbortSignal.timeout(options.timeoutMs ?? EXTERNAL_TIMEOUT_MS.ai),
    });
    if (!res.ok) {
      // Some providers attach usage to an unsuccessful response. Only retain the validated cost;
      // never propagate their error body, which can contain prompts or account information.
      const error = new Error(`Model endpoint answered ${res.status}`) as ModelEndpointError;
      error.status = res.status;
      // how long the provider asks to wait (seconds or a date), which limit was hit, and the id its support asks for
      const wait = res.headers?.get('retry-after');
      if (wait) error.retryAfterMs = Math.max(0, /^\d+(\.\d+)?$/.test(wait.trim()) ? Number(wait) * 1000 : Date.parse(wait) - Date.now()) || undefined;
      error.limit = shortHeader(res.headers?.get('x-arena-rate-limit-dimension'));
      error.traceId = shortHeader(res.headers?.get('x-arena-trace-id'));
      try {
        const body = await res.json() as ChatReply;
        const cost = reportedCostCents(body.usage?.cost);
        if (cost !== undefined) error.providerCostCents = cost;
      } catch { /* Missing or malformed usage remains unknown. */ }
      throw error;
    }
    const reply = await res.json() as ChatReply;
    const message = reply.choices?.[0]?.message ?? {};
    const toolCalls = message.tool_calls ?? [];
    const functionCalls = toolCalls.map(c => {
      let args: Record<string, unknown>;
      try { args = JSON.parse(c.function.arguments || '{}'); } catch { args = {}; }
      return { name: c.function.name, args };
    });
    // This endpoint reports usage.cost in USD. Do not infer a cost when it is missing or invalid.
    const usd = reply.usage?.cost;
    const providerCostCents = reportedCostCents(usd);
    return {
      ...(providerCostCents === undefined ? {} : { providerCostCents }),
      // The revision the provider actually served (it can differ from the requested name). The gateway
      // records it as `providerRevision`; without it every stored turn lost the resolved model name.
      ...(typeof reply.model === 'string' && reply.model ? { model: reply.model } : {}),
      text: message.content ?? '',
      ...(functionCalls.length ? { functionCalls, candidates: [{ content: { role: 'model', parts: functionCalls.map(functionCall => ({ functionCall })) } }] } : {}),
      // Preserve absent token fields: the gateway must not turn missing usage into a zero-cost call.
      usageMetadata: { promptTokenCount: reply.usage?.prompt_tokens, candidatesTokenCount: reply.usage?.completion_tokens,
        cachedContentTokenCount: reply.usage?.prompt_tokens_details?.cached_tokens },
    };
  } } };
}
