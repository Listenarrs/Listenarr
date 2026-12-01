# PR #1241: edition confidence

Source commit: `4512c4d5307f3edf1225b65e15b987f5ee1e9998`.
Source tree: `8a9200a9928bc44f7faf298f68fffb9eadacbd59`.
Base: canary `7289d8ad10161304ba3b7fa2ef1c1b8ec9234d40`.

## Behavior

The scanner measures every discovered audio track in a grouped row and sums the durations in seconds. A missing, failed, non-positive or non-finite probe makes the complete total unknown. Narrator evidence includes every track, plus the existing representative/sidecar credit. Existing pinned filesystem identity checks remain in place.

Title/author agreement and known narrator compatibility gate work identity. Plausible catalogue records are ranked using 70% duration, 20% title and 10% author evidence. The absolute duration curve and weights follow [Audiobookshelf's BookFinder at the inspected revision](https://github.com/advplyr/audiobookshelf/blob/ebd03c908604ac042efe71b35dc03483cee8ac80/server/finders/BookFinder.js#L462), with an additional relative-duration safeguard for short partial recordings. Missing duration is not redistributed into other weights. Missing required narrator evidence prevents automatic selection.

Automatic selection requires a score of at least 90% and a lead of at least five percentage points over the next distinct plausible edition. Scores are compared before display truncation. These are initial heuristic defaults, not calibrated probabilities. Authoritatively tagged ASIN lookup retains its existing behavior. Manual choice remains available, including a lower-scoring suggestion.

The UI exposes confidence, local/catalogue duration, absolute difference, narrator/language details and reasons. Suggestions do not trigger a competing initial dialog search. Full metadata duration overrides stale search duration fields. New automatic/deferred summaries invalidate after changed scan inputs; manual choices and legacy selections retain their existing behavior. Candidate pools are transient rather than written into localStorage.

## Validation

- Full native Linux frontend suite: 1,061 passing tests across 100 files.
- Focused Windows/Node 26 checks: 170 tests, including two corpus harness tests.
- Native unprivileged Linux parser/scan and production composition: 74 passed, one Windows-only test skipped. Source comparison confirmed the native test snapshot matched the committed C# files. Production graph checks enable both ValidateScopes and ValidateOnBuild and resolve the unmatched worker and processor.
- Chromium API-stubbed matching suite: 23 passed.
- Production UI with the rebuilt real Docker API, database and scanner: 13 durable E2E tests passed (eight existing workflows and five edition tests).
- Seven additional generated-audio live cases passed: closest edition second in the provider pool; equal runtime tie; corrupt track makes total unknown; wrong title/author with identical runtime; partial recording; all-track cast distinguishes editions; catalogue duration unavailable. Manual override, tie choice and reload were also asserted.
- Public Audible batch lookup returned 1,720 products with 1,713 usable runtimes. The actual-store replay enumerated 1,854 controlled scenarios: 325 independently labelled reference editions, 325 reversed pools, 372 wrong-work pools given adversarially identical runtimes, 729 pools with local duration unavailable, and 103 author-loss wrong-work controls. No unsafe selection or order-dependent selection was found. Of the 325 reference editions, 323 selected the reference ASIN and two deferred.
- Production build, application and Playwright TypeScript checks, complete restored-solution formatting, staged ESLint/template/Prettier checks, repository-path checks and version synchronization passed. The final files changed after the staged check were linted/formatted again.
- Two complete unchanged adversarial self-review passes on the final tree found no confirmed remaining defect or repository-rule violation. They were self-reviews, not separate agent reviews.

## Evidence and limits

Screenshots are unaltered browser captures. Catalogue replies are controlled for reproducible live UI scenarios; scanner/probe/database behavior is real. The bundled probe and the system probe differ slightly in MP3 padding accounting, so exact aggregation checks use independent per-file invocations of the bundled version. The durable E2E test allows the independently measured system-probe padding difference while requiring the total to exceed any single track.

The larger corpus uses controlled reference runtime/narrator inputs and frozen work identity labels from the earlier Prowlarr/catalogue collection. It does not measure matching accuracy against the user's actual audio files. No download/import was performed in these evidence scenarios.

Similar-duration editions can remain ambiguous. Incorrect tags/catalogue data, absent editions outside the five-result pool, aliases and tracks that were never discovered cannot be resolved by this heuristic. An exact edition is not guaranteed, even at a displayed 100%. Legacy stored selections are not retroactively reclassified because automatic/manual provenance was not persisted previously. The existing narrow-screen footer action description can overflow; the changed confidence row fits the viewport.

Windows-specific backend path behavior was not validated by the Linux-only skipped test. Coverage collection and local CodeQL were not run. The PR remains unmerged.
