# Path A seller provisioning (#1319)

_Status: implemented as a workspace-scoped seller key/person command. No plan, price, charge,
client user or invite is created._

## Flow

1. A seller workspace owner mints a normal workspace-scoped API key for that workspace with the
   `write:workspaces` scope (Settings → Developer / API keys), or acts as the signed-in owner.
2. Optionally the seller has a group of books they own (`groups.create`) that already contains the
   seller workspace (`workspaceGroups.workspaceIds`).
3. The seller calls `seller.provisionclient` through `POST /api/v1/commands/seller.provisionclient`
   with `{ workspaceId: <seller workspace>, input: { name, currency, groupId?, clientReference? } }`
   (header `Idempotency-Key` recommended for safe retry), or uses the "Provision client book" form
   in `SellerBillingPanel`.
4. The command creates a new independent workspace id `ws_<uuid>` with `uid` = the seller's account
   (the seller remains owner), the given name and three-letter currency, `isClosed: false`, standard
   new-workspace modules, and a server-only provenance marker:
   `provisionedBySeller: { sellerWorkspaceId, sellerUid, sellerEmail?, keyId?, clientReference?,
   provisionedAt, path: 'A' }`.
5. When `groupId` is given, the group's `workspaceIds` gains the new workspace id in the same
   transaction. The group must be owned by the acting seller and must already contain the seller
   workspace; a foreign group, a missing group or a group not scoped to the seller workspace is
   refused (403/404). A full group is refused by the existing group member cap.
6. The command writes one audit row (`SELLER_CLIENT_PROVISIONED`) naming the new workspace, seller
   workspace, group id when used, currency, key id when a key was used and path A.

## Security and boundaries

- The runner requires an owner of the seller workspace. A workspace-scoped API key can only act
  on its own scoped workspace (`WORKSPACE_SCOPE` refusal otherwise); the key must carry the
  `write:workspaces` scope, checked by `apiAuthenticate` from the command's `apiKeyScope`.
- The new workspace never receives `plan`, `bypassBilling`, `stripeSubscriptionId`,
  `subscriptionStatus`, subscription or payment fields. It starts as an ordinary Free/default
  workspace. No Stripe, billing or production data is touched.
- No client auth account, membership, invite or email is created. Adding the client's people is a
  separate explicit invite/member action.
- The route reads (`GET /api/v1/seller/clients`) are owner/accountant only and scoped to the seller
  workspace; they return safe fields and provenance, never another seller's books.

## Tests

`src/tests/seller-billing-commands.test.ts` proves: a scoped key with `write:workspaces` provisions
a KWD client book into its own group and records provenance/key id; no plan/bypass/Stripe field is
written; replay with the same operation id creates no second book; foreign groups, groups without
the seller workspace, missing groups, viewers, bad currency and keys scoped elsewhere are refused
with no workspace created.

## Limits / owner confirmation

- Whether seller keys should be allowed to provision client books commercially is an owner policy
  choice; the code requires the explicit scoped key permission and never auto-provisions.
- A seller's own workspace is not counted as a client book by metering. The seller remains owner
  of provisioned books until a future ownership-transfer flow is designed.
