# Security Policy

## Supported Versions

LedgerFlow is deployed continuously from `main`. Security fixes are applied to the current production deployment rather than backported to older commits or unmerged branches.

| Version / Branch | Supported |
| --- | --- |
| `main` (latest production deployment) | :white_check_mark: |
| Older commits and tags | :x: |
| Unmerged branches and preview deployments | :x: |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues, pull requests, or discussions.

Instead, report vulnerabilities privately using either:

1. **GitHub Private Vulnerability Reporting** (preferred): Open a private advisory at `https://github.com/shmuelbiller1/ledgerflow/security/advisories/new`.
2. **Email**: Send details to **contact@terranextech.com** with `LedgerFlow Security Report` in the subject line.

### What to Include

To help reproduce and triage the issue quickly, please include:

- A clear summary of the vulnerability and its potential impact.
- Step-by-step reproduction instructions (using your own test accounts and synthetic data only).
- The affected area or endpoint, user role, and workspace context.
- Proof-of-concept requests, sanitized logs, or screenshots (redact any real tokens, secrets, or personal data).

### Scope and Safe Testing

**In scope:**
- Authentication, session handling, and role/permission enforcement in the LedgerFlow web app and API.
- Multi-tenant workspace isolation (cross-workspace data access or modification).
- Privilege boundaries for workspace API keys, OAuth/MCP partner integrations, and AI-assistant sandbox workflows.
- Webhook signature/authentication checks and public link protections (invoices, estimates, portals, vendor uploads, and invites).
- Direct browser database access controls (Supabase RLS and database-level write rules).

**Out of scope:**
- Vulnerabilities in third-party providers or services (Supabase, Stripe, Plaid, Vercel, email providers, or AI model providers)—please report those directly to the vendor.
- Local development setups, dev containers, test fixtures, or sandbox-only utilities.
- Denial-of-service (DoS), load/stress testing, automated high-volume scanning, spam, or rate-limit exhaustion.
- Social engineering, phishing, or attacks against maintainer accounts or infrastructure.
- Issues that require physical access, compromised user devices, or intentionally shared owner credentials.

When testing, use only accounts and workspaces you own with fake data. Do not access, modify, download, or destroy other users' data, and stop immediately once you have confirmed a potential issue.

## Response Timeline

- **Acknowledgment:** Within **3 business days** of receiving your report.
- **Initial triage & severity assessment:** Within **7 business days**.
- **Progress updates:** At least every **7 days** for accepted Critical/High issues (and every **14 days** for Medium/Low issues) until resolved or closed.

## What to Expect

- **If accepted:** We will confirm the severity, work on a fix for `main`, and verify the fix in production. We ask that you keep details private until the fix is deployed and we agree on a disclosure timeline (typically up to 15 days for complex fixes). With your permission, we are happy to credit you in the security advisory or release notes once resolved.
- **If declined:** We will explain why in plain terms—for example, if the behavior is out of scope, a duplicate of a known issue, intended product behavior, or cannot be reproduced with the information provided.

## Disclosure and Compensation

LedgerFlow handles vulnerability reports through coordinated disclosure and does not currently operate a paid bug bounty program. Please act in good faith and respect user privacy while investigating any issue.
