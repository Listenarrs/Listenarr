# PR #1241: title conjunctions and surname-first author tags

The matcher now treats ampersands as the word "and" in titles and recognizes a single-comma surname-first author form when at least one side is one word. All name tokens must still agree, allowing the existing initial/full-name comparison. Strong coauthor separators (`;`, `&`, `and`) retain commas within individual names, and every detected coauthor remains required. Suffixes stay in place. Malformed or ambiguous comma lists remain unmatched.

The row's author warning now calls the same comparison as automatic matching. Correct surname-first and collaborative matches no longer show a false amber conflict; genuinely conflicting manually selected authors still do.

## Verification

- Failure-first run on b618179e: 16 of the new normalization assertions failed, exposing the two limitations.
- Full frontend unit suite: final frozen result recorded in `unit-final2.log`; includes 94 automatic matching tests.
- Browser matching suite: 18 passed, including correct name variants, a wrong-author control and assertions that valid variants do not show an author-conflict warning.
- Larger actual-store replay: 1,888 cases passed: 729 independently labelled raw/negative pools, 103 author-loss wrong-work controls, 327 author-hydration positive controls and 729 additional title/author variant pools. The added pools contain 726 surname-first case variants and 37 conjunction title variants; zero failed expectations.
- Rebuilt production image: `listenarr-1241-normalized`; final standard/corpus runtime result is in `live-final.log`.
- Additional production UI run: nine automatic scenarios asserted, plus metadata verification in progress and manual fallback. Real tagged audio, backend, database and scanner were used; only search and metadata responses were controlled. Confirmed that `Jack & Jill` by `Patterson, James` selects `Jack and Jill` by James Patterson without a warning, surname-first coauthors match without a warning, and Brandon/Brian Sanderson remains rejected.
- Frontend and Playwright type checks, ESLint, Prettier, staged checks, version synchronization and production build passed.

Adversarial passes found that converting an ampersand-only title could manufacture the word "and" from a title with no letter/number evidence, and that erasing punctuation when checking suffixes could confuse dotted initials (`J.R.`) with `Jr.`. Both are covered by regressions in the final implementation. A development run overlapping the title guard edit loaded the previous module with the new tests and failed those two checks; `unit-final2.log` is the final fresh run after freezing all code and tests, including the dotted-initial controls.

## Review coverage

Two consecutive complete unchanged self-review passes were performed after the final guard and UI changes. Both covered the full PR diff against canary 7289d8ad, including the seven changed files, and found no further confirmed defects. These were separate self-review passes, not separate agents.

| Surface | Pass 1 | Pass 2 |
| --- | --- | --- |
| Composition / DI | Not applicable; no service registrations or backend changes | Not applicable |
| Persistence / migrations | Reviewed existing selected-match persistence and retained original metadata; no schema changes | Reviewed reload/manual recovery contracts |
| Concurrency / cancellation | Reviewed matching queue and hydration; new normalization is synchronous | Reviewed stop/resume and late-response tests |
| Filesystem / security | Reviewed: comparisons do not write paths; real scanner remains in isolated container | Reviewed unchanged path handling and Vue text bindings |
| Serialization / identity | Reviewed conjunction meaning, empty titles, suffixes, initial/full names, malformed commas and coauthor completeness | Reviewed ASIN identity checks, ranking, metadata failures and title/volume preservation |
| Recovery / restart | Reviewed manual fallback and persistence | Reviewed unchanged provider-error and restart behavior |
| Frontend / backend contracts | Reviewed pure helper shared by picker and row; no endpoint changes | Reviewed every helper caller and genuine mismatch warning control |
| Platform | Linux unit/runtime and Windows browser tooling checked; Unicode controls retained | No changed platform/path contracts |
| Tests | Reviewed all changed regression suites and unchanged original issue controls | Reviewed independent corpus labels and controlled-provider limits |

No backend source/project files changed; prior restored-solution formatter verification remains applicable. Coverage and local CodeQL were not collected for this increment. New CI results apply only to the eventual pushed revision.

## Remaining intentional limits

This does not infer arbitrary name reorderings or resolve ambiguous comma syntax. For example, a comma separating two multiword portions could indicate either one compound name or two coauthors, so ambiguous inversions remain for manual matching. Exact edition identity and unrelated title aliases also remain outside the comparison policy. Title conjunction handling does not discard the word "and", book numbers or substantive subtitles.

Published revision: bd278a2367d5be89124f3d33ef2bc47f1628db06. Final results: 1,019 unit tests across 99 files, 18 browser tests, 11 live-container tests, 1,888 corpus cases and nine additional production UI scenarios passed. Production image includes this exact source revision.
