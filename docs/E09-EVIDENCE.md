# E09 evidence: outside assistant over the published MCP endpoint (#1470)

One outside-assistant story runs against the real routes and PostgreSQL test database with the
sample company, fictional transactions and no live site, database, assistant or provider key.
The test double is the official MCP SDK client (`Client` + `StreamableHTTPClientTransport`) using
only an owner-issued connection key as `Authorization: Bearer lfk_...`, exactly as another
company's app does.

- Test: `src/tests/outside-assistant-e09-postgres.test.ts`
- Endpoint: `POST /api/v1/agent/v1/mcp` (streamable HTTP, stateless JSON, protocol `2025-06-18`)
- Keys: owner creates them in Settings > Connected apps; only the key fingerprint is stored;
  Revoke clears the usable fingerprint at once.
- Scopes (`PARTNER_OPERATION_NAMES`): `capabilities.read`, `reports.read`, `books.read`,
  `evidence.submit`, `bills.propose`, `drafts.prepare`, `drafts.record`, `work.request`,
  `support.report`, `status.read`. Connection keys default to `capabilities.read`,
  `reports.read`, `status.read`; `drafts.record` is never issued to a connection key.
  MCP `tools/list` is filtered to the granted operations; invoking an ungranted tool is still
  refused by `requireAgentOperation`.

## Proofs and results

All six passed on 25 Dec 2026:

1. **Reports-only key reads only its reports.** A key with the default scopes lists the report
   tools but not books reads, prepare, bills, evidence or work requests. Its profit-and-loss
   report returns the sample company's `70000` and not the other sample company's `31000`.
   Calling `ledgerflow_list_records` is refused with `OPERATION_NOT_GRANTED` (`books.read`) and
   `ledgerflow_propose_bill` is refused with `OPERATION_NOT_GRANTED` (`bills.propose`).
2. **Key with no bills scope cannot prepare a bill, with a clear refusal.** A key with
   `books.read` but no `drafts.prepare` or `bills.propose` sees the books-read tools and not the
   bill tools. `ledgerflow_prepare` is refused with `OPERATION_NOT_GRANTED` and
   "This grant does not include drafts.prepare"; `ledgerflow_propose_bill` is refused with
   "This grant does not include bills.propose". No bill is created.
3. **Revoked and expired keys are refused at once.** After the owner revokes a key, the very next
   MCP call is `401` (`AGENT_TOKEN_INVALID`, the same answer as any unknown key). A key whose
   end date has passed is refused on the next call with `401` `AGENT_GRANT_EXPIRED`.
4. **Over the per-day limit is refused and says how much is left.** A key limited to two requests
   a day sees `left.requests: 1` after its first call, succeeds on its second, and its third call
   is refused with `429` `GRANT_BUDGET_EXCEEDED`:
   "This grant reached its daily request budget: 0 of 2 requests left today",
   details `{ limit: 2, kind: 'requestsPerDay', used: 2, remaining: 0 }`, `retryable: true`.
   Evidence and proposal budgets use the same remaining-count shape.
5. **A request naming another company is refused.** A key with `drafts.prepare` sends a
   `journal.create` step whose input names the other sample company's `workspaceId`. The call is
   refused with `422 INVALID_INPUT`, "This connection works in one set of books only. Leave the
   id of the books out.", details `{ step: 0, field: 'transaction.workspaceId' }`. The other
   company is unchanged and no draft is saved.
6. **Every refused call is logged for the owner with key name and time.** Every refusal above
   writes an `AGENT_REQUEST_REFUSED` audit row for the workspace owner with `details.keyName`,
   `details.clientName`, `details.code`, `details.message` and the timestamp. The owner's
   "Who did what" endpoint (`/api/v1/workspaces/:workspaceId/who-did-what`) returns one history
   row per refused call, naming the key and showing the time.

## Gaps found and fixed

- **Daily limit refusal had no remaining count.** `consumeAgentGrantBudget` said only that the
  daily budget was reached. It now includes `used` and `remaining` in the error details and says
  "N of M ... left today" in the message for requests, evidence and proposals. English, Hebrew
  and Spanish server-answer rows were updated.
- **Refused calls were not fully logged for the owner.** Only the latest `lastError` on the grant
  was kept, and revoked/expired auth refusals were skipped by the error handler and MCP catch.
  Every refusal now writes an append-only `AGENT_REQUEST_REFUSED` audit row with the key name and
  time (never the key secret), including auth refusals. Revocation keeps only the old key's
  fingerprint in `revokedKeyHash` so a refused use of that exact revoked key can be logged while
  callers still get the same generic answer as for an unknown key.
