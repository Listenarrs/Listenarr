# Shared audiobook matching

These frontend modules can be used without the Library Import store or its item model:

- `confidence.ts`: pure duration comparison, weighted scoring, ranking, automatic decision policy and formatting. Per-call policies are immutable; invalid weights, thresholds and evidence scores are rejected.
- `identity.ts`: conservative title/author/narrator name comparison shared with conflict warnings.
- `bookMatching.ts`: `MatchReference`, candidate evidence mapping, `rankBookCandidates` and `assessBookCandidate`.
- `references.ts`: adapters for scanned imports and existing library books. Reference evidence stays independent of editable search fields.
- `services/matchingCandidates.ts`: optional metadata hydration, region handling and cancellation/stale-request guards, without selecting a result or mutating screen state.
- `components/domain/bookMatch/MatchConfidence.vue`: shared percentage, catalogue runtime and evidence tooltip.

## Use from a screen

```ts
const reference = audiobookReference(book)
const results = await prepareSearchMatches(providerResults, reference, {
  region,
  signal,
  policy: REPAIR_MATCH_POLICY,
})
const assessment = assessBookCandidate(reference, results[0], REPAIR_MATCH_POLICY)
```

Pass the assessment, `reference.durationSeconds` and a source label to `MatchConfidence`. A screen with its own metadata can construct a `MatchReference` directly instead of using an adapter.

`DEFAULT_MATCH_POLICY` preserves Library Import's 70/20/10 duration/title/author weighting, 90% minimum, five-point lead and strict identity/narrator gates. A caller can supply a per-call policy with different weights or decision thresholds. `chooseCandidate` performs the automatic decision separately from scoring. Contradictory identity cannot become automatically eligible merely by using advisory scoring.

`REPAIR_MATCH_POLICY` treats the existing title/author/narrator as advisory, since they may belong to the incorrect match being corrected. It disables automatic selection. Repair still requires the user's existing explicit choice and confirmation; current-record, region and record-ownership restrictions remain in force.

## Evidence provenance

`audiobookReference` sums the durations of every tracked file only when all are available and the declared file count agrees. It does not substitute catalogue `book.runtime` for measured file duration, and does not trust the existing catalogue ASIN as independent identity proof. Its tooltip calls this **recorded file duration**, not a fresh scan.

`trustedAsin` is opt-in evidence for callers that possess an independently trusted identifier, such as a scanned file tag. Do not populate it from the current match being repaired or from an editable search field. `identityMatches` reports actual identity agreement even when an advisory policy assigns a nonzero ranking score.

The shared search cache holds raw provider results. Hydration, ordering and confidence are applied again for each reference book, so cached results cannot inherit another book's runtime or narrator assessment. Cancellation prevents late results from being published and stops additional hydration requests; an already-running metadata request uses the API's existing request lifetime.

Confidence is a heuristic ranking score, not a calibrated probability or proof of edition identity. This TypeScript module is for frontend callers; it does not introduce a server-side matching API or alter the backend release scorer.
