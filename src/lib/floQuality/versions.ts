/**
 * FLO-Q Phase 1: what produced an answer, recorded with it.
 *
 * A prompt's *static template* is hashed, never the assembled prompt (facts, history and tool results
 * differ per turn and would make every hash unique). Prompt, tool-schema, routing, verifier and policy
 * versions are pinned here so a later change is visible in the data; `src/tests/flo-quality-versions.test.ts`
 * fails when the artifact behind a pin changes without the pin moving, which is what keeps the pins honest.
 */
import { createHash } from 'node:crypto';
import appPackage from '../../../package.json' with { type: 'json' };
import { ASSISTANT_SYSTEM_PROMPT } from '../../../assistant/systemPrompt.generated';
import type { FloVersions } from './types';

/**
 * Bump when the model-facing tool declarations change (assistant/tools.json or the declaration shape in
 * assistantToolDefinitions.ts). The versions test prints the new hash and fails until this moves.
 */
export const FLO_TOOL_SCHEMA_VERSION = 'flo-tools-3';
/** SHA-256 of the sorted declaration names in assistant/tools.json; recorded so a silent change is visible. */
export const FLO_TOOL_SCHEMA_HASH = '7dbbfd69fe62012c8957d8112386533e74e9ed46c8787fba46d909ebf13f4bb6';

/** Bump when `routeQuestion` changes which path a question takes. */
export const FLO_ROUTING_VERSION = 'flo-routing-3';
/** Fingerprint of the router's decisions on the pinned question battery in flo-quality-versions.test.ts. */
export const FLO_ROUTING_HASH = '2573690cf220e3427c4a0514f51c421d6565645e0e825814927bb0b1adeb6d9c';

/** Bump when figure checking or the answer-claim scan changes. */
export const FLO_VERIFIER_VERSION = 'flo-verifier-2';
/** Bump when assistantFieldPolicy / the workspace disclosure policy changes. */
export const FLO_POLICY_VERSION = 'flo-policy-1';

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** The hash that identifies a prompt template; a changed template is a changed prompt version. */
export function promptTemplateHash(template: string = ASSISTANT_SYSTEM_PROMPT): string {
  return sha256Hex(template);
}

/** Derived from the template hash, so prompt version and template hash can never disagree. */
export function promptVersionFor(template: string = ASSISTANT_SYSTEM_PROMPT): string {
  return `flo-prompt-${promptTemplateHash(template).slice(0, 12)}`;
}

/** The commit the running server was built from, where the platform records one. */
export function deployedCommit(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.VERCEL_GIT_COMMIT_SHA || env.GIT_COMMIT || env.BUILD_COMMIT || env.SOURCE_VERSION;
  return typeof value === 'string' && /^[0-9a-f]{7,40}$/i.test(value.trim()) ? value.trim() : 'unknown';
}

/** Every version recorded on a turn. No prompt text, question or answer is included. */
export function floVersions(env: NodeJS.ProcessEnv = process.env, template: string = ASSISTANT_SYSTEM_PROMPT): FloVersions {
  return {
    appVersion: String(appPackage.version || '0.0.0'),
    gitCommit: deployedCommit(env),
    promptVersion: promptVersionFor(template),
    promptTemplateHash: promptTemplateHash(template),
    toolSchemaVersion: `${FLO_TOOL_SCHEMA_VERSION}:${FLO_TOOL_SCHEMA_HASH.slice(0, 8)}`,
    routingVersion: `${FLO_ROUTING_VERSION}:${FLO_ROUTING_HASH.slice(0, 8)}`,
    verifierVersion: FLO_VERIFIER_VERSION,
    policyVersion: FLO_POLICY_VERSION,
  };
}
