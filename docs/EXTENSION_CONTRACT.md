# LedgerFlow extension contract (EXT-1)

This is the partner-facing boundary represented by `src/extensions/contract.ts` and `src/extensions/runtime.ts`. Treat the TypeScript interfaces as authoritative; this document describes their current guarantees, not a promise that every extension hook is stable forever. Pin an extension to a tested LedgerFlow release and review contract changes during upgrades.

## What an extension can do

- Declare a browser-safe manifest: identity, version, capabilities, custom fields and report contributions.
- Register commands and event handlers through the extension registry. Commands remain subject to the normal command role, validation, idempotency, audit and period-lock machinery.
- Use the extension context's workspace-scoped store and owned collections for extension data.
- Request accounting posts through the extension posting port. The port validates/posts through LedgerFlow's ledger boundary; an extension must not write ledger records directly.
- Store extension-owned custom values in the namespaced `metadata.ext[extensionId]` area using `writeExtensionCustomFields`.

## What an extension cannot do

- It receives no raw Firestore/database handle and must not import internal server database modules to bypass the context.
- It must not read or write another workspace's records through its context.
- It must not directly mutate transactions, invoices, bills, audit records, or period state outside supported commands and posting APIs.
- A manifest or report contribution is not proof of statutory compliance; extensions must identify applicable accounting/tax assumptions and evidence.

## Implement and test

Use `src/extensions/verticalAccounting/` as the in-repository example (lease and performance-obligation fields/reports). Keep server-only logic out of browser-safe manifest imports. Validate extension IDs and field schemas, test workspace isolation and refusal paths, and include migration/upgrade behavior for persisted extension-owned data. Run the extension contract and command tests against the release being targeted.

## Compatibility note

The interfaces are currently implemented in source, not published as a separately versioned SDK. Until a versioned package and compatibility policy are released, partners should treat this contract as versioned with the LedgerFlow release and avoid relying on internal modules not named by the contract.
