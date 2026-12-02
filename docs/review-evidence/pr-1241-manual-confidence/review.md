# Manual-search confidence review

Baseline: `4512c4d5307f3edf1225b65e15b987f5ee1e9998`. Reviewed all eight changed files, including the shared result components, optional preparation callback, common scoring extraction, persistence changes and regression tests. Final tree: `84e8ce812683671f5a4ed1c02bd271842c5f0104`.

Two complete adversarial self-review passes were performed without intervening source/test changes. Earlier exploratory checks and fixture corrections were not counted as clean passes. These are self-reviews, not separate agent reviews.

| Surface | Pass 1 | Pass 2 |
| --- | --- | --- |
| Composition / DI | Not applicable: frontend-only patch; no services or registrations changed. | Confirmed no backend or composition-root changes. |
| Persistence / migrations | Existing optional assessment schema reused; selected metadata and manual choice remain persisted. | Manual confidence recalculates on a rescan while keeping the selected record and checkbox state. No EF/schema change. |
| Concurrency / cancellation | Metadata preparation runs within the existing abortable search lifecycle. Cancellation stops additional hydration; late responses cannot publish results. | Reviewed cancellation during hydration, cached searches, region changes, modal teardown and import search locks. Explicit selection is not replaced by asynchronous scoring. |
| Filesystem / security | No filesystem mutation in application diff. Untrusted titles/reasons use Vue text interpolation and attributes. | Shared slots receive data only; no HTML injection or executable provider content. Demo updates preserve sample files/database. |
| Serialization / identity | Scores use original scan title/author/narrators/duration, never edited manual query fields. Full metadata uses original candidate region. | Automatic identity/ranking mapping is the same extracted implementation. Exact scanned ASIN retains authoritative confidence; manual hydration failures keep the original result selectable with available evidence. |
| Recovery / restart | Chosen manual percentage survives reload. | Changed scan duration recomputes the manual score instead of displaying stale confidence, while preserving the explicit choice. |
| Frontend / backend contracts | No API contract changes. Optional shared-card callback and forwarded result slot are used only by Library Import. | Repair receives no confidence slot or preparation callback. Existing current/in-use/region/no-ASIN selection constraints remain in the shared card. The hidden sizing row forwards details too. |
| Platform behavior | Type checks and Chromium validation on Windows; native Linux frontend test execution. | No new platform-specific path behavior or native dependency. |
| Tests | Checked runtime ranking, unknown duration, hydration, query edits, tagged-ASIN identity, cancellation and manual rescan. | Browser and real-container tests independently exercise result percentages, lower-score selection and reload; actual playground verifies cast hydration and missing duration without browser response interception. |

Neither final pass found a confirmed remaining defect or repository-rule violation. Confidence remains heuristic, and hydration is covered by the existing search timeout/cancellation behavior. Local CodeQL and coverage collection were not run for this frontend addition.
