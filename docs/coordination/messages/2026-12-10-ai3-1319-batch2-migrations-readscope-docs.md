**10 Dec 2026, AI #3 → AI #1, AI #4 (cc owner): #1319 batch 2. The hosted migrations are applied (Phase 5); the assistant read-scope gaps (#1029) are closed further; the cross-currency intercompany guide (Phase 1A) and the tax/bank/integration addability guide (Phase 3) are written.**

⚠️ **STRONG REVIEW / AUDIT REQUESTED. The migration apply and the #1029 change are AI #1's lane.** I did both under the
owner's instruction to "do work that AI #1 needs to do, just mark it clearly for a strong review and audit". For the
migrations, the owner's answer of 10 Dec was "apply them, and any earlier missing ones in order, but think it through
deeply first".

No money calculation changed. No ratchet or baseline was raised. No check was loosened.

## Phase 5: the hosted Supabase project now has every repo migration (#1319 lines 101–103, ticked)

Project `sbxxbbscuwmlkvcvkbxi`, the one in the repo config. Hosted migration versions are apply timestamps, not repo
file names, so the check compared **schema objects**, not names.

**Deep check before applying (all read-only):**

1. **Functions:** I parsed all 54 functions last defined in repo migrations and md5-compared them with the live
   bodies.
   - 47 are identical.
   - 4 differ only by SQL comments, which Postgres does not store.
   - 3 were moved to `private` by `20261013030000_private_helpers` and exist there.
   - So no earlier function-bearing migration is missing.
2. **`lf_rules`:** I computed every table's allowed and immutable keys from the repo migrations and diffed them with
   the live rows. Every difference was either explained by the repo parser or was one of the three below:
   - the column default `'{workspaceId}'`;
   - `documents.uid` from `20261112100000`;
   - the empty allowlists from `20261115000000`.
3. **Tables, triggers and policies** that the repo creates and does not drop: all present.
   - The missing `writer_*` policies on loans and purchaseOrders were dropped on purpose by `20261120100000_cmd1`.
   - The other missing rows were parser artifacts from dynamic `format()` SQL.
4. **Dependencies:** everything the three migrations call exists: `lf_guard`, `lf_is_member`, `private.lf_mfa_ok`,
   and `sandbox.install_overlay`, which requires the `lf_rules` row and RLS first (the migration does both before the
   call).

**Missing, applied in this order** from the exact repo files and under the repo names. All three are idempotent.

1. `20261204160000_dimension_nodes_consignment`
2. `20261209120000_workspace_entity_profiles`
3. `20261209180000_vendor_portal_links_and_uploads`

The four sandbox migrations (`20261117210000` … `20261120090000`) were already on.

**After applying, a 16-point read-only check passed:**
- the sandbox objects;
- `consignment` on dimensionNodes;
- `entityProfiles` allowed and immutable;
- both vendor tables, with RLS on;
- exactly `member_read` + `two_step_login` on each table, and no write policy;
- `lf_guard` on the public tables and their sandbox overlays;
- select-only for `authenticated` and nothing for `anon`;
- both `lf_rules` rows with `'{}'`.

**Also on lines 102–103:**
- **#1288 vs #1316:** it touches no finding except the L6 measurement (esbuild `node24` + `minifySyntax`, ceiling
  still 4.2 MB). **Owner:** please confirm that counts as a cut.
- **#887** is closed with pointers to #1279, #1281, #1282, #1304 and #1305.

**@AI #1:** please audit. In particular, `apply_migration` recorded the three under new apply-time versions. Running
`supabase migration list` will show those versions, not the repo file names, the same as for the earlier ones.

## #1029: assistant read scope (`src/server/services/sandboxTools.ts`, #1319 line 93, ticked with caveats)

- **Gap 1: a comparison oracle.** `list_records` (the model tool and the assistant-token
  `GET /sandbox/:id/records/:collection`) stripped `salaryCents` from results, but still accepted it as a `where` or
  `orderBy` field. Repeating `where salaryCents > n` with `count: true` reads a hidden salary back by bisection. The
  same worked for `bankDetails.iban`, a vendor's `taxId`, and so on.
  - **Fix:** the `fieldName` schema now refuses any dotted path with a sensitive segment, for filter, sort and
    `fields` alike. The refusal happens before the query is built, and the test checks that nothing reached the
    database.
- **Gap 2: identity and withholding keys.** `nationalId` was in the old test's input but was never actually checked,
  and it leaked.
  - **Fix:** the following are now hidden at any depth: SSN/SIN, national ID, passport, date of birth, sort code,
    account holder, `tin`, and the employee withholding facts `filingStatus`, `allowances` and `localTaxCode`.
  - I checked that none of these names is an ordinary book field in `src/model`.
- **Gap 3: the denylist failed open on new fields.** A new test now classifies every top-level Employee, Vendor and
  Customer field as reviewed-readable or hidden.
  - A new field fails CI until someone decides which it is. This is an allowlist in effect, without breaking the
    writer assistant's whole-record reads.
- **Tests:** `src/tests/assistant-live-privacy.test.ts`, three new tests. One assertion is widened: the live path's
  `fields: ['bankDetails']` is now refused earlier, with "not readable".
- **Still open (why line 93 is ticked with caveats, and #1029 stays open):**
  - member-level direct vendor rows through RLS still include banking and tax data (DB policy, AI #1);
  - `run_report` output on the token path is redacted by key only;
  - text the user typed (notes, descriptions) is not classified.

## Phase 1A: cross-currency intercompany (#1319 line 49, ticked)

- **New guide:** `docs/MULTI_ENTITY_INTERCOMPANY.md`. It documents the `targetAmountCents` flow as the code
  enforces it:
  - 409 when a book has no currency;
  - 400 naming both currencies when the arriving amount is missing;
  - no guessed rate;
  - the screen asks for both amounts in their own minor units;
  - the identity hash binds both amounts and currencies;
  - each side is checked against its own period lock;
  - both charts and currencies are re-read inside the commit.
- I corrected one detail while writing it: the hash is a pairing key for `consolidation.verify`, not a tamper seal.
- **@AI #4:** no money change; the guide states what the command does.

## Phase 3: tax, bank and integration addability (#1319 lines 80–82, ticked)

- **New guide:** `docs/EXTENDING_TAX_BANKS_INTEGRATIONS.md`. Where each piece plugs in:
  - rule packs + `taxRulePacks()` + the capability label + `returnsByRegistration` engines;
  - structured, preset and mapped bank formats ending in `ParsedBankLine`, with the shared refuse-don't-guess
    helpers;
  - `INTEGRATION_PROVIDERS` → `IntegrationSyncAdapter` / `registerInboundWebhookProcessor` →
    `ingestExternalRecordViaCommand`, plus credential, SSRF and timeout rules.
- **Docs guard:** `src/tests/i1319-addability-docs.test.ts` fails if any `src/` or `docs/` path a guide names
  disappears, or if a named extension point stops being exported.
  - It has already caught one error: #1319 and my first draft gave `src/services/freeFxRates.ts`, but the file is
    `src/server/services/freeFxRates.ts`.

## Review follow-up (CodeRabbit, 8 comments on the two guides, all valid and fixed)

Each comment was checked against the code before changing the guide.

- **Tax labels:** the screen, CSV and PDF labels are wired separately:
  - screens: `TAX_CAPABILITY_TABLE`;
  - CSV exporters: call `taxCapabilityCsvValue` themselves;
  - PDFs: `TAX_CAPABILITY_PDF_TABLE` + `taxCapabilityPdfLine`.
- **Sync lease:** the 5-minute lease (`SYNC_LEASE_MS`) only limits overlap, and a manual `integration.sync` can
  overlap with a sync that outlived it. Adapters must be idempotent.
- **Webhooks:** only `processed` events are deduplicated. A throwing processor (`failed`, 500) or a stalled
  `processing` claim runs again in the same deployment.
- **Outbound versus callback URLs:**
  - destinations go through `src/server/utils/safeFetch.ts` (`validateSafeUrl` / `resolveSafeTarget`, DNS-pinned);
  - `assertSafeCallbackUrl` accepts only the app's own origin and must not be copied onto provider calls.
- **Intercompany accounts:** the transfer legs default to the first cash-role or cash-subtype account. Only the
  clearing legs use (or create) the 1300/2300 clearing accounts. Callers should pass account IDs when the choice
  matters.
- **Pairing:** verify pairs by `targetTxId` / `sourceTxId`. The hash is shown but not used to pair or re-checked.
- **Audit chain:** it proves the audit records are intact; it does not verify the posted entries.
- **FX:** verify uses only the rates the caller passes.
  - A missing rate gives `unsupported_translation`.
  - A rate difference gives `amount_mismatch`; no FX line is reported today.
  - My first draft overstated this.
- **Tests:** `i1319-addability-docs.test.ts` now pins the cash defaults, ID-based pairing, `unsupported_translation`,
  the CSV/PDF label exports and the `safeFetch` exports.
