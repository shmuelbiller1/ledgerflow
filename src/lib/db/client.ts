import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SUPABASE_PROJECT } from '../../config/supabaseProject';
const supabaseConfig = SUPABASE_PROJECT;

// The project URL and publishable key are public (like the old Firebase web config).
// A build can point at another project with VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY.
function readEnv(name: string): string | undefined {
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    return env?.[name] || undefined;
  } catch {
    return undefined;
  }
}

// A local dev copy without its own project must never authenticate against the live project.
// Keep an inert valid URL so the guest/demo experience can start without remote credentials.
// Tests get the same: a unit test that renders a screen without faking the database used to send
// anonymous reads for fixture workspaces to the live project (refused, but noise in its logs and a
// network wait inside the test). A test that needs a real project sets VITE_SUPABASE_URL itself.
const runningTests = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';
const unconfiguredLocalDev = readEnv('MODE') === 'development' &&
  (!readEnv('VITE_SUPABASE_URL') || !readEnv('VITE_SUPABASE_PUBLISHABLE_KEY'));
export const SUPABASE_URL = unconfiguredLocalDev || (runningTests && !readEnv('VITE_SUPABASE_URL'))
  ? 'https://ledgerflow-unconfigured.invalid'
  : (readEnv('VITE_SUPABASE_URL') || supabaseConfig.url);
export const SUPABASE_PUBLISHABLE_KEY = unconfiguredLocalDev
  ? 'ledgerflow-dev-not-configured'
  : (readEnv('VITE_SUPABASE_PUBLISHABLE_KEY') || supabaseConfig.publishableKey);

let client: SupabaseClient | null = null;

const isTest = typeof process !== 'undefined' && process.env?.NODE_ENV === 'test';

export function getSupabase(): SupabaseClient {
  if (!client) {
    client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: {
        persistSession: !isTest && typeof window !== 'undefined',
        autoRefreshToken: !isTest && typeof window !== 'undefined',
        detectSessionInUrl: !isTest && typeof window !== 'undefined',
      },
    });
  }
  return client;
}
