# Manual Library Import search confidence

Source: `a6f79c6911662ae6bdae2ab2ad13097a8f5c29e1`, tree `84e8ce812683671f5a4ed1c02bd271842c5f0104`. Incremental baseline: `4512c4d5`.

Manual Find Match result cards now show confidence percentage and catalogue duration. The tooltip gives the scanned duration, catalogue duration, difference and reasons. The same identity/duration/narrator evidence mapping is shared with automatic ranking; editing a manual query does not alter the original scan evidence. Missing metadata is hydrated in the searched region before results are shown. An exact scanned ASIN retains direct-identity confidence.

An explicit choice keeps its score on the import row and after reload. Rescanning refreshes the score against changed file evidence while retaining the selected edition. Lower-confidence manual choices remain possible. Repair uses the existing shared card without the optional Library Import preparation callback or confidence slot.

Validation:

- Full Node 26/Linux frontend suite: **1,067 passed across 100 files**.
- Focused native matching/store/modal/result tests: **174 passed**.
- API-stubbed Chromium matching suite: **25 passed**, including manual 100%/30% display, lower-score override/reload and unknown duration.
- Production UI with real Docker API/database/scanner: **14 durable E2E tests passed**, including percentages calculated from real scanned audio and persistence of a lower-score manual choice.
- The running localhost playground additionally passed manual runtime ranking, lower-score override/reload, changed query versus original identity, corrupt-track/unknown-duration evidence and full-cast metadata hydration. Its provider responses are embedded fixtures; no browser request interception is used. No import/download was performed.
- The existing actual-store corpus replay passed all **1,854 controlled scenarios** again. This remains controlled reference evidence, not measured user-file accuracy.
- Application and Playwright type checks, production build, staged ESLint/template/Prettier checks, repository-path validation and version synchronization passed.
- Two complete unchanged adversarial self-review passes completed on the final tree. No independent agent, local CodeQL or coverage collection was used for this addition.

The screenshots are unaltered captures from the running local playground. The audio is generated silence. Scores are heuristic rankings, not calibrated probabilities or proof of exact edition identity.
