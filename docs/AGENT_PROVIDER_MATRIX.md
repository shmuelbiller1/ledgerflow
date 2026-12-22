# External assistant provider matrix (#1470 Section E)

This matrix records the external assistant clients checked against the partner grant surface.
Last verification date: **2026-12-22** (focused CI tests; re-run and update the date when a client
version or flow is re-verified).

## Surface tested

- Versioned HTTP API: `/api/v1/agent/v1` (`X-Agent-Contract-Version: 1.0`; an unknown version is
  refused with `UNSUPPORTED_VERSION`).
- Remote MCP endpoint: `/api/v1/agent/v1/mcp`, streamable HTTP, stateless JSON responses, SDK
  `@modelcontextprotocol/sdk` 1.32.3. Supported MCP protocol versions: `2025-11-25`, `2025-06-18`,
  `2025-03-26`, `2024-11-05`; an unknown `MCP-Protocol-Version` header or initialize version is
  refused with `MCP_UNSUPPORTED_VERSION`.
- OAuth-style flow: owner consent in **Settings > Developer > Connected external assistants**
  registers the client and issues a one-time authorization code (10 minutes). The token endpoint
  `/api/v1/agent/v1/oauth/token` exchanges the code for a 15-minute `lfp_` bearer token and a
  rotating 30-day refresh token. PKCE S256 is used when the owner supplies a `code_challenge`;
  the current Settings consent form does **not** send a challenge, so grants made there use the
  `authorization_code` flow without PKCE. Clients that require PKCE must supply `codeChallenge`
  and `codeChallengeMethod: "S256"` through the API or the generated sample client.
- Scope: the grant's chosen operations. Default consent is the minimal read subset
  (`capabilities.read`, `reports.read`, `status.read`); `evidence.submit` and `bills.propose`
  require explicit consent (`bills.propose` also requires `evidence.submit`). Every request
  re-checks the live grant, expiry, token version, workspace membership and client status.

## Matrix

| Client | Tested version | Plan | OAuth flow | Scope tested | Supported operations | Known limitations | Last verified |
| --- | --- | --- | --- | --- | --- | --- | --- |
| LedgerFlow partner sample client (generated `sdk/partner-client.generated.ts`, HTTP) | 1.0.0 | Any workspace plan; no plan gate is applied in this section (see owner decisions) | Authorization code + PKCE S256; refresh token rotation | Explicit: `capabilities.read`, `reports.read`, `evidence.submit`, `bills.propose`, `status.read`; default read subset also tested | Capabilities, profit-and-loss report (`startDate`, `endDate`, `basis`; `totals` field), evidence submission (idempotent, duplicate detection), one draft bill proposal into the person's review sandbox, status list (opaque cursor) and status link | Only `profit-and-loss`; only `totals` report field by default; one draft proposal per evidence; no accept/approve/post/pay; no delete or period close; partner cannot satisfy two-step sign-in so workspaces with `requireTwoStep` refuse writes and cached reads; the Settings consent form does not send a PKCE challenge yet (use the API/sample client for `authorization_code_pkce`) | 2026-12-22 |
| LedgerFlow partner MCP client (SDK streamable HTTP, stateless JSON) | `@modelcontextprotocol/sdk` 1.32.3; protocol `2025-06-18` and `2025-11-25` negotiation | Same as HTTP | Same `lfp_` bearer grant token on every MCP request (token obtained from the HTTP OAuth token endpoint) | Explicit all five operations; tool list is filtered to the grant's operations | `ledgerflow_capabilities`, `ledgerflow_report_profit_and_loss`, `ledgerflow_submit_evidence`, `ledgerflow_propose_bill`, `ledgerflow_list_status`, `ledgerflow_get_status` — each calls the same shared service as HTTP | Stateless JSON mode only (no SSE resumability/sessions); tool errors use MCP `isError: true` with structured JSON; no MCP resource or prompt endpoints; idempotency key is a tool argument (defaults to the request correlation ID) | 2026-12-22 |
| Generic external assistant (Claude, ChatGPT, Cursor, other MCP hosts) | Not live-tested in this repository | Not plan-gated in this section | OAuth as above (host must support a custom token endpoint or the owner can supply the `lfp_` token directly); settings-created consent is non-PKCE until the host/API supplies a challenge | Not verified per host | Same contract as above | Provider-specific connector setup, redirect handling and UI are not verified here; treat as unverified until a host-level test is recorded in this matrix | Not yet |

## File import fallback

When a provider cannot complete the OAuth flow or its connection is revoked, the person can still
use the existing file import/Vault upload and manual bill draft flow in the app. Partner evidence
is stored separately and never creates or posts a bill without the person's review and acceptance.
Re-enabling the provider needs a new owner consent; old tokens, cached answers, jobs and status
links stay refused.

## Revocation and safety boundaries

- Revocation in Settings marks the grant revoked, increments its token version and clears its
  code and refresh hashes. Existing access and refresh tokens, cached report answers, status
  cursors/links, review-sandbox drafting attempts and any job using the grant context are refused.
- Partner credentials (`lfp_`) are refused by person sign-in, API key and sandbox assistant
  middleware; person JWTs, API keys (`lf_`) and assistant tokens (`lfa_`) are refused by the
  partner surface.
- Consent, re-consent and revocation write audit-log entries naming the actor, client, grant and
  permissions. The daily retention sweep deletes partner evidence past its 90-day `retainUntil`
  date (legal holds stop pruning).
- The stateless MCP endpoint accepts `POST` only; `GET` and `DELETE` answer `405 METHOD_NOT_ALLOWED`.
- The profit-and-loss answer carries `books: "posted"` with its `period`, `basis` and `currency`: the
  figures are the saved books, never a person's unaccepted draft (C04).
- The partner surface has no accept, approve, post, pay, delete or period-close operation. A bill
  proposal is a `status: draft` step in the consenting person's sandbox; only a signed-in person
  can accept, edit or reject it in the existing review screen.
- Accountants and bookkeepers keep the existing person review and acceptance flow; handoff of
  partner evidence to the accountant queue is not added in this section (E10 remains separate).
