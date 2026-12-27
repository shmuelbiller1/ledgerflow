# P3.6 (OPEN-458): Outcome of a feedback suggestion — Evidence

**What P3.6 asks:** Record resolved-with-suggestion vs still submitted only when the person explicitly says so. Repeated reports about existing features must guide better default navigation, not be treated as user error.

## State on `main` (5c0ff95dd)

PR #1812 (`10065575b`) added the first P3.6 record: "That was it" creates a resolved support ticket, and sending the feedback all the same lists the suggestions in the message. The open closing page (#1817) was written before #1812 merged and still says the outcome is not recorded.

Two real faults remained in that path:

1. **The form claimed a saved outcome before it was saved, and for guests it never was.**
   - `src/components/support/FeedbackWidget.tsx:126-130`: `foundIt` called `finish(ft('feedback.resolvedNote'))` first. That cleared the form, closed the dialog and showed "We noted which feature it was" before `keepFoundFeature` ran. For a guest (`uid` is null) the call was skipped; for a failed request `keepFoundFeature` returned `false` and the result was ignored (`src/lib/feedbackTicket.ts:60-72`). In both cases nothing was recorded, yet the person was told it was.
   - The "That was it" button was shown to guests even though their feedback cannot be saved (`src/components/support/FeedbackWidget.tsx:186`).

2. **The recorded outcome used a display label instead of the stable feature id.**
   - `src/components/support/FeedbackWidget.tsx:130` and `:144` passed `entry.labels.en || entry.id`, while `FeatureEntry.id` is the stable, never-translated key (`src/lib/featureSearch.ts:55-57`: `page:<tab>[:<sub>]` or `action:<name>`). `keepFoundFeature` wrote only that label, and `feedbackRecords` wrote only labels for "Suggested, but not it". Repeated reports could not be grouped reliably by feature when a label changes or is not unique.

## What changed

- `src/components/support/FeedbackWidget.tsx`
  - `foundIt` waits for `keepFoundFeature` with the existing busy guard. It shows the existing success note only when the record was kept; on failure it shows a clear error, keeps the dialog and the typed text open, and lets the person try again.
  - The "That was it" button is rendered only for a signed-in person with a workspace (`uid && workspaceId`), because a guest outcome cannot be recorded.
  - Both the resolved outcome and the sent-feedback message now pass the stable `entry.id` next to the readable label.
- `src/lib/feedbackTicket.ts`
  - `keepFoundFeature(workspaceId, screen, feature, featureId)` writes `Feature: <id>` in the ticket body next to the readable subject. The screen is still masked with `maskCardNumbers`; the typed text is still never sent.
  - `feedbackRecords` / `sendFeedback` accept optional `suggestedIds` and add `Suggested feature ids: ...` to the message body only when ids are supplied. The existing label line is unchanged.
- `src/locales/{en,es,he}/feature-search.json`: new `feedback.couldNotNoteFeature` message for the failed record.
- `src/tests/feature-search-ui.test.tsx`: the two P3.6 tests now check the stable feature id; new tests cover a failed record (kept form, error, retry) and a guest (no "That was it" button).

No permission, role gate, limit, baseline or timeout changed. No test skipped or deleted.

## Tests run

- `npx tsc --noEmit` — passed.
- `src/tests/feature-search-ui.test.tsx` and `src/tests/feedback-widget.test.tsx` — 19 passed (2 new P3.6 tests, 2 updated P3.6 checks).
- `src/tests/i18n-table.test.ts` — 19 passed (the new en/es/he key follows the text table rules).
- Targeted ESLint on changed files and `git diff --check` — passed.
- Not run: `src/tests/cmd1-support.test.ts` (it skips without `LF_TEST_DATABASE_URL`) and the browser/e2e suite (Chromium cannot start here: `libglib-2.0.so.0` is missing). The server command `support.ticket` was not changed.

## What is left

- The open closing page (PR #1817, `docs/P4-8-CLOSING-EVIDENCE.md`) still lists P3.6 as not done; it was written before #1812 merged. It is not edited here.
- Aggregating the recorded `Feature: <id>` outcomes into navigation suggestions is not built; the record now supports it. One place to read counts: the support queue (`SupportView`) shows the resolved tickets, including "Found with a suggestion: ..." subjects and `Feature: <id>` in the message.
- No browser or end-to-end run locally (Chromium cannot start in this container: missing `libglib-2.0.so.0`). The existing `e2e/p43-fresh-user-journeys.spec.ts` P3.7 journey still expects the resolved ticket; its subject and status are unchanged.
