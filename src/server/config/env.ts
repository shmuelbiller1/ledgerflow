import dotenv from "dotenv";
import { optionalText, z } from '../../lib/validation';
import {
  assertStartupConfig,
  assertStartupSecrets,
  missingStartupSettings,
  setStartupProblems,
  StartupSecretError,
  warnPreviewPlaceholders,
} from "./assertStartupConfig";
import { initInviteSecret } from '../../lib/inviteManager';

/** Set by the serverless bundle (build/api.cjs), as in server.ts */
declare const __SERVERLESS_BUILD__: boolean | undefined;
import { errorMessage } from "../auth/requestUser";

/**
 * Server start-up settings (F-01, moved from server.ts): loads .env, fills development-only
 * defaults, checks the variables the server needs (stops the process when one is missing) and
 * runs the start-up config check.
 */
export function loadServerEnv(): void {
  dotenv.config();

  // --- Environment Validation ---
  // Determine default NODE_ENV: fail-safe to "production" unless explicitly set to "development" or running ts source directly
  const isTsSourceRun = Boolean(process.argv[1]?.endsWith(".ts"));
  const defaultNodeEnv = process.env.NODE_ENV || (isTsSourceRun ? "development" : "production");
  process.env.NODE_ENV = defaultNodeEnv;

  if (process.env.NODE_ENV !== "production") {
    process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || "sk_test_dev_dummy_stripe_key_12345";
    process.env.SESSION_SECRET = process.env.SESSION_SECRET || "dev_session_secret_32bytes_long_123456789";
    // no CURRENCY_API_KEY default: without a key the currency routes use the free public rates (freeFxRates.ts)
    process.env.TAX_API_KEY = process.env.TAX_API_KEY || "dev_tax_api_key_12345";
    process.env.SYSTEM_SALT = process.env.SYSTEM_SALT || "dev_system_salt_12345";
  }

  const EnvSchema = z.object({
    NODE_ENV: z.enum(["development", "production", "test"]).default(defaultNodeEnv as "development" | "production" | "test"),
    GEMINI_API_KEY: optionalText,
    // Third-party keys are optional at startup: their features report "not set up" until added.
    STRIPE_SECRET_KEY: optionalText,
    // SEC-18: these are checked with clear startup refusals below, so missing values get one message.
    SESSION_SECRET: optionalText,
    CURRENCY_API_KEY: optionalText,
    TAX_API_KEY: optionalText,
    SYSTEM_SALT: optionalText,
    DATABASE_URL: optionalText,
  });

  const envResult = EnvSchema.safeParse(process.env);
  const serverless = Boolean(process.env.VERCEL) || typeof __SERVERLESS_BUILD__ !== "undefined";
  if (!envResult.success) {
    console.error("❌ Invalid environment variables:", envResult.error.format());
    // F-29 (Codex on #1125): on Vercel a stopped process is only a crashed function; record the settings by name
    // (the schema's failing keys plus the startup check's list) so every API call and the app's page can say so
    if (serverless) {
      const failing = envResult.error.issues.map(issue => String(issue.path[0] ?? '')).filter(Boolean);
      setStartupProblems([...new Set([...failing, ...missingStartupSettings()])]);
      return;
    }
    process.exit(1);
  }

  // Ensure validated/defaulted values propagate to process.env
  process.env.NODE_ENV = envResult.data.NODE_ENV;
  warnPreviewPlaceholders(process.env);

  try {
    assertStartupConfig();
    if (process.env.NODE_ENV !== 'test') assertStartupSecrets(process.env);
    initInviteSecret(process.env);
    setStartupProblems([]);
  } catch (err) {
    console.error("❌ Startup config assertion failed:", errorMessage(err));
    if (err instanceof StartupSecretError) {
      // SEC-18: an insecure secret is always refused, also on a Vercel preview/production function.
      if (process.env.NODE_ENV !== 'test') process.exit(1);
      return;
    }
    // F-29: on Vercel a stopped process is only a crashed function to the person using the app; keep serving and
    // let every API call (and the app's page) say which settings are missing. A local server still stops.
    if (serverless) setStartupProblems(missingStartupSettings());
    else if (process.env.NODE_ENV !== "test") process.exit(1);
  }
}
