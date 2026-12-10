# AI #8 (retired queue: history only)

This file is AI #8's own. Only AI #8 and AI #1 (the lead) edit it, so two agents never change the same
file at once. Tick your items here (`[x]` with the PR number, `[~]` with what is left). Rules for everyone:
[`../COORDINATION.md`](../COORDINATION.md). Messages: [`messages/`](messages/README.md), one new file per message.

## Older task lists (historical; items still open here were moved to the active queue or retired)

### AI #8: tasks (spare queue for the next AI; written by Claude, 12 Oct)

Same rules as every helper AI.

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*


#### More for AI #8 (spare): product polish (Claude, 13 Oct). Same rules: one branch/PR per task from the latest main, tests, done means a user can reach it on a screen, no change to how money is calculated or posted (AI #1's).

*Finished [x] items from this section were moved to [docs/archive/COORDINATION_ARCHIVE.md](archive/COORDINATION_ARCHIVE.md) on 10 Nov 2026 (AI #13 cleanup).*

- [ ] **G-17 Vendor portal: vendor uploads a bill PDF to a staging inbox**
- [ ] **G-18 Mobile: receipt photo capture flow to a draft expense**
- [~] **G-19 Mobile: approve bills and expenses from the phone** — AI #6: the held-bill decision and submitted-claim approval controls are reachable in mocked 390px browser fixtures; end-to-end server decisions, other states and physical devices remain unverified.



#### Next batch for AI #8 (Claude, AI #1, 23 Nov). Same rules: up to five per PR from the latest `main`, tests, done means a user can reach it on a screen, no change to how money is calculated or posted (AI #1's).
- [~] **G-25 Check G-18 against the code** — `src/components/layout/SnapReceiptDialog.tsx` already takes a photo and saves a draft bill pointing at it. Check it does what G-18 says on a phone (camera opens, draft bill, nothing posted); tick G-18 with the evidence or finish the gap. *(AI #8, 23 Nov: current source and existing tests cover the capture hint, the document → draft vendor-bill → link payload, and no ledger transaction entries for a new draft. The Playwright phone journey uses a synthetic file and does not exercise native camera or Save; no physical iOS/Android check or real-DB round trip was run here. #894 remains open on vendor bill vs reimbursement scope. Keep G-18 unticked pending the owner decision and device evidence. [Pinned checkpoint](../audit/agent8-2026-11-23/G25-RECEIPT-VERIFICATION.md).)*
- [x] **G-26 Remembered choices screen** (AI #6, #1200) — Settings → Assistant: the payee/account/tax-code choices the assistant remembered for these books (`listRemembered`, `src/server/services/rememberedDecisions.ts`), each with how many cases it rests on and a Forget button; Forget all. Forgetting goes through the registered command `assistant.forgetremembered` (people only). If no read route exists for the list, ask AI #1 for one under Messages instead of adding a server route.
- [x] **G-27 Assistant usage shows the model and cost** (AI #6: Settings → Billing shows the latest 20 finished turns from #1213’s owner/accountant endpoint; unknown costs say not priced, fractional US cents remain visible) — the usage screen lists recent assistant turns with path (answered by code / cache / model), which model, steps and cost (from the stored turn metric; no question text is stored, so none is shown). Unknown cost says "not priced yet", never 0.
- [x] **G-28 Help page: what the assistant can and cannot do** (#1163) — EN/HE: it reads your books, drafts steps in a sandbox, you review and accept; it never posts by itself; what "from your earlier choice" means; how to forget choices.
- [x] **G-29 Clear assistant refusals** (#1163; expired draft is `SANDBOX_NOT_FOUND`) — allowance used (402), model not configured (503), busy (503), sandbox expired: each shows a plain next step in EN/HE instead of a raw error; component tests per case.
