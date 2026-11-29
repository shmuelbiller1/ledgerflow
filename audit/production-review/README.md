# Production-code review (working folder)

This is a report-only audit of the production files the 2026-11-22 audit left NOT REVIEWED, plus the files added after it. It changes no product code.

**Status: finished.** All 11 batches are done (`COVERAGE.md`). The folder was added in one commit, so CI ran only once. Result: **65 findings**, 3 High, 21 Medium, 10 Low-Med, 30 Low, 1 Info (summary table in `FINDINGS.md`).

## Layout

| Path | What it is |
|---|---|
| `FINDINGS.md` | The register. Each finding has an ID, severity, file:line, what happens and a reproduction. This is the deliverable. |
| `COVERAGE.md` | Batch-by-batch status: files read in full, read in part, or not yet read. |
| `PROBES.md` | Commands and queries that reproduce each finding, and the sources checked. |
| `notes/batch-NN-*.md` | Working notes for each batch: what each file does, what was checked, and leads that did not become findings. |
| `probes/` | Runnable probe scripts (`npx tsx audit/production-review/probes/<file>`) and `q.mjs`, a one-line SQL runner against the review database. `probes/.gen/` holds run-time copies made by P-10-3 and is git-ignored. |
| `tools/scan.py` | Automated lead scanner. Run `python3 audit/production-review/tools/scan.py > audit/production-review/tools/scan-leads.md`. |
| `tools/scan-leads.md` | Output of the last scan: 322 leads under rules S1-S12 and M1-M4. |
| `tools/groups.json` | Batch plan: `{batch: [[path, lines], …]}` covering 2,083 files and 301,755 lines. |
| `tools/new-files.txt` | The 81 production files added after the inventory. They are in scope and assigned to the batch for their folder. |
| `tools/code.sh` | Reading helper: prints a file with line numbers and comment-only lines dropped. |

## Resuming

1. `COVERAGE.md` shows the next batch.
2. Read its files from `tools/groups.json`, plus any `tools/new-files.txt` entries in the same folder.
3. Check the batch's scan leads in `tools/scan-leads.md`.
4. Write `notes/batch-NN-*.md`, add findings to `FINDINGS.md`, and update `COVERAGE.md`.

**Review database:** local embedded Postgres at `127.0.0.1:55439`, database `lf_review`, built with every migration applied (`PROBES.md`). If the sandbox reset, rebuild it.

## Severity

| Level | Meaning |
|---|---|
| High | Wrong money, tax or ledger figures, or a security gap a user can reach. |
| Medium | A wrong figure or fact shown to the user, or a gap that needs a second mistake to cause harm. |
| Low-Med | A wrong figure on a read-only screen, export or filter, or a real but narrow defect; nothing wrong is posted. |
| Low | Defense in depth, misleading code, or narrow edge cases. |
| Info | Dead code or notes. |
