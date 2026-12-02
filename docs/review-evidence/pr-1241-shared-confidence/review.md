# Shared matching extraction review

Authoritative base: `7289d8ad10161304ba3b7fa2ef1c1b8ec9234d40` (canary).
Final source tree: `fce21aea595fabe96301e9106e544fe7ac2d0b9f`.

Review method: two consecutive adversarial **self-review** passes of the complete branch diff and its directly related callers. These are not independent reviewers or agents. Earlier implementation passes found and fixed cache context leakage, misleading advisory identity flags, and late successful publication after a hydration timeout. Clean-pass counting restarted after the final timeout fix and regression.

## Pass 1

Traced discovered files through probing, grouping, nullable duration/narrator serialization, import reference construction, hydration, identity, ranking, automatic decision, persistence, rescan invalidation and manual override. Separately traced existing-book detail loading through recorded-file duration, Repair policy, raw cache reuse, confidence rendering, explicit choice and the existing mutation/confirmation path. Checked finite arithmetic, missing durations, region selection, trusted identifier provenance, duplicate candidates, equal scores, cancellation and cache ownership.

Disposition: no confirmed defects remaining in the final source tree.

## Pass 2

Rechecked the full changed production-file inventory against the same base, starting from failure and recovery paths: unreadable/failed probes, process cancellation, missing/overflowed duration, author/narrator ambiguity, inconsistent file count, changed scan evidence, stale search completion, timeout during metadata hydration, cancellation on a cached search, and opening Repair for two books sharing a query but differing in duration. Re-read test changes, controlled provider fixtures and the durable registration test's real API/setup contract. Verified tree identity remained unchanged.

Disposition: no confirmed defects remaining in the final source tree.

## Coverage matrix (each complete pass)

| Subsystem | Composition/DI | Persistence/migrations | Concurrency/cancellation | Filesystem/security | Serialization/identity | Recovery/restart | FE/BE contract | Platform | Tests |
|---|---|---|---|---|---|---|---|---|---|
| Scan/parser and DTOs | Reviewed; existing graph unchanged | Reviewed nullable scan fields; no migrations | Reviewed process tree cancellation and pipe draining | Reviewed existing path/object-identity validation and argument-list probe invocation | Reviewed finite complete totals and all-track narrator names | Reviewed failed/unavailable probes leave unknown | Reviewed seconds and nullable fields | Reviewed Linux evidence; Windows-specific skipped test remains unvalidated | Reviewed original backend regressions; no C# changes in extraction |
| Pure matching and hydration | Reviewed no store/DI dependency | N/A pure scorer/service | Reviewed abort before/after hydration; stops further lookups | N/A no new filesystem access | Reviewed strict/advisory policy, actual identity flags, trusted ID opt-in, units, finite thresholds and weights | Reviewed unverified manual candidates and metadata failure | Reviewed provider full-runtime precedence and region | Reviewed Node/Linux and browser; no path-specific matching logic | Reviewed independent wrong-work/partial-file/NaN/timeout/cache controls |
| Import UI/store | Reviewed service and reference adapter wiring | Reviewed compact assessment persistence, legacy/manual choice semantics, rescan invalidation | Reviewed run/row/folder guards and explicit manual selection races | Reviewed existing import/ownership boundary; no extraction changes | Reviewed query independence and same score on selection | Reviewed reload and late answers | Reviewed nullable scan evidence and minutes-to-seconds boundary | Reviewed native Linux suite and Windows Chromium | Reviewed full matching regressions, corpus and live scanner cases |
| Repair UI/composable | Reviewed configuration access replaces import-store dependency | Reviewed existing repair write sequence unchanged | Reviewed raw cache re-preparation per book, cancel/timeout boundary | Reviewed unchanged current/in-use/region/confirmation restrictions | Reviewed current catalogue ASIN/runtime never independent evidence | Reviewed reload/failure rows and no automatic writes | Reviewed actual book.files.durationSeconds contract | Reviewed Windows Chromium plus Linux API/container | Reviewed two-book cache case, manual selection, unknown/partial duration and real registration |
| Shared component and documentation | Reviewed props-only display | N/A | N/A synchronous rendering | Reviewed escaped Vue interpolation; no HTML sink | Reviewed heuristic label, evidence source and runtime difference | N/A | Reviewed neutral assessment contract | Reviewed production build/browser layout | Reviewed visible percentages and tooltips in actual UI |

Limits: Repair durations are stored file metadata, not a fresh filesystem probe. Discovered/tracked files cannot prove that no chapter is absent. Similar-duration editions and incorrect metadata remain uncertain. This is reusable frontend TypeScript, not a backend matching API. Coverage and local CodeQL were not run. Native Windows backend behavior is not established by Linux tests. The extraction changes no C# source; earlier backend validation is carried forward, not represented as rerun here.
