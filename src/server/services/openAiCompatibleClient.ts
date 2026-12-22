import { EXTERNAL_TIMEOUT_MS } from '../utils/externalTimeouts';
import type { Content, FunctionDeclaration } from '@google/genai';
import type { ModelClient } from './assistantTurn';

type ChatPart = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ChatPart[] }
  | { role: 'assistant'; content: string | null; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }> }
  | { role: 'tool'; tool_call_id: string; content: string };

interface ChatReply {
  model?: string;
  choices?: Array<{ message?: { content?: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> } }>;
  usage?: { cost?: unknown; prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } };
}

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
      properties[key] = required.has(key) || typeof closed.type !== 'string' ? closed : { ...closed, type: [closed.type, 'null'] };
    }
    out.properties = properties;
    out.required = Object.keys(properties);
    out.additionalProperties = false;
  }
  return out;
}

function reportedCostCents(usd: unknown): number | undefined {
  return typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 && Number.isFinite(usd * 100) ? usd * 100 : undefined;
}

export function openAiCompatibleClient(options: { baseUrl: string; apiKey?: string; fetchImpl?: typeof fetch; timeoutMs?: number }): ModelClient {
  const doFetch = options.fetchImpl ?? fetch;
  return { models: { async generateContent(req) {
    const config = (req.config ?? {}) as { systemInstruction?: string; tools?: Array<{ functionDeclarations?: FunctionDeclaration[] }>; responseMimeType?: string; responseJsonSchema?: unknown; abortSignal?: AbortSignal; toolConfig?: { functionCallingConfig?: { mode?: string } } };
    const declarations = (config.tools ?? []).flatMap(t => t.functionDeclarations ?? []);
    const body = {
      model: req.model,
      messages: toChatMessages(String(config.systemInstruction ?? ''), (req.contents ?? []) as Content[]),
      ...(declarations.length ? { tools: toChatTools(declarations) } : {}),
      ...(declarations.length && config.toolConfig?.functionCallingConfig?.mode === 'NONE' ? { tool_choice: 'none' } : {}),
      ...(config.responseMimeType === 'application/json'
        ? { response_format: config.responseJsonSchema ? { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema: closedSchema(config.responseJsonSchema) } } : { type: 'json_object' } }
        : {}),
    };
    const res = await doFetch(`${options.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.apiKey ?? 'injected-by-proxy'}` },
      body: JSON.stringify(body),
      signal: config.abortSignal
        ? AbortSignal.any([config.abortSignal, AbortSignal.timeout(options.timeoutMs ?? EXTERNAL_TIMEOUT_MS.ai)])
        : AbortSignal.timeout(options.timeoutMs ?? EXTERNAL_TIMEOUT_MS.ai),
    });
    if (!res.ok) {
      const error = new Error(`Model endpoint answered ${res.status}`) as Error & { providerCostCents?: number };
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
    const usd = reply.usage?.cost;
    const providerCostCents = reportedCostCents(usd);
    return {
      ...(providerCostCents === undefined ? {} : { providerCostCents }),
      ...(typeof reply.model === 'string' && reply.model ? { model: reply.model } : {}),
      text: message.content ?? '',
      ...(functionCalls.length ? { functionCalls, candidates: [{ content: { role: 'model', parts: functionCalls.map(functionCall => ({ functionCall })) } }] } : {}),
      usageMetadata: { promptTokenCount: reply.usage?.prompt_tokens, candidatesTokenCount: reply.usage?.completion_tokens,
        cachedContentTokenCount: reply.usage?.prompt_tokens_details?.cached_tokens },
    };
  } } };
}
