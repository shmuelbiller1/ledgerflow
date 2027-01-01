# Permission-map debt (separate list)

**Status:** known structural debt under the design in [PERMISSION_MAP.md](PERMISSION_MAP.md). This list does not weaken any current check. Each item needs its own change after PR #2148.

1. **Policy is spread over guards.** `requireLedgerWriter`, `requireWorkspaceRole`, `requireAdmin`, `requireAdminStepUp`, `authorizeWorkspace`, `partnerPolicy`, `requiredApiKeyScope`, assistant tool filtering and command metadata each make part of the decision. No single call answers every action.
2. **Route metadata is partly inferred.** `requiredApiKeyScope` falls back to path fragments for routes outside the command registry. `authorizeWorkspace` also applies role checks from HTTP method and URL shape. A renamed route can change the effective rule without a declaration.
3. **Authorizations are not all transaction-bound.** Some services recheck membership or role inside the write transaction; others rely on the route check. A concurrent role removal, suspension or grant revocation can sit between admission and commit.
4. **Scheduled jobs have no per-action policy entry.** `jobRegistry` lists jobs and `cronRoutes`/`standaloneScheduler` start them as a trusted system actor. Tenant selection and per-job authority still need review and declaration.
5. **Delivery recovery can reuse old context.** Outbox and background workers retry queued work. The queue does not yet carry one standard principal-and-action record that is re-authorized on every attempt.
6. **Identity schemes have separate verifiers.** Supabase, API key, Flo assistant token, external-assistant token/key and cron secret use separate middleware. Scheme separation is useful, but their resulting principals are not yet one normalized type checked by one policy function.
7. **Browser database rules are a second policy source.** Supabase RLS and SQL functions enforce tenant rules separately from the server permission map. Parity tests cover selected paths, not every table or RPC.
8. **Inventory evidence is discovery plus selected review.** `authz-inventory.json` records candidates and fingerprints; it does not prove effective target-record authority. Reviewed coverage is manual and covers only named assertions.
9. **Legacy compatibility paths remain.** Some older routes still carry their own checks and response formats beside the command path. They need parity tests before removal, not new exceptions.
10. **Admin step-up is route-listed.** Fresh two-step checks are attached to named routes one by one. They should become a declared assurance requirement on the action once the shared decision layer is in use.
