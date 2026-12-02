# Reusable matching confidence and Repair

Source: `77acb509d2caafea656b79fa758fb261be7f0be6`, tree `fce21aea595fabe96301e9106e544fe7ac2d0b9f`, against canary `7289d8ad10161304ba3b7fa2ef1c1b8ec9234d40`.

Confidence is now shared frontend code: pure scoring/decision policy, conservative identity comparison, generic `MatchReference`, import/existing-book reference adapters, optional metadata hydration, and a props-only `MatchConfidence.vue`. The matching service has no Library Import store dependency. Callers can provide their own weights, thresholds and selection policy; defaults remain strict for imports. The module README includes usage and evidence-provenance guidance.

Repair is the second production caller. It sums recorded durations only when every tracked file has a finite positive duration and any declared count agrees. Current catalogue ASIN/runtime are never independent evidence. Existing title/author/narrator metadata is advisory because it may be the match being corrected. Repair remains manual, with its existing record ownership, region restrictions and confirmation flow. Raw provider results are cached; preparation/ranking runs again for each reference book.

## Final validation

- Complete Node 26/Linux frontend suite: **1,083 tests across 101 files**. The final shared-core assertion form was additionally rerun: **14 passed**.
- Chromium API-stubbed matching and Repair suites: **31 passed**.
- Rebuilt production UI, real Linux Docker API/database/scanner and registration: **15 durable E2E tests passed**. The new Repair regression copies generated tracks into an actual library folder, registers them through the real API and verifies scoring against stored per-file duration. Its catalogue pool is controlled through browser routing.
- Actual running playground: original nine import scenarios, manual tie/override, manual confidence and Repair passed using real API/scanner and embedded provider fixtures, **without browser interception**.
- Frozen actual-store replay: **1,854 controlled scenarios**, no wrong selections or candidate-order changes. These use reference durations rather than measured user-file accuracy.
- Production Vite build, application/Playwright type checks, staged ESLint, Vue template handlers, Prettier, repository-path checks and version synchronization passed.
- Two consecutive complete unchanged adversarial **self-review** passes: [review record](review.md). No additional reviewers or agents were used.

No C# source changed in this extraction. Earlier PR backend validation (74 Linux tests, one Windows-only skip) is carried forward rather than claimed as rerun. Coverage and CodeQL were not run locally for this frontend change; CI status is separate.

## Actual container screenshots

All captures are unaltered production UI screenshots from the persistent localhost playground. The files are generated silent MP3s. The provider catalogue is synthetic and embedded in the test host. Real registration recorded 600 + 1,200 seconds; current book runtime is deliberately 60 minutes. Verification searched and selected a candidate but did not execute Repair; the original ASIN remains for manual testing. Stub files were registered as a new isolated library book, not downloaded or moved from a user library.

1. [Current catalogue match](01-current-match.png): the current ASIN scores 30%, not a trusted-identifier 100%.
2. [Ranked alternatives](02-repair-ranked-editions.png): matching 30-minute edition at 100%, 60-minute alternative at 30%; Repair disabled before a choice.
3. [Manual selection](03-manual-selection.png): Repair enabled after explicit selection, with original record still unchanged.

[Machine-readable UI verification](verification.json).

## Limits

This is reusable frontend TypeScript, not a server-side matching API or replacement for release scoring. Confidence is a heuristic ranking score. Repair reads recorded file metadata, not a fresh probe; missing/untracked chapters and incorrect metadata remain limits. Similar durations do not prove exact edition identity. Existing strict import identity and automatic-decision gates are preserved; advisory Repair scores never authorize automatic selection. Aborting a prepared manual search rejects publication and stops subsequent hydration lookups; an already-running metadata API request retains its existing request lifetime.
