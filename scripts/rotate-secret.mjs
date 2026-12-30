#!/usr/bin/env node
/**
 * SEC-18: generate a new strong secret value and print the exact place to paste it.
 * This script never reads, prints or compares the existing value (it does not touch process.env).
 * Usage: node scripts/rotate-secret.mjs <VARIABLE>
 */
import { randomBytes } from 'node:crypto';

const choices = {
  SESSION_SECRET: 'Session and signing secret (assistant tokens, connected-app grants, ledger matching).',
  SYSTEM_SALT: 'System salt and legacy field-encryption key (audit hashes, recovery codes, deletion pseudonyms).',
  INVITE_SECRET: 'Workspace invitation signing secret. Old invite links stop working.',
  EMAIL_WEBHOOK_SECRET: 'Email delivery-report webhook secret (X-Email-Webhook-Secret header).',
  STRIPE_WEBHOOK_SECRET: 'Stripe platform billing webhook signing secret (/api/webhook/stripe).',
  STRIPE_CONNECT_WEBHOOK_SECRET: 'Stripe Connect webhook signing secret (/api/webhooks/stripe).',
  CRON_SECRET: 'Daily job endpoint secret (Authorization: Bearer <CRON_SECRET>).',
  ENCRYPTION_SECRET: 'Legacy field-encryption secret; prefer FIELD_ENCRYPTION_KEY with the keyring rotation runbook.',
  FIELD_ENCRYPTION_KEY: 'Field-encryption key version (see docs/runbooks/key-rotation.md and scripts/reencrypt-fields.ts).',
  AGENT_GRANT_SECRET: 'Connected-app grant signing secret (falls back to SESSION_SECRET).',
  ASSISTANT_TOKEN_SECRET: 'Assistant sandbox token signing secret (falls back to SESSION_SECRET).',
  RESEND_INBOUND_WEBHOOK_SECRET: 'Resend received-email webhook signing secret for the inbox.',
};

const requested = process.argv[2];
if (!requested || requested === '--help' || requested === '-h') {
  console.log('Usage: node scripts/rotate-secret.mjs <VARIABLE>');
  console.log('Generates a new 48-byte (64-character base64url) secret and shows where to paste it.');
  console.log('Valid variables:');
  for (const [name, purpose] of Object.entries(choices)) console.log(`  ${name.padEnd(32)} ${purpose}`);
  console.log('  FIELD_ENCRYPTION_KEY_V<N>        Next field-encryption key version (e.g. FIELD_ENCRYPTION_KEY_V3).');
  process.exit(requested ? 0 : 1);
}

const variable = requested;
const versionedKey = /^FIELD_ENCRYPTION_KEY_V([3-9]|[1-9]\d+)$/.test(variable);
if (!(variable in choices) && !versionedKey) {
  console.error(`Unknown secret variable: ${variable}`);
  console.error('Run node scripts/rotate-secret.mjs --help for the list.');
  process.exit(1);
}

const value = randomBytes(48).toString('base64url');
console.log(`New value for ${variable}:`);
console.log(value);
console.log('');
console.log(`Paste it here: Vercel → your project → Settings → Environment Variables → ${variable} (Production and Preview). Save, then redeploy.`);
console.log(`Local .env only: ${variable}=${value}`);
if (variable === 'FIELD_ENCRYPTION_KEY' || versionedKey) {
  console.log('Then follow docs/runbooks/key-rotation.md: deploy, dry-run scripts/reencrypt-fields.ts, apply, and retire the old key only after a clean dry-run.');
}
console.log('The existing value was not read or shown. Rotation notes: docs/security/secret-rotation.md');
