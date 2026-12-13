# PR #579 efficiency implementation and validation

Status: selected implementation stages and local validation complete. Five existing recovery-matrix failures remain explicitly unresolved; optional stages are deferred below.

Date: December 12, 2026. Reference head: 88350505dfcb65d881d3d191f93a35811cd3b68c. Reference target: canary 164fa71f238582cad5edeea2984fb9cfd7085e1e. Implementation branch: refactor/pr579-efficiency. At the validation snapshot, changes were local and unstaged; no commit, push, review submission or merge had been performed. Subsequent publication is recorded in Git history.

## Implemented scope

1. Destination ownership uses a title-ordered, untracked path projection. Full scalar metadata is loaded only for a matching candidate. A removed or changed candidate must still pass the fresh mutation guard. Canonical exact matches still precede live case-alias matches; existing identity/conflict rules remain intact. Database exceptions from detail retrieval are outside path-normalization exception handling.
2. Addition reuses its configured-root list between destination planning and owner discovery within each phase. The final phase obtains a new list under the existing mutation coordinator. The mutation guard retains independent fresh roots and path-reference reads; no public caller-supplied snapshot can bypass its stricter authorization checks.
3. The detail view derives preview identity and requests from one typed input. Display-only fields no longer cause requests. Book identity participates in invalidation, stored placement remains authoritative, obsolete previews clear immediately, and late responses/unmount invalidation remain fenced.
4. Update comparison and bulk target planning share configured-boundary selection, with explicit matched/unmatched/invalid/unavailable outcomes. Their different direct-fallback rules remain in callers. Add deduplication, persisted/live mutation authorization and destination-rewrite authorization retain specialized policies.
5. Bulk metadata rewrites and physical plans share destination containment preparation. Execution, scoped loading, history and operation-specific exception translation remain separate.

No schema, migration, durable move coordinate, journal, lease, scan handoff, public HTTP contract or filesystem probe policy changed. No new third-party package or version was added; both development harnesses reuse existing project dependencies.

## Deliberate scope decisions

- The guard's extra projection and root read remain authoritative. Sharing them through a public snapshot overload would introduce provenance/freshness obligations disproportionate to removing a small projected read. Successful additions still scan O(N) projected paths; this is not a database-indexed ownership lookup.
- Shared root extraction covers the two equivalent algorithms. The more permissive idempotent-deduplication rules and stricter mutation/rewrite rules remain explicit instead of being hidden behind policy flags.
- Batch-wide bulk root caches are deferred because intervening mutations can change the relevant authority. Existing per-item validation remains.
- Optional prepared naming layouts (plan Stage 5) are deferred: no naming-rendering bottleneck was established, and a new batch contract across import/organize/manual callers would expand this refactor.
- Optional E2E helper consolidation (Stage 6) is deferred: existing stack/image helpers are reused, and client/direct-download lifecycle assertions remain visible in their scenarios. The temporary validation drivers are not product changes.

## Measured performance

Filesystem resolver/probe call counts were not separately instrumented; no resolver-call reduction is claimed. Pattern preparation was not benchmarked because that optional implementation was not selected.

Both benchmarks use synthetic temporary data and never open an application database. Reproduction commands and complete summaries are in tools/destination-read-benchmark and tools/library-add-benchmark.

The public-add harness was compiled against the clean unchanged PR checkout and against the candidate. Each revision produced 450 measured samples: 100, 1,000 and 10,000 seeded books, five outcomes, three warmups and 30 measurements per outcome/size. A separate projection microbenchmark alternates the original and new queries and records SQL, managed allocation and GC counts.

At 10,000 books, an explicit-path successful add measured:

| Measure | Reference head | Candidate |
| --- | --- | --- |
| Executed SQL commands | 14 | 12 |
| Configured-root list reads | 6 | 4 |
| Full-catalog audiobook entity reads | 2 | 0 |
| Median managed allocation | 404,220,728 bytes | 211,216,400 bytes |
| Observed median service duration | 3,411.68 ms | 666.43 ms |
| Observed median exclusive-lock hold | 1,671.68 ms | 345.21 ms |

Generated paths preserve the extra settings/default-root work: explicit-root generation used 16 versus 14 SQL commands, and default-root generation 18 versus 16. The latter includes two default-root reads in addition to the configured-root lists. Identical retries and conflicts remained four SQL commands overall; replacing a full read with a projection plus one candidate-detail query balances the removed extra root read. Those preflight outcomes do not enter the mutation lock.

Timings are exploratory: the two public-add runs were sequential during other validation, so machine load differed. SQL counts and managed allocations are stronger evidence than a claimed latency speedup. No cold-start, network-enrichment, concurrent-throughput or filesystem-probe-count guarantee is made. Raw sample/SQL logs remain under .tmp; the checked-in summary records conventional medians and p95 values.

## Validation ledger

| Check | Result |
| --- | --- |
| Unchanged baseline, focused Windows backend | 58 passed, one platform skip |
| Unchanged detail-view component baseline | 13 passed |
| Full candidate native Windows backend | 6,186 passed, 291 platform/opt-in skips, zero failures |
| Final changed-backend and production-composition checks | 60 passed, one platform skip |
| Focused native Linux add/guard/update/bulk/projection/composition | 99 passed, two platform skips |
| Full frontend on pinned Node 26.12.1, two workers | 1,136 passed in 101 files |
| HTTP/SQLite backend integration with packaged ffprobe on PATH | 17 passed |
| API-stubbed frontend browser integration | 181 passed, zero failures |
| Full frontend lint, Vue/Playwright types, template handlers | Passed |
| Full frontend Prettier check and Vite production/analysis build policy | Passed; two policy tests |
| Repository path validation | Passed |
| E2E infrastructure | 29 passed, four platform skips |
| Full solution format verification | Passed |
| Fresh production and test-host Docker build | Passed; application compilation zero warnings/errors |
| Public HTTPS direct downloads, single/multi-file Copy/Move | Four passed, exact sizes/checksums and retention verified |
| Real-client/storage/crash matrix | 25 passed, five failed, all 30 executed |
| Original-head controls for the five failed matrix cases | All five reproduced the same ImportBlocked diagnostic |
| Final browser preview regression | Three consecutive passes against the real backend |
| Complete Chromium browser suite | 59 passed, one opt-in performance skip, zero failures |
| Unfiltered native Linux backend with reduced concurrent load | 6,367 passed, 155 platform/opt-in skips, zero failures |
| Generated API/OpenAPI contract check | Passed; generated files match |
| Released 1.3.4 to candidate placement upgrade and second startup | Passed; placement, metadata, root/profile and audio checksums preserved |
| Two unchanged implementation review passes | Complete; no confirmed new defects |

The matrix used real qBittorrent, Transmission, Deluge, SABnzbd and NZBGet transfers. Passing cases verified custom logical placement, two distinct SHA-256 hashes, hardlink/copy identity, retained sources, durable checkpoints/history and three repeat-processing observations. Every same-volume pre-checkpoint case failed; uninterrupted, post-checkpoint and cross-volume pre-checkpoint cases passed.

All five failure controls used a backend test host freshly compiled from git archive of exact original head 88350505. That host used the candidate production image for unchanged runtime/entrypoint assets, while its executed API/application/domain/infrastructure assemblies came from the original source archive. No case was converted to an expected failure or skip.

## Existing limitations and setup corrections

- Issue #1293 remains open. The same-volume pre-checkpoint case-alias failure reproduced on both revisions for all five clients. It is an explicit failing scenario, not successful recovery.
- Issues #1257 and #1295 remain open. No cleanup/seeding policy was changed or claimed fixed. Hosted crash injection and natural seed-goal attainment are outside this validation.
- The initial Linux setup used overlay temporary storage, which could not establish required identity in some cases. Two controls passed with identical binaries on another native filesystem. A later setup exposed architecture tests' need for repository ancestry and writable output. Final Linux execution uses a writable native ext filesystem and the expected source/output layout.
- A concurrent Linux stress run hit a five-minute move-lease expiry and a recovery-test timeout. Its log is retained. The subsequent complete unfiltered run passed 6,367 tests without that concurrent load, using the same backend binaries and unchanged assertions/time limits. The earlier failed run remains recorded.
- An initial Node 26 run hit worker-start/test timeouts. All 1,136 tests subsequently passed with two workers and the original assertions/time limits.
- Backend integration initially lacked ffprobe on PATH; rerunning with the packaged executable passed all 17 cases.
- The new browser test initially counted the legitimate root-store load triggered by opening Edit; the legacy null-placement editor also prompted for relocation. Its final setup performs real API metadata edits and uses the public Refresh button, then delays a real backend preview response to assert obsolete-path clearing. That test passed three repeats and the complete suite. No application code was changed for those fixture corrections.

## Composition and review scope

The new resolver is stateless and needs no DI registration. ILibraryAddService, ILibraryDestinationMutationGuard and IAudiobookRepository remain scoped; the existing filesystem coordinator, semantics resolver and relocation service remain singleton services with their existing factory boundaries. No scoped dependency was added to a singleton. ProductionCompositionValidationTests builds the real production graph with ValidateScopes and ValidateOnBuild, including changed service dependencies and hosted-service resolution. Test-composition overrides used by the benchmark do not substitute for that check.

The review base for this implementation is the immutable original PR head. Integrated impact was traced through unchanged target-relative add/update/bulk/preview consumers; the full target-relative inventory contains 153 tracked files (11,058 insertions and 1,593 deletions), before adding the new untracked implementation files. Reviews cover the complete implementation diff and affected consumers, not a new claim that every unchanged part of the original 150-file PR has been independently re-reviewed. Hosted CI for this uncommitted candidate cannot exist until the user stages/commits/pushes it; original-head CI is not candidate validation.

## Completion and remaining actions

Implementation and the listed local checks are complete. Validation used the isolated implementation branch before publication. The optional stages are explicitly deferred. Preserve the known failures and validation boundaries when preparing any eventual PR update. No approval or merge-readiness claim is made by this report.

## Review record

Two consecutive separate self-review passes examined the complete implementation diff against 88350505, including new untracked source, regression tests, benchmark projects, lock files and results. These were fresh adversarial passes, not independent external-reviewer approval. No code or test changed between them. The 21 code/project/JSON files have aggregate SHA-256 fingerprint:

`efb70dee30b6d7cf48d0a18be10cd250c433a25ba506211359db798527418bf5`

The sorted per-file hashes and comparison script remain in .tmp/review-snapshot.json and .tmp/review-snapshot.mjs. Documentation is excluded from that code fingerprint and finalized afterward.

Every pass covered all four partitions: (A) repository projection/add planning and deduplication; (B) root-boundary selection/update/bulk containment; (C) Vue preview input/request lifecycle and component/browser tests; (D) development benchmarks, dependencies and evidence. The following matrix records the disposition for both complete passes; unchanged surfaces were traced where these partitions depend on them.

| Surface | Pass 1 | Pass 2 |
| --- | --- | --- |
| Composition/DI | Reviewed A/B/D: scoped repositories/add/guard and singleton coordinator/resolver/relocation boundaries; production graph validated | Reviewed A/B/D: no registrations or constructors changed; factory/scope ownership retained; benchmark overrides explicitly separated |
| Persistence/migrations | Reviewed A/D: narrow untracked SQL, old title ordering, detail reload and temporary fixture disposal; no schema/migration edits | Reviewed A/D: concurrent removal/path change cannot establish ownership; same metadata shape as old read; schema/migrations not changed |
| Concurrency/cancellation | Reviewed A/B/C/D: final phase under existing mutex; fresh guard; cancellation propagates; preview request fencing; sequential benchmark only | Reviewed A/B/C/D: preflight never authorizes commit; no cached snapshot crosses phases; unmount/late-error/root/BasePath invalidation retained |
| Filesystem/security boundaries | Reviewed A/B: canonical exact before live alias matching; nested unavailable boundary blocks fallback; containment still enforced | Reviewed A/B/D: shared helper grants no authority; update and bulk keep distinct fallback policies; harness cleanup affects only its temporary fixture |
| Serialization/identity | Reviewed A/B/C: strong identifiers unchanged; selected owner scalar shape preserved; typed preview input follows naming/series normalization | Reviewed A/B/C/D: no wire or durable identity contract changes; new result states internal; benchmark JSON/summary and existing package versions checked |
| Recovery/restart | Reviewed A/B: journal/checkpoint/lease/scan algorithms unchanged; real crash scenarios executed | Reviewed A/B: five failures independently reproduced on original head; no success/skip conversion; no recovery-fix claim |
| Frontend/backend contracts | Reviewed C: naming inputs traced through preview endpoint and canonical tokens; stored BasePath authoritative | Reviewed C: display-only omission safe for current renderer; request key uses request input; generated API contract matches |
| Platform behavior | Reviewed A/B/C: host-aware absolute/UNC/mixed-path/case rules unchanged; native Windows and Linux suites executed | Reviewed A/B/C/D: no host-independent case comparison substituted; remaining platform and opt-in skips disclosed; Docker storage limitation retained |
| Tests | Reviewed A/B/C/D: real SQLite projection and strict-mock phase/race checks; component and real browser regressions; full suites | Reviewed A/B/C/D: mocks cannot prove production wiring, so actual composition test used; benchmark statistics/30 groups and original-head controls checked |

Neither pass found a confirmed defect introduced by this implementation. Existing #1293 failures and the unrun optional scale test are limitations, not findings silently treated as resolved. Local CodeQL was not run; manual source-to-sink review covered path inputs, containment, EF queries, exception translation and preview serialization. Candidate hosted CI/CodeQL still require an eventual committed/pushed revision.

Standards consulted: [EF efficient querying](https://learn.microsoft.com/en-us/ef/core/performance/efficient-querying), [EF tracking](https://learn.microsoft.com/en-us/ef/core/querying/tracking), and [Microsoft DI guidelines](https://learn.microsoft.com/en-us/dotnet/core/extensions/dependency-injection/guidelines). No additional standards violation was identified.

## Reproduction and retained evidence

Validation logs remain in the worktree root (ignored local artifacts):

- validation-backend-windows.log, validation-final-changed.log, validation-backend-linux-focused.log, validation-backend-linux-unloaded.log.
- validation-frontend-node26-bounded.log, validation-backend-integration-ffprobe.log, validation-api-contract.log, validation-frontend-integration.log, validation-placement-upgrade.log.
- validation-browser-final-full.log, validation-preview-browser-refresh.log, validation-public-direct.log.
- validation-client-matrix.log, validation-client-baseline.log, validation-images.log and validation-baseline-host.log.
- validation-format-full.log, validation-frontend-format.log, validation-vite-build-policy.log, validation-eslint-full.log, validation-infrastructure.log and validation-paths.log; separate Vue/Playwright checks also passed.

Core commands (from this worktree; dependencies installed and the packaged ffprobe directory on PATH for integration):

```powershell
dotnet test tests/Listenarr.Tests.csproj --no-restore
dotnet format listenarr.slnx --no-restore --verify-no-changes
& .tmp/node26/node.exe scripts/generate-api-types.mjs --check --no-build
# Prepend .tmp/node26 to PATH before npm commands.
npm.cmd --prefix fe run test:unit -- --maxWorkers=2
npm.cmd --prefix fe run test:frontend-integration
npm.cmd --prefix fe run format:check
& .tmp/node26/node.exe --test fe/scripts/check-vite-production-build.mjs
& .tmp/node26/node.exe scripts/e2e/placement-upgrade.mjs listenarr-pr579-efficiency:local
# Fresh-build equivalents of the image-reusing validation drivers:
& .tmp/node26/node.exe scripts/e2e/run.mjs --stacks=3
& .tmp/node26/node.exe scripts/e2e/client-matrix/run.mjs --phase all
# For direct.mjs, set MATRIX_APP_IMAGE and MATRIX_IMAGE to the candidate tags below.
& .tmp/node26/node.exe scripts/e2e/client-matrix/direct.mjs
```

The native Linux run used the .NET 10 SDK container with writable source/output layout and native ext-backed temporary storage, not Docker Desktop's Windows bind-mounted temporary directory. Its complete unfiltered log identifies the executed assembly and result totals. The ephemeral Linux volume and copied build outputs were removed after validation; logs are retained. Benchmark raw logs remain at .tmp/add-benchmark-baseline.log and .tmp/add-benchmark-candidate.log, with the portable comparison summary under tools/library-add-benchmark. Benchmark READMEs give exact harness commands.

Retained local image provenance:

| Tag | Image ID |
| --- | --- |
| listenarr-pr579-efficiency:local | sha256:9a4761dc88a0a3b71722403a9047a7bf4deefdadd8b693feaddf79fd89b81183 |
| listenarr-pr579-efficiency-host:local | sha256:37653536dba518b6c190ae943d3b0cc6744695aa5f044374c1f235986c5c459a |
| listenarr-pr579-efficiency-baseline-host:local | sha256:3efa405c10c1c0be47e56ad1ba832fe11a7c9487df90953613f0a8c96312ff4c |

GitHub metadata was refreshed at completion: PR #579 remained open at the same reference head and target SHAs listed above. All 28 inline threads were resolved. Of 17 submitted reviews, the historical T4g1 changes-requested review remains; resolved threads do not dismiss that review. Exact original-head checks showed 17 successes and one skipped coverage job, including native backend, frontend/backend integration, browser and CodeQL checks. These results belong to 88350505 and do not validate this uncommitted candidate. No external messages or GitHub writes were made during implementation and validation.

## Caller policy inventory

| Caller | Reused mechanics | Retained authority and fallback |
| --- | --- | --- |
| Add planning/owner discovery | One configured-root list within each phase; title-ordered ownership projection | Separate preflight/final reads; guard rereads authoritative roots and projected paths; exact retry precedes live alias resolution |
| Update comparison | Shared most-specific configured-boundary selection | Direct live fallback only when no roots are configured; comparison does not grant mutation authority |
| Bulk target planning | Same configured-boundary selection | Unmatched target may resolve directly even with unrelated configured roots; unavailable/invalid target does not fall back |
| Bulk metadata rewrite and physical plan | Shared rendering/containment preparation | Rewrite service versus physical execution remains separate; expected-source check, history, fresh operation scopes and safe error translation retained |
| Mutation guard/destination rewrite | Existing specialized algorithms, unchanged | Persisted/live agreement, relocation checks and conservative collision rules are not replaced by the comparison helper |
| Detail preview | One typed token/series input supplies key and request | Server owns naming; no live path probe; stored BasePath wins; response/unmount generation fencing retained |
| Import/rename/organize planner consumers | Existing ResolveAsync signature delegates to new overload | Their phase-local loading and execution-time authorization remain unchanged |

No data conversion is needed to reverse these optimizations: no schema or durable format was added relative to the original PR head. The original PR's target-relative migration and recovery changes remain outside this incremental refactor and are exercised by the full backend/live suites; this report does not certify a complete new audit of that pre-existing diff.

## Optional naming correction validation

The subsequent candidate based on `44b74588` corrects missing-variable cleanup (#1024 and #1040). The renderer uses explicit pattern separators as directory boundaries, collapses nested empty bracket groups without repeated whole-string scans, and removes empty separator runs without discarding populated neighboring values. The #1163 reporter configuration (`{Author}/{Title}`) was also exercised with a book belonging to a series.

Local results for the combined candidate before the final documentation and whitespace-only adjustments:

| Check | Passed | Skipped | Failed |
| --- | ---: | ---: | ---: |
| Windows backend | 6212 | 291 | 0 |
| Linux backend (native volume, non-root) | 6393 | 155 | 0 |
| Frontend unit | 1136 | 0 | 0 |
| Frontend browser integration | 181 | 0 | 0 |
| Backend HTTP integration | 17 | 0 | 0 |
| Full Docker browser E2E | 62 | 1 | 0 |
| Public HTTP copy/move import | 4 | 0 | 0 |
| Production composition | 2 | 0 | 0 |
| External client matrix (including targeted retry) | 25 | 0 | 5 |

The Windows rerun excludes the temporary canary source tree that caused two architecture-test failures. Linux used native-volume temporary paths after the overlay-backed run failed filesystem capability checks; the first native run aborted after 3262 successful tests, and the complete rerun with crash diagnostics passed. This is local Linux-container evidence, not a substitute for the native CI job and its capability preflight. The opt-in 100-book relocation scenario was skipped in the full browser run. The external matrix initially had 24 passes and six failures: all five same-volume pre-checkpoint cases reproduced the identical #1293 case-alias diagnostic, and one Deluge uninterrupted case failed before transfer because its Web UI was unavailable. The isolated retry of that Deluge case passed actual transfer, import, checksums, identity and repeated-cycle assertions. No test was converted into an expected failure.

The #1298 scan defect was reproduced on canary, the original PR head, and the corrected candidate: Organize publishes the new file and correctly registers it while retaining the old physical source, but a subsequent scan registers that source again. The naming regression verifies the immediate authoritative path and source disposition; native-volume retry and scan checks remain strict. The scan defect is tracked separately, with no source deletion or scan deduplication workaround added here.

The released 1.3.4 production-image upgrade and second startup passed placement, metadata, root, profile and audio checksum verification. The new tests also cover missing and populated optional metadata, deep nesting, and long separator runs. The original #1024 media-size/duration report was not independently reproduced; the validated correction concerns naming.

### Repeat add benchmark

All 450 samples completed. At 10,000 books, each row represents 30 operations. The previous optimized and corrected candidates retain the same SQL/root-read counts and zero catalog-wide materializations.

| Mode | Prior optimized median allocated bytes | Corrected median allocated bytes | SQL / root reads | Prior / corrected median ms |
| --- | ---: | ---: | ---: | ---: |
| Explicit | 211216400 | 211219480 | 12 / 4 | 666.43 / 554.24 |
| Generated with root | 212918416 | 212916696 | 14 / 4 | 722.79 / 601.03 |
| Generated default | 214315208 | 214313248 | 16 / 6 | 687.88 / 482.44 |
| Retry | 23984592 | 23984592 | 4 / 1 | 127.84 / 151.39 |
| Conflict | 23984112 | 23984112 | 4 / 1 | 126.50 / 137.81 |

The measurements ran alongside other validation; timings are exploratory. Query counts and managed allocation measurements show the earlier efficiency improvements are retained. This benchmark does not measure isolated naming-renderer latency.

Local evidence: `.tmp/pr579-final-*` logs (including the raw benchmark, native Linux crash-diagnostic run, both full browser shards, initial matrix, and Deluge retry). Exact pushed-commit CI and the required complete review passes remain separate merge gates.
