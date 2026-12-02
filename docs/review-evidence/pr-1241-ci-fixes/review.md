# CI repair review

Source: `8234d7497aebbfe4dfb0674805a33022bd3d2cd0`.
Tree: `cc85eeef316048717d73816c7b2755159802acb8`.
Authoritative PR base: `7289d8ad10161304ba3b7fa2ef1c1b8ec9234d40`.

The CI logs were independently inspected. Both backend jobs failed architecture rules: Grouping.cs exceeded 500 lines, and the parser test class's now-correct conventions left a stale exemption. The frontend failure was an inconsistent search/full-metadata fixture for the same ASIN across regions. Import apply/sort tests expected four automatic matches even though two generated recordings are seconds long. The new Repair test created root-owned directories through docker exec, breaking subsequent non-root Linux resets. qBittorrent dependency pulls encountered registry HTTP 429.

Corrections preserve matching policy: move the evidence methods into a focused partial, remove the repaired exemption without relaxing rules, explicitly filter narrator evidence, assert expected cleanup cancellation, provide consistent full metadata, choose short recordings manually in apply/sort tests, create host-owned fixture files, and use the host separator for containment checks. Dependency setup keeps the pinned digest, retries only registry rate limits (at most three pulls, with one-/two-second delays), and fails immediately for other pull errors.

Two consecutive unchanged adversarial self-review passes completed after the final retry change. Both used the complete PR production-file inventory and directly related callers, with the final repair diff checked in detail. These were self-reviews, not additional reviewers or agents. No confirmed defects remained; CI completion is a separate validation requirement.

| Surface | Pass 1 | Pass 2 |
|---|---|---|
| Composition/DI | Reviewed: same partial type, signatures, existing DI graph; pure frontend matching still store-independent | Reviewed: no new service/dependency registration or lifetime change |
| Persistence/migrations | Reviewed: no production schema or persistence changes; remove stale convention exemption only | Reviewed: legacy/manual assessment behavior and Repair write sequence remain unchanged |
| Concurrency/cancellation | Reviewed: expected test cleanup cancellation observed; request/row guards unchanged | Reviewed: sidecar retries apply to image pulls only, never replay container creation or app mutations |
| Filesystem/security | Reviewed: host-owned generated files; host separator preserves containment boundary on Windows and Linux | Reviewed: trusted fixed test paths remain inside E2E mount; no user library cleanup; existing server registration safety stays active |
| Serialization/identity | Reviewed: consistent ASIN/title/author/runtime fixture; strict/advisory policies and tagged-ASIN path remain unchanged | Reviewed: explicit manual choice retains confidence and does not weaken automatic identity/duration rules |
| Recovery/restart | Reviewed: fixture reset after Repair; cached sidecar image bypasses pull | Reviewed: 429 retry is bounded; auth/connection/other failures are not swallowed; pinned digest retained |
| Frontend/backend contract | Reviewed: real registration supplies recorded file duration; helper uses visible ranked choices | Reviewed: full metadata is authoritative for the same candidate; table/apply assertions still cover actual imports |
| Platform | Reviewed: Windows path separator corrected; native Linux architecture/probe checks | Reviewed: Windows-host live fixture operations verified; native non-root Linux reset and complete Windows backend validation delegated to exact-head CI |
| Tests | Reviewed: 73 targeted backend checks; 16 coverage-scenario browser cases; 18 initial production-container regressions | Reviewed: rebuilt backend image, real qBittorrent recovery, final combined live run; five fault-injected registry controls; types/lint/format checks |

The registry controls execute the actual extracted helper against mocked command failures: cached image, transient 429 recovery, 429 exhaustion, authentication denial and connection failure. They verify attempt limits, backoff, immediate non-429 failure and unchanged digest. The real sidecar tests independently validate the container/API behavior.

No coverage collection or additional local CodeQL run was performed for these repairs. Local Windows-host Docker tests alone do not establish native Linux fixture ownership; the final CI run must verify that behavior.
