# One permission policy and permission map

**Status:** design baseline for PR #2148. This page reviews the architecture before more fixes. It adds no permission and changes no accounting rule.

## The rule

Every action has one declared permission. **An action with no declaration in the approved permission map is blocked.** The block comes from the shared policy check and from CI. A new route, command, assistant tool or scheduled job cannot run only because it is reachable. It must be declared first.

The check runs before work starts. It runs again inside the write transaction when membership, role, suspension, grant or workspace state can change.

## One model

A **principal** is who is acting. An **action** is what they ask to do. A **request** adds the target workspace and the facts needed to decide. A **decision** is allow or block, with a stable code and reason.

| Principal | Identity source | Existing code to reuse |
|---|---|---|
| Person | Supabase sign-in; workspace role from `workspaceMembership` | `src/server/auth/supabaseAuth.ts`, `src/server/auth/requestUser.ts` |
| Platform admin / support | Directory-backed admin authority, fresh two-step sign-in where required | `platformAdminDirectory.ts`, `requireAdmin`, `requireAdminStepUp` |
| Flo | Sandbox-bound assistant token; live person membership is rechecked | `src/server/auth/assistantToken.ts`, assistant router and tool catalog |
| Outside assistant | Expiring owner grant (`lfp_` / `lfk_`), live grant and membership rechecked | `src/server/auth/agentGrant.ts`, `src/server/services/partnerPolicy.ts` |
| API connection | Workspace API key (`lf_`), workspace binding and declared scope | `src/server/auth/apiAuthenticate.ts` |
| Scheduled / system job | Cron secret or system job registry; declared job action and bounded workspace set | `src/server/auth/systemJobAuth.ts`, `src/server/jobs/jobRegistry.ts` |

Roles stay as they are today: workspace `owner`, `accountant`, `bookkeeper`, `viewer`; platform admin is a separate authority. A platform admin or a system job receives no workspace write power by accident. Each needs its own declared action.

A decision checks only the declared rule for that action: principal kind, workspace membership and role, key scope, grant scope, assurance or step-up, plan or entitlement limits, and automation stop. The declaration says which checks apply. The evaluator does not guess from a path name.

## Four separate jobs

1. **Identity resolution** turns a credential into a principal. It verifies the credential scheme, rejects the wrong scheme, and attaches the live identity context. It does not grant an action. Existing verifiers become thin identity adapters.
2. **Policy decisions** answer one question for one action and one principal: allow or block. One function uses the permission map. One membership rule (`workspaceMembership.ts`) is shared by server, browser projections, Flo and external assistants. No handler keeps its own list of allowed roles.
3. **Business operations** do the work after a decision. They keep the accounting invariants: balanced entries, minor units in a stated currency, period and posting locks, idempotency, concurrency and target-record workspace checks. A policy allow never replaces a domain refusal. The transaction rechecks mutable policy facts and writes the audit row in the same transaction.
4. **Delivery recovery** retries delivery, not authority. An outbox row or queued job stores the principal, action, workspace and idempotency key. Each attempt resolves permission again before an external effect. If the person left, the role changed, the grant was revoked or the account was suspended, the attempt is blocked and recorded. A system job uses its declared action and its bounded workspace selection, never a general bypass.

## Lifecycle

- **Joins:** an accepted invite or owner action writes an explicit `members` entry. Legacy `roles`-only rows keep their fallback. A new member starts with the declared role, normally viewer. An invite is not a permission.
- **Changes role:** the new role applies to the next decision and to the transaction check. No token, cache or precomputed list keeps an old role. Credentials acting for that person use the live role.
- **Is suspended:** the person and every credential acting for that person are blocked: sessions, Flo tokens, external assistant grants and API connections tied to the person. Background work skips the workspace and records why. Books are untouched. Only a declared admin action with step-up may suspend or reactivate.
- **Leaves or is removed:** membership ends at once. Credentials and grants derived from that membership stop. Queued work fails the policy check and is marked blocked. The last owner cannot leave without a transfer. Accounting records are not deleted.

## Permission map and CI

The **permission map** is the single readable list of actions and their declared permissions. Each entry has a stable action id, allowed principal kinds, required role or scope, assurance rule, tenant rule and any extra check. Existing command metadata (`roles`, `scope`, `apiKeyScope`, `peopleOnly`, `recentSignInSec`, `allowPlatformAdmin`) is the starting declaration for commands. Route guards, Flo tools, external-assistant operations and job ids are entered in the same map.

The map is built from code metadata and the existing registries. It is compared with the approved snapshot in `docs/security/authz-inventory.json` and `docs/security/authz-reviewed-coverage.json`. The existing `scripts/pins.ts` workflow stays the approval gate: a new action, a removed action or a changed rule fails until a reviewer accepts it by name. Regenerating the snapshot is never silent approval.

The permission-map review (request rows, gates and authz checks) is a generated view of this same map. It is not a second list to maintain. In CI, a new route, command, tool or job with no map entry is blocked before tests or deployment can pass.

## Convergence in PR #2148

Keep this pull request on its current scope. Do not add related features.

1. Record today's effective permissions as a parity matrix for the touched routes and commands. Use it to prove that existing legitimate work is unchanged.
2. Put one decision function and its explicit permission declarations behind the adapters used by the command runner and the repaired routes. Existing guards stay as adapters until parity is proven.
3. Point Flo, outside assistants, API connections and scheduled jobs at the same decision and map. Remove a duplicate role check only after its tests move to the shared check.
4. Before merge, run the focused tests and real-database checks for the current scope, including wrong role, wrong workspace and no sign-in. The remaining structural debt is listed separately in [PERMISSION_MAP_DEBT.md](PERMISSION_MAP_DEBT.md).
