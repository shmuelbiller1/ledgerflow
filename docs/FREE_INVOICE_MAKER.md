# Free invoice maker and main invoicing: one path

_Updated 21 Dec 2026 (job 1: public server PDF and email)._

`/make-invoice` is a public entry point into the same invoice model as Sales → Invoices.

## What is shared

- **Model and draft**: `toInvoiceDraft()` (`src/lib/freeInvoice.ts`) produces a normal draft `Invoice`
  with the same v2 fields the main invoice form saves (`amountCents`, `lineSumCents`, `taxAmountCents`,
  `taxInclusive: true`, `taxVersion: 2`, `pricesIncludeTax: false`, `taxBreakdown`).
- **Line arithmetic**: `lineAmount()` calls `lineAmountCents()` from `src/lib/invoiceLines.ts`.
- **Tax**: `freeInvoiceTotals()` calls `documentTotals()` in `src/areas/tax/domain/taxCodes.ts` with
  `percentRateCode()`. The main form uses the same `documentTotals` and `customRateCode`. The tax
  percent display/storage helpers (`taxPercentShown`, `taxPercentStored`) are shared too.
- **Currency**: both forms use `WORLD_CURRENCIES` (`src/lib/currencyMinorUnits.ts`) and the same
  `currencyDigits()` minor-unit rules (JPY 0 decimals, KWD 3).
- **Server PDF**: the public route calls the same `generateDocumentPdf('invoice', …)` from
  `src/server/services/pdfService.ts` (with A4/Letter paper, the document's currency minor units, the
  same line rows, subtotal/discount/tax parts/total summary and the same company/recipient layout)
  that the workspace invoice PDF route calls. The public record carries no internal id, no token and
  no payment QR, so a forwarded PDF never leaks the capability link.
- **Server email**: the public route calls the same invoice template resolver
  (`resolveTemplate('invoice')`), the same text/HTML renderer (`renderEmail`) and the same mail
  transport (`sendMail` in `src/server/services/mailer.ts`, i.e. the same Resend/Postmark/SendGrid
  provider path and test transport) that `documentEmailService.emailInvoice` uses for a workspace
  invoice. It attaches a PDF made by the same `generateDocumentPdf` call. It does **not** call
  `emailInvoice` itself because that function owns workspace records: membership role, approval and
  two-person checks, invoice status/payment-token writes, copy marks and the workspace send log have
  no meaning for an account-less public invoice. The public email log is written on its own record.
- **Numbering**: the maker's number is kept by `InvoiceModal` (`keepsOwnNumber`), as the printed
  invoice already carries it; a normal Sales invoice takes the next number from the workspace series.

## Moving into real books

- Signed in: "Save this and track who paid" stores the draft for that person and workspace and opens
  it in Sales as a normal invoice form. Saving uses the main invoice save, posting, PDF preview and
  email dialog.
- Guest: the draft opens in the sample company. If an unclaimed guest draft is still in this browser
  when the person is signed in and has a workspace, Sales shows **Open the free invoice in these
  books**; that explicit action claims it for the signed-in person and workspace (never automatic).
- Saving or closing inside the sample company does not copy sample-company data to a real account.

## Public server-side PDF and email (job 1)

Routes (`src/server/routes/publicFreeInvoiceRoutes.ts`, service
`src/server/services/freeInvoiceService.ts`):

| Step | Route | What it does |
|---|---|---|
| Save | `POST /api/v1/invoices/public/free` | Validates the strict public payload (no workspace, status, metadata or other hidden fields; max 200 lines and bounded text), runs the shared `freeInvoiceProblem`/`toInvoiceDraft` rules, stores one server record in the server-only `publicFreeInvoices` table and returns a one-time `free_` capability token with its 30-day expiry. |
| PDF | `GET /api/v1/invoices/public/free/:token/pdf` | Token-gated; returns the PDF from `generateDocumentPdf` (or `?format=json` with base64, like the main PDF route). Supports `?paper=a4|letter`; unknown paper is refused. |
| Email | `POST /api/v1/invoices/public/free/:token/email` | Token-gated; sends to the customer email stored when the invoice was saved, never to an address supplied on the email request. One send per token, with daily per-recipient and global caps. Clear 400 when no email was saved, clear 503 when no mail provider is configured. |

The UI (`src/components/public/FreeInvoiceMaker.tsx`) keeps browser print and "Save this and track
who paid", and adds **Download PDF from server** and **Email invoice** plus an optional customer email
field. It reuses one saved token while the form is unchanged, and the page copy states that server
PDF/email sends the typed invoice data to the server while printing stays in the browser.

### Security and data boundaries

- A public save has **no workspaceId, no tenant data, no posting, no accounting entry and no
  numbering allocation**. It cannot read or affect any workspace record.
- The token is `free_` + 32 random bytes (256 bits) as hex; only its SHA-256 (`tokenHash`) is stored,
  plus a short hash prefix. Records are looked up only by hash, never listed, and the plaintext token
  is returned once to the saver (and appears only in the customer's emailed PDF link).
- Malformed, unknown and expired tokens all answer the same `404 {"error":"Invoice not found"}`.
- The email route accepts only an empty strict JSON object (`{}`); a request that tries to choose or
  override a recipient is refused with 400 and sends nothing. Saved addresses that bounce/report spam
  in the shared email event log are refused with 409.
- Email abuse caps: each `free_` token gets **one** email send; a second send is refused with 409
  `This invoice has already been emailed.` and sends nothing. A recipient address can receive at
  most **3** public free-invoice emails per UTC day, and all public free-invoice emails share a
  global cap of **100** per UTC day. Both daily caps use the existing server-only PostgreSQL
  `rateLimitEntries` store (`SharedRateLimiter`), so the check is atomic and works across server
  instances. A cap refusal returns one uniform 429 `{ "error": "This invoice could not be emailed
  right now. Please try again later." }` with no mention of the token or address. If the cap store
  is unavailable, the send fails closed with 503 `Email sending is temporarily unavailable. Please
  try again later.` and nothing is sent. The one-send claim itself is an atomic record transaction so
  concurrent retries cannot send twice.
- Rate limits: the mount uses `publicInvoiceLimiter` (30/min per IP); this router adds a 20/min
  per-IP write limit for save/email and a 10/min per-IP PDF limit (same as workspace PDF generation).
  Request bodies use the global 1 MB JSON limit; schema and line/text limits reject oversized forms.
  The email caps are in addition to these limits and to the suppression list; no captcha or sign-in
  is required.
- Responses set `Cache-Control: private, no-store`; the PDF route sets `nosniff` and an inline
  filename from the printable invoice number only (not the internal record id).
- The record expires after 30 days: PDF and email stop working at expiry. The daily `retention`
  job runs `purgeExpiredPublicFreeInvoices` (`retentionService.applyRetention`) and deletes expired
  rows in bounded batches; a live row is kept.

### Limits and follow-ups

- Public free-invoice email limits: 1 send per token, 3 per recipient per UTC day, 100 in total per
  UTC day, 20 requests/min per IP on save/email, 30/min per IP on the mount, and the shared
  bounce/complaint suppression list. The caps fail closed when their store is unavailable.
- Expired rows stop answering at once and are deleted by the next daily `retention` run (up to
  the batch limit per run; the next run continues).
- The public email path uses the built-in invoice template (no workspace template customisation,
  approval, two-person rule, copy mark or payment link, because there is no workspace or payable
  invoice).
- The saved record is not an accounting document; the customer cannot pay it online or edit it after
  saving (a changed form saves a new record and token). To track payment, save it into real books.
- Database: new server-only table migration `20261221000003_public_free_invoices.sql`; the integrator
  must add `publicFreeInvoices` to `KEPT_AFTER_WORKSPACE_PURGE` in `src/constants/collections.ts`
  (classify it as not workspace data), add it to the server-only checks in `supabase/tests/rls.test.sql`,
  fingerprint migrations with `node scripts/migration-checksums.mjs`, and regenerate the authz
  inventory for the new public routes.

## Verification

- `src/tests/free-invoice-server.test.ts`: hand-worked USD/JPY/KWD records and tax; strict input
  refusal; hash-only storage and no workspace field; token-gated PDF from the shared generator;
  A4/Letter paper and bad-paper refusal; JSON PDF contract; uniform 404 for bad/expired tokens;
  missing-email 400; recipient-override refusal; not-configured 503; shared-template email with PDF
  attachment and send log; one-send-per-token refusal; daily per-recipient and global caps with
  uniform errors; fail-closed cap-store outage; both-entry-point comparison of the public
  PDF/email against the main invoice route (DB-gated, runs in CI with `LF_TEST_DATABASE_URL`).
- `src/tests/free-invoice-maker-server.test.tsx`: UI email/download flows, token reuse, no recipient
  override, honest copy, and no server call before validation.
- Existing `eu-i3-free-invoice.test.ts` and `invoice-unification.test.ts` continue to cover the
  shared totals/hand-off rules.
