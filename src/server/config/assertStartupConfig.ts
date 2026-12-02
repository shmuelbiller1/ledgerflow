import { getInviteSecret } from '../../lib/inviteManager';

/**
 * F-29: the settings the server cannot run without, by name (never their values). In production a missing one
 * used to stop the process, which on Vercel shows a person only a crashed function; now the server starts, answers
 * every API call with SERVER_NOT_CONFIGURED naming what is missing, and the app shows that on a clear page.
 */
export function missingStartupSettings(env: NodeJS.ProcessEnv = process.env): string[] {
  const missing: string[] = [];
  try { getInviteSecret(); } catch { missing.push('INVITE_SECRET (or JWT_SECRET)'); }
  if (env.NODE_ENV === 'production') {
    // Stripe and the currency/tax APIs are optional: those features report "not set up" until added.
    for (const key of ['SESSION_SECRET', 'SYSTEM_SALT']) if (!env[key]) missing.push(key);
    // The Supabase Postgres connection string (the Vercel integration sets POSTGRES_URL).
    if (!env.DATABASE_URL && !env.POSTGRES_URL && !env.SUPABASE_DB_URL) missing.push('DATABASE_URL (or POSTGRES_URL)');
  }
  return missing;
}

export function assertStartupConfig(): void {
  const missing = missingStartupSettings();
  if (missing.length > 0) throw new Error(`[Startup Validator] Missing required environment variables at boot: ${missing.join(', ')}`);
}

/** What the running server is missing (set once at boot by loadServerEnv); empty when it is fully set up. */
let startupProblems: readonly string[] = [];
export function setStartupProblems(missing: readonly string[]): void { startupProblems = [...missing]; }
export function getStartupProblems(): readonly string[] { return startupProblems; }
