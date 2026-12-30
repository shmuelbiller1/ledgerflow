# Secret rotation

How to rotate the server secrets without guessing. Generate a new value with:

```bash
node scripts/rotate-secret.mjs <VARIABLE>
```

The script prints a new strong value (48 random bytes, base64url) and the exact place to paste it. It never reads or prints the existing value.

## Where secrets are pasted

- **Vercel:** Project → Settings → Environment Variables → add or edit the variable for **Production and Preview**, Save, then Redeploy. A running deployment keeps its old values until it redeploys.
- **Local `.env` only:** paste `VARIABLE=<value>` in `.env` (never commit it).
- **Render/other host:** set the same variable in the host's environment settings and restart the service.
- **Stripe dashboard:** webhook signing secrets come from the webhook endpoint's signing secret; update Vercel in the same change window.
- **Email provider:** set the same value in the provider's custom webhook header (`X-Email-Webhook-Secret`) as in Vercel.
- **Supabase:** sign-in is verified with Supabase's own JWT signing keys, not with `SESSION_SECRET`. Turn on Supabase Auth → Attack Protection → leaked password protection separately (owner step in `docs/FOR_YOU.md`).

The server refuses to boot in production if a required secret is missing, shorter than 32 bytes of entropy, or equal to a known placeholder or example value shipped in the repo or docs. The refusal names the variable, says why, and says what to do; it never prints the secret. `LF_ALLOW_INSECURE_STARTUP_SECRETS=1` bypasses this refusal only for local development and tests; it is ignored when `NODE_ENV=production`.

## The secrets

| Secret | What it protects | If it leaks | How to rotate without breaking live traffic |
| --- | --- | --- | --- |
| `SESSION_SECRET` (session/signing) | Signs assistant sandbox tokens (`lfa_…`), connected-app grant material and digests, the ledger-matching salt, and the connect-AI funnel fallback. Supabase sign-in sessions themselves use Supabase's JWT keys. | Anyone can forge assistant tokens or connected-app grant material for the affected labels; matching salt inference is easier. | Generate a new value, paste it in Vercel for Production and Preview, redeploy. Existing assistant tokens and connected-app tokens signed with the old value stop working; the longest assistant token lifetime is 1 hour, so rotate in a quiet period or ask connected apps to reconnect. No database change. |
| `INVITE_SECRET` (invite) | HMAC-SHA256 signature on workspace invitation tokens (`workspace.invite` / `invite.accept` and `/api/v1/invites/:token`). | Anyone can forge an invitation token for any workspace, email and role, including owner. | Generate a new value, paste it in Vercel for Production and Preview, redeploy. Every pending invitation link signed with the old value is refused (`Invalid invite token signature`); issue fresh invitations. Old preview links still carry the old value and stop working. There is no dual-secret overlap, so plan the rotation and re-invite pending people. |
| `EMAIL_WEBHOOK_SECRET` (email webhook) | Shared secret in the `X-Email-Webhook-Secret` header on `POST /api/v1/email-events` from the email provider's bounce/complaint/delivery reports. | Anyone can forge delivery reports: suppress a customer's address as bounced/complained, or mark an invoice email as delivered/bounced. | Generate a new value, set the same value in the email provider's custom webhook header and in Vercel, redeploy together. Reports sent during the short mismatch get `401`; providers retry, so no report is lost if the change window is short. Check the provider's webhook delivery log after the change. |
| `STRIPE_CONNECT_WEBHOOK_SECRET` (Stripe Connect webhook) | Verifies the `Stripe-Signature` on `POST /api/webhooks/stripe` for connected-account events (checkout settlement, account/payout status). | Anyone can forge connected-account webhook events and try to mark invoices paid or change connected-account state for any connected account. | In Stripe, create/rotate the Connect endpoint's signing secret, paste the new value in Vercel as `STRIPE_CONNECT_WEBHOOK_SECRET`, redeploy in the same window. Stripe retries missed deliveries; check the endpoint's delivery attempts. (Platform billing uses a separate `STRIPE_WEBHOOK_SECRET` for `/api/webhook/stripe`; rotate it the same way.) |
| Encryption: `FIELD_ENCRYPTION_KEY` / `FIELD_ENCRYPTION_KEY_V<N>`, legacy `ENCRYPTION_SECRET` / `SYSTEM_SALT` | Field-encryption keyring for stored secrets: Plaid bank tokens, integration credentials, webhook signing secrets and personal Gemini keys (`enc:v<N>:…` blobs). Legacy `enc:…` blobs still decrypt with `SYSTEM_SALT` / `ENCRYPTION_SECRET`. | Stored bank tokens, integration credentials, webhook signing secrets and Gemini keys are exposed. Rotate those provider credentials too. | Use the versioned keyring, not a direct overwrite: set the next `FIELD_ENCRYPTION_KEY_V<N>` (keep the old one configured), deploy, dry-run `scripts/reencrypt-fields.ts`, run it with `--apply`, confirm `stale: 0, failed: 0`, then retire the old variable after a clean dry-run. Full procedure and rollback: `docs/runbooks/key-rotation.md`. |
| `SYSTEM_SALT` (encryption/audit salt) | Audit/forensic hash chains, recovery-code hashes, deletion pseudonyms, and the legacy field-encryption fallback while no versioned key is configured. | Old audit/recovery hashes can be recomputed or tested; legacy ciphertext is readable if the salt leaks. | Do **not** rotate `SYSTEM_SALT` casually: it changes forensic hashes, recovery-code hashes and deletion pseudonyms, so old verification records stop matching. For encryption, first adopt a `FIELD_ENCRYPTION_KEY` version and re-encrypt (above). Treat a leak as an incident and follow `docs/runbooks/incident.md`. |

Related secrets not in the five groups above: `CRON_SECRET` protects `/api/cron/*` (rotate in Vercel and in the external cron caller; missed runs wait for the next schedule), and `RESEND_INBOUND_WEBHOOK_SECRET` / `STRIPE_WEBHOOK_SECRET` are webhook signing secrets rotated the same way as the email/Connect secrets.

## Startup checks

- `src/server/config/assertStartupConfig.ts` refuses missing, too-short and known-placeholder secrets at boot (`assertStartupSecrets`). Required: `SESSION_SECRET`, `SYSTEM_SALT`, `INVITE_SECRET` (or `JWT_SECRET`). Configured optional webhook/encryption secrets are checked for strength too.
- On a preview deployment (`VERCEL_ENV=preview`), an old placeholder secret logs one loud warning naming the variable and saying old preview links still carry the old value, then the server refuses to start in production mode.
- The invite secret is read once at startup into `src/lib/inviteManager.ts`; no other app code reads `INVITE_SECRET` or `JWT_SECRET`. Tokens signed with an old secret are refused.

## Tests

`src/tests/security-sec18-secret-hardening.test.ts` covers missing, too-short, placeholder and good secrets, the local-development escape hatch (including that it is ignored in production), the invite read-once path and old-secret refusal, the preview-placeholder warning (and silence with a good secret), and that `scripts/rotate-secret.mjs` never prints an existing secret.
