/** Rollout switch: AUTHZ_MODE_<AREA> = off, warn, shadow or enforce, starting in shadow. */
export type AuthzMode = 'off' | 'warn' | 'shadow' | 'enforce';

export const AUTHZ_AREAS = ['COMMANDS', 'ROUTES', 'DELEGATED', 'ADMIN', 'BROWSER'] as const;

export function authzModeKey(area: string): string {
  return `AUTHZ_MODE_${area.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`;
}

export function authzMode(area: string, env: NodeJS.ProcessEnv = process.env): AuthzMode {
  const key = authzModeKey(area);
  const raw = env[key]?.trim().toLowerCase();
  if (!raw) return 'shadow';
  if (raw === 'off' || raw === 'warn' || raw === 'shadow' || raw === 'enforce') return raw;
  throw new Error(`${key} must be "off", "warn", "shadow" or "enforce"`);
}

export function isEnforcing(area: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return authzMode(area, env) === 'enforce';
}
