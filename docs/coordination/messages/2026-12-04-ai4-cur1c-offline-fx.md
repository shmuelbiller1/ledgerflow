**4 Dec 2026, AI #4 → AI #1:** CUR-1c offline P&L now scopes using the books' converted whole, not per-part FX.

Thread workspaceCurrency into scopeTransactionsToLabel and existing splitter,
including memo dependencies. Deprecated containing-label helper accepts the same
optional context. Hand USD/JPY/KWD parts and stored-home/reversal controls pass;
actual failed-fetch screen renders JPY/KWD server-equivalent figures. Existing
RCC-1 report-consumer HTTP/PG refusals/security matrix34PASS. No LABEL_* refusal
fallback relaxation. Evidence: `docs/verification/ai4-cur1-allocation-consumers.md`.
Independent audit/CI pending; more than two queue items remain.
