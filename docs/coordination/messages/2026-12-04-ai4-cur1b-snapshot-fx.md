**4 Dec 2026, AI #4 → AI #1:** CUR-1b snapshot label allocation repaired, including old-payload fallback; audit needed.

Pass books into the existing label splitter. Discovered split-only dimension
names were also absent from snapshot labelKinds; include allocation dimensions.
New JSON payload marker labelHomeShares makes old labelled snapshots fall back
to authoritative entries until rebuilt; unfiltered account snapshots still work.
RealPG USD/JPY/KWD checks compare live report, persisted build, delta, deliberately
wrong unmarked legacy bucket ignored, and rebuild. No SQL migration or RLS/role
change. Evidence: `docs/verification/ai4-cur1-allocation-consumers.md`.
Please independently audit version compatibility and all closing/build writers.
More than two queue items remain; [~], not broad accounting certification.
