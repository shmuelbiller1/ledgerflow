import dotenv from "dotenv";
import { optionalText, nonempty, z } from '../../lib/validation';
import { assertStartupConfig, missingStartupSettings, setStartupProblems } from "./assertStartupConfig";

declare const __SERVERLESS_BUILD__: boolean | undefined;
import { errorMessage } from "../auth/requestUser";

export function loadServerEnv(): void {
  dotenv.config();

  const isTsSourceRun = Boolean(process.argv[1]?.endsWith(".ts"));
  const defaultNodeEnv = process.env.NODE_ENV || (isTsSourceRun ? "development" : "production");
  process.env.NODE_ENV = defaultNodeEnv;

  if (process.env.NODE_ENV !== "production") {
    process.env.STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || "sk_test_dev_dummy_stripe_key_12345";
    process.env.SESSION_SECRET = process.env.SESSION_SECRET || "dev_session_secret_32bytes_long_123456789";
    process.env.TAX_API_KEY = process.env.TAX_API_KEY || "dev_tax_api_key_12345";
    process.env.SYSTEM_SALT = process.env.SYSTEM_SALT || "dev_system_salt_12345";
    process.env.INVITE_SECRET = process.env.INVITE_SECRET || "dev_invite_secret_12345";
  }

  const EnvSchema = z.object({
    NODE_ENV: z.enum(["development", "production", "test"]).default(defaultNodeEnv as "development" | "production" | "test"),
    GEMINI_API_KEY: optionalText,
    STRIPE_SECRET_KEY: optionalText,
    SESSION_SECRET: nonempty,
    CURRENCY_API_KEY: optionalText,
    TAX_API_KEY: optionalText,
    SYSTEM_SALT: nonempty,
    DATABASE_URL: optionalText,
  });

  const envResult = EnvSchema.safeParse(process.env);
  const serverless = Boolean(process.env.VERCEL) || typeof __SERVERLESS_BUILD__ !== "undefined";
  if (!envResult.success) {
    console.error("❌ Invalid environment variables:", envResult.error.format());
    if (serverless) {
      const failing = envResult.error.issues.map(issue => String(issue.path[0] ?? '')).filter(Boolean);
      setStartupProblems([...new Set([...failing, ...missingStartupSettings()])]);
      return;
    }
    process.exit(1);
  }

  process.env.NODE_ENV = envResult.data.NODE_ENV;

  try {
    assertStartupConfig();
    setStartupProblems([]);
  } catch (err) {
    console.error("❌ Startup config assertion failed:", errorMessage(err));
    if (serverless) setStartupProblems(missingStartupSettings());
    else if (process.env.NODE_ENV !== "test") process.exit(1);
  }
}
