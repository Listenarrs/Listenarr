# Review comments and CI repairs

Source: `8234d7497aebbfe4dfb0674805a33022bd3d2cd0` (tree `cc85eeef316048717d73816c7b2755159802acb8`).

## Corrections

- Move scan-evidence helpers into `UnmatchedScanProcessor.Evidence.cs`, keeping Grouping.cs under the repository's 500-line limit. Preserve duration and narrator behavior; express narrator filtering explicitly.
- Remove the parser test class's repaired legacy convention exemption without weakening the architecture checks.
- Observe cancellation explicitly in test cleanup and verify the cancellation request rather than using an empty catch.
- Make the Repair cross-region search/full-metadata fixture consistent for the selected ASIN. Full metadata legitimately replaces the search title during hydration.
- Update apply/sort setup to assert two tagged automatic matches, verify that short title-only recordings remain low-confidence/unselected, and explicitly pick their catalogue records manually. Existing import outcome assertions remain intact.
- Create Repair test files using the host filesystem, preserving the runner's ownership so non-root Linux resets can remove them. Use the platform path separator in the existing E2E containment check, also enabling Windows-host fixture operations.
- Ensure the pinned qBittorrent image is available before creating a sidecar. Retry only registry rate-limit errors, up to three pull attempts with one-/two-second backoff. Other errors fail immediately; container creation and application writes are not retried.

## Validation

- **73 targeted native Linux backend checks passed**, including both formerly failing architecture checks, parser/probe cancellation, scan evidence and production composition.
- **16 API-stubbed coverage-scenario browser tests passed**, including the previously failing same-ASIN/different-region Repair case.
- **20 production-container tests passed** against a newly published backend image: seven import apply cases, seven edition/Repair cases, four table cases and two real qBittorrent recovery cases. The earlier intermediate run of the 18 import cases also passed.
- **Five fault-injected registry controls passed**, executing the actual helper against mocked command outcomes: cached image, rate-limit recovery, rate-limit exhaustion, authentication denial and connection failure. Attempt count, backoff and pinned digest were verified.
- Repository staged C#/frontend formatting and lint checks, path checks, version synchronization, browser type checks and the additional retry-helper lint/format checks passed.
- Two complete unchanged adversarial **self-review** passes: [review record](review.md). No additional reviewers or agents were used.

**CI passed for this exact head:** all six test jobs (Linux backend, Windows backend, backend integration, frontend unit/type/build/publish, frontend integration and full E2E), CodeQL analyses and version-label validation succeeded. Coverage was skipped by the workflow. [Run Tests](https://github.com/Listenarrs/Listenarr/actions/runs/46806245122) · [CodeQL](https://github.com/Listenarrs/Listenarr/actions/runs/46806245240) · [Check snapshot](checks.json) · [Run/job snapshot](ci-run.json).

## Review-thread disposition

Both open threads were valid and were fixed, replied to and resolved:

- [Narrator filtering](https://github.com/Listenarrs/Listenarr/pull/1241#discussion_r4759587164).
- [Cancellation cleanup](https://github.com/Listenarrs/Listenarr/pull/1241#discussion_r4759587243).

Existing resolved coauthor feedback and historical/informational reviews were retained. No outstanding change-request review required dismissal.

## Scope and limits

The confidence policy, weights, thresholds and manual confirmation flow are unchanged by these repairs. The previous full frontend/corpus evidence remains attached to its original source revision. The successful exact-head Windows and Linux/browser CI supplements the local checks and verifies the native non-root Linux fixture-reset behavior. Coverage was not collected locally and CodeQL was not run locally for this follow-up; CodeQL passed in CI.
