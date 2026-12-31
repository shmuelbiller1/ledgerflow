import { AgentGrantRefused } from '../auth/agentGrant';

export interface NormalizedAgentError {
  status: number;
  code: string;
  message: string;
  details?: unknown;
  retryable: boolean;
  retryAfter?: number;
}

/** One mapping for HTTP, MCP tool errors and the settings panel's error copy. */
export function normalizeAgentError(error: unknown): NormalizedAgentError {
  const refusal = error as { status?: unknown; statusCode?: unknown; code?: unknown; message?: unknown; details?: unknown; retryable?: unknown; retryAfter?: unknown };
  const statusValue = refusal?.status ?? refusal?.statusCode;
  if (error instanceof AgentGrantRefused) {
    return {
      status: error.status, code: error.code, message: error.message, details: error.details,
      retryable: error.retryable, ...(error.retryAfter ? { retryAfter: error.retryAfter } : {}),
    };
  }
  if (typeof statusValue === 'number' && statusValue >= 400 && statusValue < 600 && typeof refusal?.message === 'string') {
    const code = typeof refusal.code === 'string' && refusal.code ? refusal.code : (statusValue === 403 ? 'FORBIDDEN' : statusValue === 404 ? 'NOT_FOUND' : statusValue === 401 ? 'AGENT_CREDENTIAL_REQUIRED' : 'INVALID_INPUT');
    return {
      status: statusValue, code, message: refusal.message,
      ...(refusal.details !== undefined ? { details: refusal.details } : {}),
      retryable: statusValue >= 500 || statusValue === 429,
    };
  }
  // Do not reveal internals on an unexpected failure; the server log keeps the detail.
  return { status: 500, code: 'INTERNAL_ERROR', message: 'The request could not be completed', retryable: true, details: undefined };
}

export function errorEnvelope(error: NormalizedAgentError, correlationId: string) {
  return {
    status: 'error' as const,
    code: error.code,
    message: error.message,
    retryable: error.retryable,
    correlationId,
    ...(error.details !== undefined ? { details: error.details } : {}),
  };
}
