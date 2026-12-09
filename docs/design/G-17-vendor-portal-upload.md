# G-17: vendor portal bill upload — security design (review before code)

Issue #1207. A vendor sends a bill (PDF or photo) through a link the workspace gave them. The file lands in an
**inbox** in the workspace. Staff accept it (which starts a **draft** bill through the existing bill command)
or reject it. **Nothing a vendor sends is ever posted to the books on its own.**

This note is the security review the tracker asks for. Code follows it in small PRs (listed at the end).

## 1. The link (token)

- **Shape:** `vup_` + 32 random bytes, base64url (43 characters). Made with `crypto.randomBytes`, never from ids.
- **Stored as a hash only:** the database keeps `sha256(token)`, never the token itself. The full link is shown
  **once**, when it is made (like an API key). A lost link is replaced, not recovered.
- **Scope, fixed at creation:** one workspace, one vendor. The workspace and vendor of an upload always come from
  the token record, never from anything in the request.
- **Lifetime:** expires after 90 days by default (owner can choose 7–365). Can be revoked at once.
- **Who manages links:** owner or accountant, signed in as a person (no API key), through two registered commands,
  `vendor.portallinkcreate` and `vendor.portallinkrevoke` (one dot, like `portal.linkcreate`), each with an audit line.
- **Lookup:** by the hash, in one indexed read (`findLiveVendorLink`). Unknown, expired and revoked links, and links
  whose vendor was deleted, merged away or blocked, all give the **same 404**, so a guesser learns nothing. The
  lookup also refuses a malformed token; the upload route checks the shape first and answers 400 (§2).

## 2. The upload endpoint

`POST /api/v1/public/vendor-upload/:token` — no sign-in, no cookies (so no CSRF exposure), same-origin only.

| Check | Rule |
|---|---|
| Token shape | regex checked first; a malformed token is a 400 before any read |
| Body size | 4.4 MB request limit on this route only (a 3 MB file after base64): the site runs as a Vercel function, which refuses any request over 4.5 MB before the app sees it. The body is read only after the token, the per-IP limit and the link are checked |
| File type | **PDF, JPEG, PNG or WebP only**, decided from the bytes (`assertStorableFile`, magic numbers), never from the name or the declared type |
| File name | `assertStorableName`; stored name is sanitised; the original is kept only as text |
| Other fields | optional `invoiceNumber` (≤ 64 chars), `amountText` (≤ 32), `note` (≤ 500), all plain text, never parsed into money |
| Rate limits | 20 uploads per link per hour, 60 per client IP per hour, on the shared public limiter |
| Quota | at most 50 pending inbox items per vendor; at most 200 MB of pending files per workspace |
| Duplicates | the file's SHA-256 within 30 days for the same vendor returns the existing item (idempotent, no second copy) |
| Response | `{ received: true, reference }` only — never workspace names, ids or anything else |

The route never reads or writes `transactions`, `bills` or any ledger table.

**As built (step 2, `src/server/routes/vendorUploadRoutes.ts`, `src/server/services/vendorUploadService.ts`).** The
body is JSON: `fileName`, `fileUrl` (the file as a base64 `data:` address; an `https:` link is refused) and the
three optional text fields; anything else in it is not read. Answers: **201** a new upload, **200** the same file
again (same reference), **400** a malformed token or body, **404** a dead link, **413** a file over 3 MB or a body
over 4.4 MB, **415** any other file type or a file whose bytes are not what it says, **429** a rate limit
(`RATE_LIMIT_EXCEEDED`, with `Retry-After`) or a full inbox (`INBOX_FULL`). The per-IP limit is counted before
the link lookup, so guessing links uses it up too; an IPv6 client is counted by its /64. A long file name is cut
in its stem, never its extension, and the cut name is checked again. The route is registered before the API request logger, and
the access log keeps only the route pattern, so no log line holds the token.

## 3. The inbox (staging)

A new collection `vendorUploads`, one row per upload:
`workspaceId`, `vendorId`, `linkId` (the token record), `status` (`pending` · `accepted` · `rejected`),
the stored file (`documentId`: a `documents` row tagged `inbox` and `vendor_portal`, `source: 'vendor_portal'`,
linked to the vendor, like Gmail's inbox files), a short random `reference` the vendor can quote, `sha256`, `size`, `type`,
the optional text fields, `receivedAt`, and on decision `decidedBy`, `decidedAt`, `reason`, `billId`.

- Row-level security: readable only by members of the workspace; **no browser writes** (server only), like the
  other ledger-adjacent tables.
- **Accept** (`vendorupload.accept`, owner · accountant · bookkeeper, people only): creates a **draft** bill
  through the existing bill command with the file attached and the vendor set; the vendor's text fields are
  shown as hints, never copied into amounts. The draft is reviewed and posted like any other bill.
- **Reject** (`vendorupload.reject`): keeps the row with the reason; the file is deleted after 30 days.
- Every upload, accept and reject writes an audit line (the actor of an upload is the link id, not a user).

**As built (step 3, `src/server/commands/vendorUploads.ts`).** Accept runs `bill.create`'s own prepare and commit
inside the same transaction, so the draft gets every check a bill gets (the books need their Accounts Payable and
cash accounts, as for any bill). The draft is dated today in the workspace's time zone, due the same day, amount 0,
in the books' currency (left out, never defaulted, if the workspace has none), and carries
`metadata.vendorUpload` (upload id, document id, reference, and the vendor's three text fields as `hints`). The
inbox document is re-linked to the bill. Reject stores the reason and sets `deleteAfter` on the document 30 days on;
the job that deletes such files is still to come (step 4). Accept writes the bill's own `BILL_CREATED` audit line
and a `bill.created` event, as `bill.create` alone would. Both refuse a decided upload (409), an upload of another
workspace (404) and a viewer; accept also refuses (409) when the vendor is gone or blocked (checked again inside the
transaction), and the upload can then be rejected.
Flo cannot draft either decision.

## 4. What is logged

The token never appears in logs, errors or audit lines: only the link id and the first 6 characters of the hash.
Request logs for this route drop the path parameter.

## 5. Tests the code must carry

1. A valid link stores one pending inbox row with the right workspace and vendor, and nothing in the ledger.
2. Unknown, expired and revoked links: identical 404, no row.
3. A file that is HTML / SVG / a program / a fake PDF (`%PDF` after other bytes) is refused; nothing stored.
4. Over the limit (3 MB file, 4.4 MB body): 413, nothing stored.
5. Rate limit and quota: the 21st upload in an hour and the 51st pending item are refused.
6. Same file twice: one row, same reference.
7. A `workspaceId` or `vendorId` sent in the body is ignored.
8. Accept creates a **draft** bill only; reject leaves no bill; both need a signed-in person with the role.
9. Cross-workspace: staff of workspace B cannot see or decide workspace A's inbox.
10. The token is not in any log line or audit row.

## 6. Build order

1. Migration: `vendorPortalLinks` (hash, workspace, vendor, expiry, revoked) and `vendorUploads`, with RLS and
   no browser writes. Commands to create and revoke links.
2. The public upload route with all checks in §2, and tests 1–7, 10.
3. Accept / reject commands and tests 8–9.
4. Screens: the link dialog on the vendor page (AI #6's lane) and the inbox list.

## 7. Defaults taken (owner can change; see FOR_YOU)

- Link lifetime 90 days; file limit 3 MB (was 10 MB in review: Vercel's 4.5 MB request limit; larger files need uploads straight to storage, later); PDF / JPEG / PNG / WebP only.
- No e-mail to staff on each upload (the inbox shows a count); can be turned on later.
- No virus scanning service: the content check refuses pages, scripts and programs, but is not an antivirus
  (same as every other upload today, see FOR_YOU "virus scanning").
