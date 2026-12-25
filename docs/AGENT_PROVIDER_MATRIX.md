# External assistant provider matrix (#1470 Section E)

This matrix records the external assistant clients checked against the partner grant surface.
Last verification date: **2026-12-25** for Claude Code, **2026-12-23** for the rest (focused CI tests on real PostgreSQL; re-run and update the
date when a client version or flow is re-verified).

## Surface tested

- Versioned HTTP API: `/api/v1/agent/v1` (`X-Agent-Contract-Version: 1.1`; `1.0` is still accepted
  and answered with the current version header; an unknown version is refused with
  `UNSUPPORTED_VERSION`).
- Remote MCP endpoint: `/api/v1/agent/v1/mcp`, streamable HTTP, stateless JSON responses, SDK
  `@modelcontextprotocol/sdk` 1.32.3. Supported MCP protocol versions: `2025-11-25`, `2025-06-18`,
  `2025-03-26`, `2024-11-05`; an `initialize` for another version is answered with the
  latest one listed here (the client decides); an unknown `MCP-Protocol-Version` header is refused with
  `MCP_UNSUPPORTED_VERSION`.
- Automatic sign-in (OAuth discovery and dynamic client registration):
  - `GET /.well-known/oauth-authorization-server` (RFC 8414) and
    `GET /.well-known/oauth-protected-resource` (RFC 9728), plus API aliases under
    `/api/v1/agent/v1/.well-known/...`, publish authorization, token, registration and MCP
    resource metadata for the requesting origin.
  - `POST /api/v1/agent/v1/oauth/register` (RFC 7591) registers a public client
    (`token_endpoint_auth_method: none`, no secret) with validated redirect URIs
    (HTTPS or loopback HTTP) and optional operation scope. Secured-client registration is refused.
  - `GET /api/v1/agent/v1/oauth/client?client_id=…&redirect_uri=…` returns the same public
    metadata for the consent screen. `GET /oauth/authorize` is the signed-in owner consent page;
    it calls `POST /api/v1/agent/v1/oauth/authorize` after approval and redirects with `code`,
    `state` and `grant_id`.
  - PKCE S256 is required for the standard OAuth flow. `POST /api/v1/agent/v1/oauth/token`
    accepts JSON or `application/x-www-form-urlencoded`; a registered public client does not need
    to send `grant_id` or `client_id` because both are derived from the one-time code or refresh
    token. Tokens are 15-minute `lfp_` bearer tokens with rotating 30-day refresh tokens. The
    token and registration endpoints are cookie-less and do not require the browser CSRF header.
- Manual owner consent in **Settings > Developer > Connected external assistants** remains
  available as a fallback. It registers a client and issues a one-time authorization code
  (10 minutes); the form does not send a PKCE challenge, so grants made there use the
  `authorization_code` flow without PKCE. Clients that require PKCE use discovery/registration
  and the consent page or API.
- Scope: the grant's chosen operations, derived on every request from the declared partner
  operations, grant, token scope, the person's current workspace role, the partner policy and the
  workspace's effective plan limits. Default consent is the minimal read subset
  (`capabilities.read`, `reports.read`, `status.read`); `evidence.submit`, `bills.propose`,
  `work.request`, `books.read` and `drafts.prepare` require explicit consent (`bills.propose` also requires `evidence.submit`).
  Owner decision continued from #1523: no plan gate is applied in this section; the explicit plan
  table maps every current plan to the same operation set.
- Reports and reads: the four contract reports (`profit-and-loss`, `balance-sheet`,
  `trial-balance`, `cash-flow`) read through the typed report/balance readers with per-report
  parameter allowlists. Reports expose only granted `totals` fields by default and never return
  individual records.
- Reading the books (`books.read`, chosen by the owner): lists, single records, search and the full reports, through the
  same reader Flo uses, at most 1,000 rows an answer. Tax and identity numbers, bank details and payroll are never in an
  answer, long numbers inside typed text are cut, and none of them can be guessed through a filter, an order or a search.
- How the books work: the first answer (`capabilities`, field `model`) says that every line carries a value of each label the
  books keep, where a label goes in each action, and gives an example with these books' own labels. `by-label` and
  `balance-sheet-by-label` are reports too. A new value of a label can be prepared; a new label is added by a person.
- Preparing work (`drafts.prepare`, chosen by the owner): the app finds an action by plain words and sends up to 50 steps at
  once. They wait in one draft for each connection, marked with the app's name, until a person accepts, changes or drops
  each one. Left out: actions that need the person's second step, deleting and removing, payroll and employees, closing or
  opening a month, and the settings of the books (labels are allowed). One connection works in one set of books only,
  and the owner can keep it to some kinds of work (sales, purchases, payments, bank, entries, stock, projects, details).
- Work requests and schedules: an outside app can ask the consenting person to review evidence or
  prepare a draft bill (`work.request`), optionally daily/weekly/monthly in UTC. Saved work
  requests are idempotent and visible in owner settings; owners can pause, resume or delete a
  schedule. A due schedule runs once per slot and only creates a reminder or a draft proposal; it
  never accepts, posts or pays, and a new draft counts against the app's daily allowance.
- Files and bills (`evidence.submit`): one file can hold several bills (`sourceRef.subdocumentId`, a name for each), and one
  bill can have several files (`moreFiles`: a second page, a delivery note; at most 20). A page sent again as a bill of its
  own is refused with `EVIDENCE_CONFLICT`, and so is issuing such a bill in the books. A page that belongs to two bills is fine:
  the number, or without one the amount, tells them apart. Files that come later are added until the bill is prepared.
- Accountant handoff: an owner can hand unresolved proposed partner evidence to one named
  workspace accountant (`POST/GET/DELETE /api/v1/workspaces/:workspaceId/accountant-handoffs`).
  The handoff creates a separate projection sandbox owned by the accountant. The original owner
  step is refused while the handoff is active; the accountant opens the
  copy and presses Accept or Reject (that takes the item's single claim), and the decision is reflected in partner status. Revoking the handoff, handoff expiry
  or revoking the source grant blocks access.

## Matrix

| Client | Tested version | Plan | OAuth flow | Scope tested | Supported operations | Known limitations | Last verified |
| --- | --- | --- | --- | --- | --- | --- | --- |
| LedgerFlow partner sample client (generated `sdk/partner-client.generated.ts`, HTTP) | 1.0.0 | Any workspace plan; no plan gate is applied in this section (see owner decisions) | Manual authorization code + PKCE S256; refresh token rotation; discovery and dynamic public-client registration via generated helper/fixtures | Explicit all eight operations; default read subset also tested | Capabilities, all four permitted reports with per-report parameters (`totals` fields), evidence submission (idempotent, duplicate detection), draft bill proposal into the person's review sandbox, work requests with optional schedules, reading the books, preparing drafts, status list (opaque cursor) and status links | Only granted report fields (`totals` by default); one draft proposal per evidence; no accept/approve/post/pay; no delete or period close; partner cannot satisfy two-step sign-in so workspaces with `requireTwoStep` refuse writes and cached reads; manual Settings consent is non-PKCE (use discovery/consent page or API for `authorization_code_pkce`) | 2026-12-23 |
| LedgerFlow partner MCP client (SDK streamable HTTP, stateless JSON) | `@modelcontextprotocol/sdk` 1.32.3; protocol `2025-06-18` and `2025-11-25` negotiation | Same as HTTP | Same `lfp_` bearer grant token on every MCP request (token obtained from discovery/registration/authorize or manual consent) | Explicit all eight operations; tool list is filtered to the grant's operations and current role/sandbox admission | `ledgerflow_capabilities`, `ledgerflow_report_profit_and_loss`, `ledgerflow_report_balance_sheet`, `ledgerflow_report_trial_balance`, `ledgerflow_report_cash_flow`, `ledgerflow_list_records`, `ledgerflow_get_record`, `ledgerflow_search_records`, `ledgerflow_read_report`, `ledgerflow_find_action`, `ledgerflow_prepare`, `ledgerflow_submit_evidence`, `ledgerflow_propose_bill`, `ledgerflow_request_work`, `ledgerflow_list_status`, `ledgerflow_get_status` — each calls the same shared service as HTTP | Stateless JSON mode only (no SSE resumability/sessions); tool errors use MCP `isError: true` with structured JSON; no MCP resource or prompt endpoints; idempotency key is a tool argument (defaults to the request correlation ID) | 2026-12-23 |
| Registered OAuth public client (local compatibility test, discovery → registration → authorize → form token → API/MCP) | Test fixture `lfapp_…`; standard authorization code + PKCE S256, form-urlencoded token exchange, refresh rotation | Same as HTTP | Automatic discovery, dynamic registration, consent page/authorize endpoint, standard token endpoint without `grant_id`/`client_id` | Explicit all eight operations | Same contract as HTTP and MCP | Verified with the local fixture and generated request/response fixtures, not against a vendor-hosted connector | 2026-12-23 |
| **Claude Code** (the real product, not our own test app) | 2.1.358; it asks for protocol `2026-07-28` first, gets `MCP_UNSUPPORTED_VERSION`, and goes on with `2025-11-25` | Not plan-gated in this section | Its own: `claude mcp add --transport http`, then `claude mcp login`. It found the sign-in page, registered itself, went to the approval address, came back on this computer with code and state, and swapped the code for its key | It asks for all nine; the approval page ticks only the reading ones beforehand and marks the others as asked for | Connects ("✔ Connected") by its own sign-in and with a given key; without either it says "Needs authentication" | Local server, made-up books, 25 Dec 2026. The approval was sent as the page sends it, not clicked. Not tried: a conversation in which it uses the tools, the live address, renewing after 15 minutes | 2026-12-25 |
| **Claude on the web** (custom connector, claude.ai) | Not shown by the app | Free plan | Its own: the owner pasted the address from Settings > Developer, signed in and pressed Allow; no code to copy | All nine | On the live site with empty test books: capabilities, profit and loss, trial balance, lists, finding an action, and three drafts of 11 steps; the owner accepted them all, and every report agrees | The search missed everyday words ("add a supplier bill"); an invoice asked to be checked again only because its accounts had just been accepted, and the refusal did not say which step to open; a payment did not name its customer. All fixed in the next pull request | 2026-12-25 |
| Other external assistants (Claude desktop, ChatGPT, Cursor, other MCP hosts) | **Not live-tested in this repository** | Not plan-gated in this section | OAuth as above (host must follow RFC 8414/9728 discovery, RFC 7591 registration, PKCE S256 and custom authorization/token endpoints; the owner can also supply the `lfp_` token directly) | Not verified per host | Same contract as above | Provider-specific connector setup, redirect handling, UI, client-side PKCE and token storage are not verified here. **Shmuel decision / host-level test needed before claiming live support.** Treat as unverified until a host-level test is recorded in this matrix | Not yet |

## File import fallback

When a provider cannot complete the OAuth flow or its connection is revoked, the person can still
use the existing file import/Vault upload and manual bill draft flow in the app. Partner evidence
is stored separately and never creates or posts a bill without the person's review and acceptance.
Re-enabling the provider needs a new owner consent; old tokens, cached answers, jobs and status
links stay refused.

## Revocation and safety boundaries

- Revocation in Settings marks the grant revoked, increments its token version and clears its
  code and refresh hashes. Existing access and refresh tokens, cached report answers, status
  cursors/links, saved schedules, review-sandbox drafting attempts, active accountant handoffs and
  any job using the grant context are refused.
- Partner credentials (`lfp_`) are refused by person sign-in, API key and sandbox assistant
  middleware; person JWTs, API keys (`lf_`) and assistant tokens (`lfa_`) are refused by the
  partner surface.
- An owner can stop everything that works by itself with one button (Settings → Schedule, and Settings → Developer above the
  connected apps; `workspace.automationstop`). Connected apps can then only read and get `AUTOMATION_STOPPED` for anything else, no
  app connects and no key is made, and Flo, the bank matching, the nightly preparation, an app's own schedule and the nightly
  collecting from connected services wait. A save that has begun is finished or not made, never half. Receipts, drafts and status
  stay readable. No single switch is changed, so ending the stop brings back what was on; what was revoked meanwhile stays revoked.
  Not stopped: repeating invoices and bills, reminders, new bank lines, and API keys (they are revoked in their own list).
- Consent, re-consent and revocation write audit-log entries naming the actor, client, grant and
  permissions. The daily retention sweep deletes partner evidence past its 90-day `retainUntil`
  date (legal holds stop pruning).
- The stateless MCP endpoint accepts `POST` only; `GET` and `DELETE` answer `405 METHOD_NOT_ALLOWED`.
- Report answers carry `books: \"posted\"` with their period, basis and currency: the figures are
  the saved books, never a person's unaccepted draft (C04).
- The partner surface has no accept, approve, post, pay, delete or period-close operation. A bill
  proposal is a `status: draft` step in the consenting person's sandbox; only a signed-in person
  can accept, edit or reject it in the existing review screen, or a named accountant with an
  explicit, active handoff and the single decision claim can decide the accountant projection.
  An outside app can never claim or decide a handoff item.
