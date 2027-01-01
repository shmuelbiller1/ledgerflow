import type express from 'express';
import type { DecodedIdToken } from './supabaseAuth';

/**
 * The caller on an authenticated request: a person (Supabase sign-in, supabaseAuth.ts) or an API
 * key (apiAuthenticate in server.ts, which also sets the key's workspace).
 */
export interface RequestUser extends Partial<Omit<DecodedIdToken, 'uid'>> {
  uid: string;
  email?: string;
  admin?: boolean;
  role?: string;
  platformAdminDirectoryChecked?: boolean;
  displayName?: string;
  /** API key callers: the workspace the key belongs to. */
  developerWorkspaceId?: string;
  apiKeyName?: string;
  usedApiKeyId?: string;
  /** Assistant-token callers (auth/assistantToken.ts): the one sandbox the token may act in. */
  assistantSandboxId?: string;
  /** External-assistant grant callers (auth/agentGrant.ts): the live grant and its token version. */
  agentGrantId?: string;
  agentGrantVersion?: number;
  /** the owner signed in with two steps when they connected this app, so it may work in books that require two steps */
  agentTwoStep?: boolean;
}

/** Whether this caller may work in books that require two-step sign-in: a person with two steps now, or an app connected with two steps. */
export function meetsTwoStep(workspace: Record<string, unknown>, user: Pick<RequestUser, 'agentTwoStep'> & { aal?: unknown }): boolean {
  return workspace.requireTwoStep !== true || user.aal === 'aal2' || user.agentTwoStep === true;
}

/** The person whose books a connected app works in, for the steps the server takes in their name (opening their list of drafts, recording what the owner allowed). */
export function personBehindGrant(grant: { personId: string; personEmail?: string; twoStep?: boolean }): express.Request {
  const user: RequestUser = { uid: grant.personId, ...(grant.personEmail ? { email: grant.personEmail } : {}), admin: false, agentTwoStep: grant.twoStep === true };
  return { user, headers: {} } as unknown as express.Request;
}

export type UserRequest = express.Request & { user: RequestUser };

export function requestUser(req: express.Request): RequestUser {
  return (req as UserRequest).user;
}

/** The message of anything thrown. */
export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Strip newline characters that could be used for log injection (CRLF) before writing a value to a log. */
export function sanitizeForLog(value: string): string {
  return value.replace(/[\r\n\u2028\u2029]/g, '');
}

/** An error that carries the HTTP status to answer with (read as `status` or `statusCode`). */
export class HttpError extends Error {
  readonly status: number;
  readonly statusCode: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.statusCode = status;
  }
}
