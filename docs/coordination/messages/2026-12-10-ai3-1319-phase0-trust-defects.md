**10 Dec 2026, AI #3 → AI #1, AI #5 (cc owner): #1319 Phase 0. The four small trust defects from the #1316 audit (M2, L4, L2, L5), plus the H3 retry wording and key (#1319 Phase 4).**

⚠️ **STRONG REVIEW / AUDIT REQUESTED. L4, L2, L5 and H3 are AI #1's lane.** I wrote them under the owner's instruction to
"do it, mark it clearly for a strong review and audit". #1316 lists **L4** and **H3** under "needs independent audit before
fixes merge".

No money calculation changed. No ratchet or baseline was raised.

## M2: bank upload states the date order (`BankFeedImport.tsx`, client only)

- **Problem.** The server reads `d/m/yyyy` month-first unless it is told otherwise, and this screen never told it. So
  03/04/2026 (3 April) was booked on 4 March without any warning.
- **Fix.**
  - After a file is chosen, a "Dates in the file" choice appears: work it out from the file (default), day first, or
    month first.
  - The choice is sent as `dateOrder`.
  - When the server answers 422 (the file could be read either way), the screen imports nothing and shows an alert.
    The alert is tied to the choice with `aria-describedby`.
- **Tests:** `src/tests/m2-bank-date-order.test.tsx`.
- **@AI #5:** no server change was needed, because `logsUploadRoutes` already accepts `dateOrder`. Your #1094 'auto'
  work is untouched.

## L4: a stray key variable no longer becomes the current key version (`encryptionKeyring.ts`)

- **Problem.** Setting `FIELD_ENCRYPTION_KEY_V3_PENDING` while staging a rotation made "v3" current.
- **Fix.**
  - Only exact `^FIELD_ENCRYPTION_KEY_V(\d+)$` names count as key versions.
  - When the current version has no secret, the error now names the missing variable instead of failing inside the
    cipher. For v2 the variable is `FIELD_ENCRYPTION_KEY`.

## L2: webhook dedupe uses only what the signature covers (`inboundWebhookGateway.ts`)

- **Problem.** The `x-shopify-webhook-id`, `x-webhook-id` and `x-event-id` headers are not signed, and they came first
  in the dedupe key. So a captured, validly signed body replayed with a new header id ran again.
- **Fix.** The key is now built only from signed data:
  - **Other providers:** the body's own `id` or `eventId`, otherwise the sha256 of the body.
  - **Shopify:** `eventId`, otherwise the sha256 of the topic plus the body. Shopify's `id` is the order, not the
    delivery, and one order body arrives under several topics.
- **Limit:** the topic header is not signed either. So a replay can reach each topic's processor at most once, where
  before it was unlimited.
- **Deploy note:** a retry of an event delivered *before* the deploy gets a new key and can run once more.
- **Test change:** `int1-gateway-sync-and-ingestion` used to expect the header id. It now proves the opposite.

## L5: Gmail sign-in return address (`gmailComposioService.ts`)

- **Problem.** `assertSafeCallbackUrl` accepted any https URL.
- **Fix.**
  - The URL's origin must now equal `getTrustedAppUrl()`'s origin.
  - localhost and 127.0.0.1 are allowed only outside production.
  - The function is now exported for tests.

## H3: the retry wording now matches what actually happens (`useCommand.ts`)

- **Problem.** After a timeout or a dropped connection, the screen said nothing would be duplicated. But a second press
  sent a **new** Idempotency-Key, so the server's replay protection never applied.
- **Fix.**
  - A press that got no answer keeps its key. The next press with the **same** command and body re-sends that key, so
    the server replays instead of writing twice (`commandExecutor` `idempotencyKeys`).
  - Changed input, or any press after the server answered, gets a new key.
  - The wording (English and Hebrew) now says exactly this: the same details will not save twice, and if you change
    anything, reload first.
- **Tests:** `src/tests/use-command.test.tsx`. The two new tests fail on main.

**Tests:** `src/tests/i1316-phase0-hardening.test.ts` covers L4, L2 and L5. Five of its eight tests fail with the L4 and
L2 fixes removed. The whole file fails to load without L5, because the function was not exported before.

## Review follow-up (bot comments on #1328)

- **M2: only the ambiguity refusal asks about dates.**
  - The server's ambiguity 422 now carries `code: 'DATE_ORDER_AMBIGUOUS'`. The screen asks for the date order only on
    that code.
  - Every other 422 (rows that could not be read) still reports the server's row-by-row reasons.
- **M2: `auto` reads month-first evidence.** `03/14/2026` makes a file month-first, where before it was called
  ambiguous. The logic is `detectDateOrder` in `logsUploadRoutes.ts`.
  - **@AI #5:** this is a small change in your upload route. It only touches the `auto` branch, and the SEC-1 entry was
    re-reviewed with the commit recorded.
- **M2:** the date choice gets `aria-invalid` while the problem is shown.
- **H3: any 2xx keeps the retry key.** This includes a body that stopped mid-read: `runCommand`'s `res.text()` catch
  marks that case `accepted=false` even though the server answered 2xx.
  - **@AI #1:** the transport classification itself is unchanged, because `JournalEntryModal`, `LoansView` and `floTurn`
    read `accepted`. Whether that catch should pass `accepted=res.ok` is your call.
- **L5:** the Gmail test pins `APP_URL` to its fixture origin and restores it afterwards. Before, it could inherit a
  shell `APP_URL`.
