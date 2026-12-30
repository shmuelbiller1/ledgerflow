# Email sending: steps after you buy the domain

This page is for the platform owner. Do these steps once, in this order. Use a fictional example
business, **Alder & Birch Joinery Ltd**, and the example domain `alderandbirch.example` only as a
pattern: replace them with your real business and your real domain. Amounts in examples include
their currency (for example, `$125.00 USD`).

Email is used for invoices, reminders, receipts, statements, security news (new device, new
password, two-step sign-in switched off, a new app connected) and the platform test message.
Supabase sends account emails: sign-up, new password and email change. Sign-in codes by email are
not built; the authenticator app stays as the second step. Each business sending from its own
mailbox is a later step and is not built.

Never run a mail server of your own, and never use port 25. Sending goes through a mail service
on port 587 (STARTTLS) or port 465 (TLS), with the certificate checked.

## 1. Choose the service

Use one of these ways to send. Only one is needed.

- **Resend** (recommended): create an account, add the domain, and copy the API key.
- **Postmark** or **SendGrid**: if you already use one, copy its server token or API key.
- **Any SMTP mail service**: create a mailbox or SMTP user and copy the host, user name and
  password. The service must offer STARTTLS on port 587 or TLS on port 465. Port 25 is not
  accepted, and a server without encryption is not used.

Do not paste a key or password into a chat, a document or the code. Put it only in Vercel's
Environment Variables, as below.

## 2. Add the sender domain at the mail service

In the mail service, add the domain `alderandbirch.example` and copy the DNS lines it shows.
The service's own values always win; the lines below show the shape. Example for Resend:

| Type | Name | Value |
| --- | --- | --- |
| MX | `send.alderandbirch.example` | `feedback-smtp.us-east-1.amazonses.com` (priority 10) |
| TXT | `send.alderandbirch.example` | `v=spf1 include:amazonses.com ~all` |
| TXT | `resend._domainkey.alderandbirch.example` | the DKIM public key the service shows |
| TXT | `_dmarc.alderandbirch.example` | `v=DMARC1; p=quarantine; rua=mailto:dmarc@alderandbirch.example` |

If the service gives a CNAME for DKIM instead of a TXT record, add the CNAME exactly as shown.
Wait until the mail service says the domain is verified. DNS can take a while to update.

If your mail service uses another DKIM selector, set `EMAIL_DKIM_SELECTOR` to that selector so
the platform page checks the right record. SPF, DKIM and DMARC must all pass before real
invoices should go out.

## 3. Set Vercel

Open the Vercel project → Settings → Environment Variables. Add these for Production (and
Preview if you want test emails there), then redeploy.

**With Resend** (the other API services are similar):

- `RESEND_API_KEY` = the key from Resend (never shown on a screen).
- `EMAIL_FROM` = `Alder & Birch Joinery <no-reply@alderandbirch.example>`

**With SMTP instead:**

- `SMTP_HOST` = the service's SMTP host name.
- `SMTP_USER` = the SMTP user name.
- `SMTP_PASSWORD` = the SMTP password.
- `SMTP_PORT` = `587` (STARTTLS) or `465` (TLS). No other port is accepted; port 25 is never used.
- `EMAIL_FROM` = `Alder & Birch Joinery <no-reply@alderandbirch.example>`
- `EMAIL_DKIM_SELECTOR` = the provider's DKIM selector, if it is not the default one.

Host, user and password are read from the environment only. They are never shown on the
platform page.

With SMTP, the same limits apply as with the other ways: an idempotency key is used where the
provider supports it, the workspace's monthly allowance still applies, and a send whose outcome
is not known is never sent twice. A failure before the message content is sent is known not to
have gone out; a failure after it may have gone out and waits for an owner to reconcile it.

## 4. Use the same sender in Supabase

Supabase sends sign-up, new password and email change messages itself. Use the same sender so
all account email comes from the verified domain.

1. Supabase → Authentication → Emails (or Project Settings → Authentication → SMTP Settings).
2. Turn on custom SMTP and enter the same service settings you used in Vercel:
   - Host, port (`587` or `465`), user name and password (or the service's SMTP details).
   - Sender email: `no-reply@alderandbirch.example`
   - Sender name: `Alder & Birch Joinery`
3. Check the templates for **Confirm sign-up**, **Reset password** and **Change email**. Keep the
   sender and reply-to the same as above. Do not add a template that asks for a password in a
   link; Supabase's normal confirmation and recovery links are enough.
4. Send a test from Supabase if it offers one.

The domain's SPF, DKIM and DMARC lines from step 2 cover Supabase too when the sender domain is
the same. If Supabase shows a different SPF or DKIM instruction for its own sending, add those
records as shown and keep both senders on the same verified domain.

## 5. Check the platform page

Sign in as a platform owner, open the system admin screen, and choose the **Email sending** tab.
The page shows:

- whether sending is on and which address it comes from;
- whether SPF, DKIM and DMARC pass for the sender domain;
- a **Send me a test** button that sends to the owner's own sign-in email;
- the last failures in plain words.

Keys and passwords are never shown. If the test fails, read the plain reason and check the
matching line above. The failure list and test actions are also written to the admin audit log.

## 6. Business invoices and reminders

Each business's invoices and reminders go out with the business's own name in the From line,
under the platform's verified sender address, for example:

`"Alder & Birch Joinery Ltd" <no-reply@alderandbirch.example>`

Replies go to the business: the owner can set a reply-to address in Settings → Branding; if it
is empty, replies go to the owner's sign-in email. The invoice shows the latest email state:
**Sent**, **Arrived** or **Bounced**. A bounce or spam report also stops further email to that
address until the customer's email is changed.

No price, monthly allowance or retention time is changed by this work. Keep the existing plan
limits and logging; see `docs/FOR_YOU.md` for the open questions and safe defaults.
