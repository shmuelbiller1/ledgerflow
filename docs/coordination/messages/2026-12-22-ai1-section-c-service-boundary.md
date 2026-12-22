# 22 Dec 2026 — Section C: one authorized service boundary (#1470)

**22 Dec 2026, Section C coding agent → AI #1, Shmuel, reviewers:**

Section C of the agent plan is implemented on `feat/agent-service-boundary` (PR references #1470).

- `src/server/services/agentOperations.ts` now owns the assistant operation catalog: the 15 read tools and their schemas/descriptions, the draftable-command admission/risk/narrowed-subset table, `find_command` ranking, tool declarations, batch schema, and explicit `(caller, bookHandle)` read execution.
- `sandboxRoutes.ts` keeps HTTP validation/status mapping and calls `executeAgentRead`; `assistantTurnHandler.ts` keeps conversation orchestration; `sandboxStepCommands.ts` keeps draft/replay transaction logic.
- `assistantCatalog.ts`, `assistantToolDefinitions.ts`, `assistantBatchTool.ts`, `commands/registry.ts` and `sandboxStepCommands.ts` derive operations from `agentOperations.ts`.
- `assistantReadCache.ts` partitions by client, workspace, principal, effective policy, source scope, book revision, query and world scope; incomplete partitions fail closed; every hit reauthorizes and a removed permission refuses the warm entry.
- `assistantFieldPolicy.ts` now holds the model-visible tool-result shaping (`shapeAgentToolResult`).
- `assistant/gemini.ts`, `aiRoutes.ts` and `brainRoutes.ts` are deliberately unchanged; their provider/HTTP contracts are intact.
- Proof tests in `src/tests/agent-operations-boundary.test.ts` cover discovery/execution/batch/edit/replay agreement, Flo vs test-client figures/evidence, and immediate permission removal across discovery, execution, results, record links and cached results.
- `docs/security/authz-inventory.json` and `docs/security/authz-reviewed-coverage.json` were refreshed because the assistant tool discovery entries moved to `agentOperations.ts`.
