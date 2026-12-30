import { inviteSecretFromEnv } from '../../lib/inviteManager';

/**
 * F-29: the settings the server cannot run without, by name (never their values). In production a missing one
 * used to stop the process, which on Vercel shows a person only a crashed function; now the server starts, answers
 * every API call with SERVER_NOT_CONFIGURED naming what is missing, and the app shows that on a clear page.
 */
export function missingStartupSettings(env: NodeJS.ProcessEnv = process.env): string[] {
  const missing: string[] = [];
  if (!inviteSecretFromEnv(env)) missing.push('INVITE_SECRET (or JWT_SECRET)');
  if (env.NODE_ENV === 'production') {
    // Stripe and the currency/tax APIs are optional: those features report "not set up" until added.
    for (const key of ['SESSION_SECRET', 'SYSTEM_SALT']) if (!env[key]) missing.push(key);
    // The Supabase Postgres connection string (the Vercel integration sets POSTGRES_URL).
    if (!env.DATABASE_URL && !env.POSTGRES_URL && !env.SUPABASE_DB_URL) missing.push('DATABASE_URL (or POSTGRES_URL)');
  }
  return missing;
}

/** SEC-18: escape hatch for local development and tests only. It is ignored in production. */
export const INSECURE_STARTUP_FLAG = 'LF_ALLOW_INSECURE_STARTUP_SECRETS';
export const MIN_SIGNING_SECRET_BYTES = 32;

/** Values that shipped in the repo or docs as examples or defaults; never valid to start with. */
export const KNOWN_PLACEHOLDER_SECRETS: readonly string[] = [
  'dev_session_secret_32bytes_long_123456789',
  'dev_session_secret_32bytes_long',
  'dev_system_salt_12345',
  'dev_invite_secret_12345',
  'dev-invite-secret-key-12345',
  'dev_tax_api_key_12345',
  'sk_test_dev_dummy_stripe_key_12345',
  'test-ledgerflow-salt-32b-deterministic',
  'test-ledgerflow-encr-secret-32ch',
  'placeholder-secret-change-me-1234567890',
];
const PLACEHOLDER_PATTERN = /placeholder|change[-_ ]?me|example|dummy/i;
const KNOWN_PLACEHOLDER_SET = new Set(KNOWN_PLACEHOLDER_SECRETS);

export function isKnownPlaceholderSecret(value: string): boolean {
  const trimmed = value.trim();
  return KNOWN_PLACEHOLDER_SET.has(trimmed) || PLACEHOLDER_PATTERN.test(trimmed);
}

export interface StartupSecretIssue {
  variable: string;
  reason: 'missing' | 'too_short' | 'placeholder';
  message: string;
}

export class StartupSecretError extends Error {
  constructor(readonly issues: readonly StartupSecretIssue[]) {
    super(`[Startup Secrets] Refusing to start:\n${issues.map(issue => `- ${issue.message}`).join('\n')}`);
    this.name = 'StartupSecretError';
  }
}

function rotateAction(variable: string): string {
  return `Generate a strong value with: node scripts/rotate-secret.mjs ${variable}, paste it in Vercel → Project → Settings → Environment Variables (Production and Preview), then redeploy.`;
}

function checkSecret(
  variable: string,
  value: string | undefined,
  issues: StartupSecretIssue[],
  required: boolean,
): void {
  if (!value || !value.trim()) {
    if (required) {
      issues.push({
        variable,
        reason: 'missing',
        message: `${variable} is missing. ${rotateAction(variable)}`,
      });
    }
    return;
  }
  if (isKnownPlaceholderSecret(value)) {
    issues.push({
      variable,
      reason: 'placeholder',
      message: `${variable} is set to a known old placeholder or example value. ${rotateAction(variable)}`,
    });
    return;
  }
  const bytes = Buffer.byteLength(value, 'utf8');
  if (bytes < MIN_SIGNING_SECRET_BYTES) {
    issues.push({
      variable,
      reason: 'too_short',
      message: `${variable} is too short: it needs at least ${MIN_SIGNING_SECRET_BYTES} bytes of entropy (currently ${bytes}). ${rotateAction(variable)}`,
    });
  }
}

/** SEC-18: startup refusal for missing, too short, and known-placeholder secrets. Never echoes a value. */
export function findStartupSecretIssues(env: NodeJS.ProcessEnv = process.env): StartupSecretIssue[] {
  if (env.NODE_ENV !== 'production' && env[INSECURE_STARTUP_FLAG] === '1') return [];
  const issues: StartupSecretIssue[] = [];
  checkSecret('SESSION_SECRET', env.SESSION_SECRET, issues, true);
  checkSecret('SYSTEM_SALT', env.SYSTEM_SALT, issues, true);

  const invite = inviteSecretFromEnv(env);
  if (!invite) {
    issues.push({
      variable: 'INVITE_SECRET',
      reason: 'missing',
      message: `INVITE_SECRET (or JWT_SECRET) is missing. ${rotateAction('INVITE_SECRET')}`,
    });
  } else if (invite.variable !== 'SYSTEM_SALT') {
    // In local development and tests the invite secret may fall back to SYSTEM_SALT, checked above.
    checkSecret(invite.variable, invite.value, issues, true);
  }

  // Optional services stay optional, but a configured secret must still be strong.
  for (const key of ['EMAIL_WEBHOOK_SECRET', 'STRIPE_CONNECT_WEBHOOK_SECRET', 'STRIPE_WEBHOOK_SECRET', 'FIELD_ENCRYPTION_KEY'] as const) {
    checkSecret(key, env[key], issues, false);
  }
  return issues;
}

export function assertStartupSecrets(env: NodeJS.ProcessEnv = process.env): void {
  const issues = findStartupSecretIssues(env);
  if (issues.length > 0) throw new StartupSecretError(issues);
}

export function isPreviewDeployment(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.VERCEL_ENV === 'preview' || env.VERCEL_TARGET_ENV === 'preview';
}

/** SEC-18: one loud warning per old-placeholder secret on a preview deployment; never includes the value. */
export function previewPlaceholderWarnings(env: NodeJS.ProcessEnv = process.env): string[] {
  if (!isPreviewDeployment(env)) return [];
  const candidates: Array<{ variable: string; value: string | undefined }> = [
    { variable: 'SESSION_SECRET', value: env.SESSION_SECRET },
    { variable: 'SYSTEM_SALT', value: env.SYSTEM_SALT },
    { variable: 'EMAIL_WEBHOOK_SECRET', value: env.EMAIL_WEBHOOK_SECRET },
    { variable: 'STRIPE_CONNECT_WEBHOOK_SECRET', value: env.STRIPE_CONNECT_WEBHOOK_SECRET },
  ];
  const invite = inviteSecretFromEnv(env);
  if (invite && invite.variable !== 'SYSTEM_SALT') candidates.push({ variable: invite.variable, value: invite.value });

  const warnings: string[] = [];
  const seen = new Set<string>();
  for (const { variable, value } of candidates) {
    if (!value || seen.has(variable) || !isKnownPlaceholderSecret(value)) continue;
    seen.add(variable);
    warnings.push(
      `[Startup] WARNING: ${variable} is set to an old placeholder value on this preview deployment. Old preview links still carry the old value. Rotate ${variable} (node scripts/rotate-secret.mjs ${variable}) and redeploy, then share fresh links.`,
    );
  }
  return warnings;
}

export function warnPreviewPlaceholders(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = console.warn,
): void {
  for (const message of previewPlaceholderWarnings(env)) warn(message);
}

export function assertStartupConfig(): void {
  const missing = missingStartupSettings();
  if (missing.length > 0) {
    throw new Error(
      `[Startup Validator] Missing required environment variables at boot: ${missing.join(', ')}. ` +
      'Set each one in Vercel → Project → Settings → Environment Variables (Production and Preview), or in .env locally, then redeploy. ' +
      'Generate strong values with: node scripts/rotate-secret.mjs <VARIABLE>.',
    );
  }
}

/** What the running server is missing (set once at boot by loadServerEnv); empty when it is fully set up. */
let startupProblems: readonly string[] = [];
export function setStartupProblems(missing: readonly string[]): void { startupProblems = [...missing]; }
export function getStartupProblems(): readonly string[] { return startupProblems; }
