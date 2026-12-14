# First-class author identity

Status: eight architectural decisions approved; isolated domain and opt-in persistence/backfill implementation started. Production migration, runtime integration and final validation are pending.

## Problem

The library stores Authors and AuthorAsins as separate arrays. Author enrichment can compact the identifier list when a lookup fails, and edits/rescans can leave equal-length lists stale. Array indexes therefore cannot prove identity. This surfaced in the iOS author popup (Listenarrs/listenarr-ios#4). The backend already rejects this inference in AudiobookRepository.AuthorLookup.cs, and the web library uses name-based portrait resolution. Those safeguards do not establish durable book-to-author relationships.

Relevant existing code:
- listenarr.domain/Audiobooks/Audiobook.cs and AuthorCacheEntry.cs
- listenarr.infrastructure/Persistence/Repositories/AudiobookRepository.AuthorLookup.cs
- listenarr.application/Audiobooks/Catalog/LibraryAddService.Enrichment.cs
- listenarr.api/Features/Library/LibraryAddWorkflow.cs
- listenarr.application/Audiobooks/Catalog/LibraryListService.cs
- listenarr.api/Features/Library/LibraryQueryWorkflow.cs
- fe/src/views/library/AudiobooksView.vue

## Approved architecture decisions

### 1. Author identity lifecycle — verified automatic merges

Treat authors as first-class library entities. Use stable internal IDs independent of providers and mutable metadata; normalized names are search keys, never unique identities.

- Author: ID, display name, normalized search name, identity status (Unresolved, Resolved, Conflict, Merged), identity revision, nullable merged-into author ID.
- AudiobookAuthor: stable credit ID independent of position, audiobook ID, author ID, credited name, position, provenance/ownership. Enforce unique book/position and foreign keys; preserve credits and ordering.
- AuthorExternalIdentifier: author ID, normalized provider namespace, region where applicable, external identifier and verification provenance. Enforce uniqueness of the provider/region/identifier tuple, including a non-null canonical region sentinel where region is not applicable.
- Automatic merges require verified provider identity evidence or explicit user confirmation; name equality, portrait similarity, and positional legacy ASINs are insufficient. Ambiguous or contradictory evidence enters manual review.
- Merge atomically: reassign credits without losing credited names or ordering, reconcile verified identifiers and dependent references, preserve audit evidence and create a permanent redirect from the retired ID. Resolve redirects to the canonical root, prevent cycles and dangling targets, exclude merged records from counts and normal lists. Never recycle retired IDs.
- Provide manual correction/split and merge review. Splitting requires explicit assignment of affected credits, identifiers, monitoring settings and artwork; never infer ownership from names. Preserve redirect semantics and audit history rather than silently repointing old IDs to an unrelated person.

### 2. Author cache ownership — author/provider/region

AuthorCacheEntry is refreshable metadata, not the authority for author identity or library membership. Replace the current unique normalized-name/region constraint with a unique author-ID/provider/region constraint for verified metadata. Retain provider identifiers separately from cache lifetime. Store portrait candidates, biography, catalogs, timestamps and freshness independently per source. A centralized selection policy chooses the best available verified metadata, with deterministic provider/region preference and protected user overrides. An unavailable provider must not overwrite another source. Quarantine ambiguous legacy cache entries; unverified name-search candidates are separate from identity-owned cache records. Expiration, refresh and deletion must not delete identities or credits.

### 3. Database migration — transactional cutover and durable reconciliation

1. Preflight: quiesce writers/workers, validate the database and disk space, create a consistent SQLite backup using the existing backup infrastructure or an equivalent verified mechanism (including WAL consistency). Abort safely if prerequisites fail.
2. Add schema and constraints using EF migration conventions. Preserve credited names, order, monitoring settings and other dependent records locally; never zip legacy ASIN arrays with names. Backfill stable credits and independent unresolved identities where evidence is insufficient. Existing verified name-to-identifier cache associations are candidates requiring validation in context. No network calls in migration.
3. Validate credit counts/order, referential integrity, dependent records, uniqueness and legacy projections. Commit local migration and authoritative-read/write cutover together, with a durable schema/cutover marker. If provider-specific DDL cannot participate in that transaction, require an equivalent restart-safe staged protocol with normal service gated until integrity validation and cutover are complete. No mixed authoritative reads or writes. On failure roll back or recover from the verified backup; never start against partially migrated data.
4. Resume normal library operation after local integrity is established; external providers must not gate startup.
5. Reconcile in the background using existing durable job infrastructure where suitable. Persist job/credit or identity keys, revision, state (pending, processing, retry scheduled, resolved, manual review, unresolved), attempt count, retry time, sanitized error and expiring lease. Recover expired leases; rate-limit requests, bound retries/backoff, coalesce equivalent lookups without treating results as verified for every credit. Recheck revision and identity before commit.
6. Surface progress and actionable failures/conflicts in the system tasks UI, including pending, resolved, retry and review counts. Progress is observable across restarts. Preserve unresolved credits and allow normal library access while enrichment is pending.

### 4. Concurrency — optimistic revisions and field ownership

Use application-managed revision tokens appropriate for SQLite on author identities and audiobook author-credit aggregates; include monitoring and image revisions where relevant. All writers (imports, add, edits, rescans, refresh, reconciliation, merge/split and cleanup) go through the shared application service. Fetch external data outside write transactions; re-read canonical IDs, expected revisions and ownership, then atomically compare-and-update revisions, related rows and job state in the final transaction. Stale jobs discard obsolete results or retry from current state; uniqueness conflicts resolve by re-read, not duplicate creation.

Track provenance and ownership (provider-managed, imported, user-managed). Protect manual credit edits and portrait overrides from automatic replacement; an explicit unlock restores provider control. Protect removals as well as additions: use aggregate-level credit-list ownership or durable removal/override markers so a later fresh provider response cannot restore a deliberately removed credit. Unrelated metadata may continue to refresh. Expose revision-aware updates using ETag/If-Match where supported; stale preconditions return 412, domain conflicts 409, with actionable error details. Legacy writes without revision headers remain supported under the compatibility policy but must use server-side concurrency/ownership checks; document that they cannot detect all stale client edits. Never hold a transaction across a provider request.

### 5. API compatibility — additive canonical projections

Add authorDetails to library list and detail responses. Include stable author ID, credited/display name, position, identity status, nullable versioned image URL and verified provider identifiers. Both endpoints project the same canonical relationships; existing authors string array remains a convenient ordered display projection.

```json
{
  "authors": ["Author A", "Author B", "Author C"],
  "authorAsins": [],
  "authorDetails": [
    {"id":101,"name":"Author A","position":0,"identityStatus":"resolved","imageUrl":"/api/v1/authors/101/image?v=2","identifiers":[{"provider":"audible","region":"us","identifier":"ASIN_A"}]},
    {"id":102,"name":"Author B","position":1,"identityStatus":"unresolved","imageUrl":null,"identifiers":[]},
    {"id":103,"name":"Author C","position":2,"identityStatus":"resolved","imageUrl":"/api/v1/authors/103/image?v=1","identifiers":[{"provider":"audible","region":"us","identifier":"ASIN_C"}]}
  ]
}
```

Return a legacy authorAsins array only when every credit has exactly one unambiguous verified applicable Audible ASIN for the selected region and in the same order as authors; otherwise return an empty array. This is intentionally safer than compacting entries, but changes legacy behavior and requires consumer tests. Never use incoming legacy arrays as positional identity evidence. Accept legacy name edits through the central identity service, preserve relationships for unrelated updates, validate structured ID writes, reject incompatible simultaneous representations, and protect manual changes. Generate all legacy projections from canonical data after cutover rather than maintaining independent arrays.

Proposed authenticated endpoints: GET /api/v1/authors, GET /api/v1/authors/{id}, GET /api/v1/authors/{id}/image, GET /api/v1/authors/{id}/audiobooks, POST /api/v1/authors/{id}/refresh. Define canonical redirect behavior for API clients, pagination, authorization and error semantics before implementation. Batch list DTO queries and avoid N+1 provider/DB requests. Update OpenAPI/generated contracts, web and iOS consumers. Document and progressively deprecate authorAsins; removal only in a communicated breaking API release. Do not remove authors simply because structured details exist.

### 6. Author monitoring — canonical relationships and safe acquisition

Audit and migrate monitored authors, quality profiles, catalog/discovery state, cached related authors and queued acquisition references to canonical author IDs. Preserve monitoring intent and preferences; do not require users to reconfigure monitoring after upgrade. Keep monitoring configuration distinct from author identity. For merges, preserve a sole monitored configuration; consolidate identical configurations; retain conflicting configurations for manual review and pause affected automatic acquisition rather than broadening policy silently. Unmonitored identities remain unmonitored.

Allow unresolved monitoring intent, but pause automatic acquisition until verified identity and applicable rules are valid. Catalogs are discovery data, not authoritative book membership. Evaluate rules for coauthors, then deduplicate acquisition at the existing book/edition identity boundary, respecting quality and edition distinctions. Reuse existing acquisition infrastructure, with durable idempotency and canonical ID/revision/monitoring revalidation before dispatch. Reconcile already queued jobs and avoid duplicate downstream effects across retries; use existing durable dispatch mechanisms where available. Make blocked acquisition status and reasons visible.

### 7. Portrait caching — identity-scoped revisions and atomic publication

Use separate author and audiobook image namespaces. Scope author cache keys by server/tenant boundary as applicable, resource type, canonical author ID, provider, region and selected representation revision; clients also isolate their cache by connected server and authorization context where necessary. Dedicated author image endpoint returns authenticated versioned URLs; retain generic legacy image endpoint during transition. Use HTTP validators (ETag, Last-Modified, conditional GET/304) and appropriate private cache policies for authenticated representations.

Track persistent portrait revision separately from identity revision. Increment it when selected bytes change, a verified identity is corrected, an override changes, or an image becomes invalid; do not churn on biography-only edits or identical content. A temporary provider outage may retain a last verified portrait, but known misattribution must invalidate immediately and show a placeholder. Prevent old version URLs or validators from serving an invalidated identity's bytes, including after merges and splits; document revalidation policy for cached clients.

Stage candidate downloads, validate author association, remote URL safety, bounded response size and image decoding; compare hashes; publish validated bytes atomically with revision-checked metadata. Because filesystem and DB commits are not one atomic transaction, use immutable staged blobs plus a transactional pointer/revision update and restart-safe cleanup; never expose a missing or half-written selected image. Notify clients through existing realtime mechanisms where appropriate; retire obsolete unreferenced blobs without deleting book artwork. Protect custom user portraits from automatic replacement; support refresh, set custom portrait and reset-to-automatic. Require explicit review of conflicting protected overrides during merges/splits.

#### Alignment with shared image representations (historical prototype #733)

[PR #733](https://github.com/Listenarrs/Listenarr/pull/733) demonstrated filesystem-backed cover thumbnails and reported substantial reductions in transferred image bytes on a large library. Its final revision removed the sidecar database and negative-cache persistence. Reuse the useful design concepts, not the historical patch or its filename-based cache identity.

- Separate authoritative image selection (owned by the canonical entity and its revision) from disposable derived representations. Define a reusable representation contract for author portraits, audiobook covers and series artwork; each resource retains its own canonical identity and namespace. Do not require an ASIN or a display name as the universal key. Include the selected source revision or content fingerprint and the normalized representation/profile version in the derivative key; maintain server and authorization isolation.
- Keep the original selected image intact. Support a finite allow-list of representation profiles (for example, grid and high-DPI grid); exact dimensions, encoding, quality and client selection are to be validated. Never upscale. Omission of a profile preserves existing endpoint semantics. The application owns selection and representation policy, infrastructure owns bounded decoding, storage and atomic publication, and the API owns authorization, HTTP caching and representation negotiation.
- Use the existing filesystem-backed image cache and existing durable identity/selection metadata; no sidecar database or second authoritative image cache. Derivatives are rebuildable and must not participate in identity resolution or require a schema migration solely to track generated files.
- Coalesce duplicate requests per derivative and globally bound decode concurrency, input bytes, decoded dimensions/pixels and queued work. Prefer incremental, deduplicated generation on source publication or demand, with optional bounded, cancellable backfill for legacy images rather than periodic full-library decoding. Publish atomically, discard incomplete output and recheck the selected revision before serving or publishing a generated representation.
- Invalidate derivatives and their HTTP validators on source replacement, identity correction, merge/split, manual override or known misattribution. Never fall back to a stale or unauthorized original or derivative; a fallback to the current verified original is permissible where appropriate. Preserve the existing private-cache/authorization rules and document that already cached client bytes cannot be remotely revoked. Integrate derivative retention, quota and orphan cleanup with the existing cache lifecycle; cleanup must not remove referenced originals or another resource's images.
- Preserve cacheable placeholders; do not treat provider timeouts, authorization failures or transient errors as definitive absence. Persistent negative caching is not required for this alignment and should be justified separately by measured provider traffic.

**Scope boundary:** #1271 must establish compatible identity, revision, authorization and invalidation contracts for author portraits and avoid author-only assumptions that would prevent shared representations. Full thumbnail generation, audiobook/series adoption, pre-generation and performance tuning are follow-up work, not prerequisites for author identity cutover unless needed to satisfy its existing correctness gates. No thumbnail performance improvement is claimed by this design change.

### 8. Unresolved deduplication — evidence-based, non-destructive grouping

Reuse verified canonical identities or explicitly selected user identities. Preserve independent unresolved credit identities across different books when evidence is insufficient, even if names match. Give each credit a stable ID independent of position; repeated import/rescan/enrichment of the same logical credit must reuse it. Use existing stable book/import identifiers and explicit credit reconciliation rather than position or name alone to distinguish reorder, removal and replacement. Enforce uniqueness for verified external IDs and handle concurrent insert races by re-reading the winning canonical record.

Group possible matches by normalized name/region for presentation and lookup coalescing only. Never treat a candidate group as a permanent author identity, grant it automatic acquisition, or assign one result to all credits without per-credit verification. Provide a review queue to confirm identities, select alternate matches, keep separate, retry, correct/split prior associations; persist explicit rejected merges/keep-separate decisions so they are not repeatedly suggested or silently reversed. Record evidence and decisions durably. Cleanup is eligible only for unreferenced unresolved identities after a retention period; recheck credits, monitoring, jobs, redirects, protected metadata and other references transactionally before deletion. Retain redirect tombstones; expire provider caches independently.

## Architecture boundaries and implementation plan

Follow BACKEND_ARCHITECTURE.md: domain owns entities/rules; application owns identity resolution contracts, selection policy and orchestration; infrastructure owns EF/SQLite, filesystem, metadata provider adapters and background job execution; API owns HTTP contracts and hosting. Audit all author/ASIN writers and readers (including author cache uniqueness, monitoring, catalog, image and acquisition workflows), existing migrations, backup/job mechanisms and legacy clients before implementation.

Deliver as reviewable dependent phases: (1) schema, backup and local migration/cutover; (2) shared resolver, write paths, cache and monitoring reconciliation; (3) additive API and identity-scoped portrait endpoints; (4) web/iOS adoption, review/progress/manual controls and legacy deprecation. Phase boundaries must not expose a partially migrated authoritative model in production: keep unfinished paths gated or land dependent phases together before enabling cutover. The first two implementation slices add isolated domain models, pure policy rules, opt-in EF mapping and a local backfill primitive; they do not register the new EF entities in the production context, change existing reads/writes, or enable cutover.

## Required regression and integration tests

- Missing middle identifiers, stale equal-length arrays, author reordering/replacement/removal, repeated imports/rescans, same-name distinct authors and multiple verified regional identities.
- Verified concurrent inserts/merges, ambiguous and rejected merges, manual splits, redirect cycle prevention, canonical reference preservation and correct counts.
- Independent provider/region cache ownership, deterministic verified selection and legacy cache quarantine; cache expiration never removes identity.
- Real supported SQLite database migration with incomplete/corrupt metadata, monitoring references, consistent backup/restore, injected crash before/during/after cutover, restart and reconciliation lease recovery; provider unavailable at startup; validate credit counts/order and integrity.
- Stale background job vs manual edit/removal, simultaneous edits/merges, retries and idempotence, protected credit lists and explicit unlock, revision preconditions and domain conflicts.
- Library/detail DTO parity, safe complete/empty ASIN projections, legacy writes, conflicting inputs, generated contracts, old-client empty-array behavior, endpoint authorization and bounded query counts.
- Monitoring settings merge/conflict preservation, unresolved acquisition paused, multiple coauthors discovering one edition, concurrent/retried dispatch and queued-job revalidation.
- Author/book cache isolation, version/validator changes, wrong-image invalidation, temporary outage retention, manual override, merge/split, unsafe image rejection and crash-safe publication/cleanup.
- Author portrait representation contract: namespaced identity/revision keys, source-change and misattribution invalidation (including in-flight generation), authorization and legacy original-response compatibility. Follow-up thumbnail implementation must additionally test profile allow-list, collision isolation, bounded concurrent generation, corrupt/oversized images, cancellation and atomic publication, cleanup and conditional GET; benchmark cold/warm grid and list views on a representative large library in a live container, recording transferred bytes, first-visible-cover latency, server CPU/memory, browser memory and disk growth against Canary.
- Candidate grouping without identity collapse, per-credit verification, durable keep-separate decisions, and orphan cleanup racing with new references.
- Build and integration tests plus live container upgrade from representative legacy data; exercise web/iOS API consumers and verify actual portraits. No test is considered passed until executed on implementation.

## Remaining implementation details

The eight policy decisions above are settled. Exact EF schema/types, evidence verification rules per provider, deterministic regional/source preference, backup and recovery integration, redirect/split API semantics, lease/retention durations, authorization, notification contracts and retirement window must be specified and reviewed against the actual repository before shipping. These are engineering details to resolve, not permission to weaken the approved invariants. Initial domain implementation exists; no database migration, production integration or live validation has been completed in this PR.

## Implementation checkpoint: isolated domain foundation

Implemented AuthorIdentity, AudiobookAuthor and AuthorExternalIdentifier domain types and AuthorIdentityRules for redirect traversal and all-or-nothing legacy ASIN projection. Tests cover missing middle credits, same-name distinct identities, competing identifiers (including uncredited owners), regional selection, unverified claims, malformed identifiers, duplicate/gapped credits and redirect corruption. Static review tightened gap detection and validates ASCII ASIN characters before case normalization.

The projection requires a complete credit list and all competing verified identifier claims from one consistent server-owned snapshot. The application/persistence layer must enforce this precondition, verification provenance, globally unique identifiers and revision checks; the helper does not authenticate provider evidence itself. Before integrating the helper into library-wide DTO projection, build a reusable batch index rather than repeatedly traversing every author identifier per book. Entities are deliberately not registered with EF until a tested migration and gated write-path strategy are in place.

Initial audit confirmed independent ASIN append logic in LibraryAddService.Enrichment.cs and LibraryAddWorkflow.cs. Both must be replaced by the shared identity service; the audit is not exhaustive. DevSpace workspace opening failed, and the fallback container cannot resolve github.com and has neither Docker nor the .NET SDK. The 12 initial xUnit tests subsequently passed in both Linux and Windows CI; backend integration and CodeQL also passed for commit 6d92b20. The aggregate workflow failed on formatting and Docker Deluge E2E; the latter is not established as caused by author changes. Formatter diagnostics in the new tests were corrected. Do not treat this checkpoint as a migration or production-ready fix.

## Implementation checkpoint: opt-in persistence and local backfill

Added AudiobookAuthorState (aggregate revision and manual credit-list protection, including intentional empty lists), explicit AuthorIdentityModel EF configuration, and AuthorIdentityBackfill. The configuration is intentionally not auto-discoverable by production ListenArrDbContext. A test-only derived context registers it and exercises the candidate schema against real SQLite; the production model and migration snapshot are unchanged.

The relational model has restrictive author references, cascading credit/state deletion when a book is deleted, unique book/position and case-insensitive stable credit IDs, nonunique author search names, verified-only external identifier rows, canonical provider/region/ASIN checks, and concurrency tokens. Identifier evidence and long redirect cycles still require application-layer verification. Provider identifiers for unknown namespaces remain case-sensitive pending provider-specific normalization. Normalized search names in this slice use trim + NFC + invariant uppercase as a conservative candidate key; existing legacy normalizers differ and must be reconciled before client/API integration. Do not use this key as identity proof.

Backfill requires a dedicated empty context and caller-owned transaction with savepoint support, empty target tables, and valid positive book IDs. It reads legacy author JSON directly in bounded book batches rather than relying on potentially forgiving converters, preserves credited strings and positions, creates independent unresolved identities (including same-name credits), and deliberately ignores AuthorAsins. Every book receives a credit-state row even if it has no authors. Malformed JSON or blank/NUL credits fail with book-specific diagnostics rather than silently dropping data. Persisted credits are read back and checked against source ordering, names and identity assignments, then aggregate counts are validated. Savepoint rollback protects earlier batches on later failure; the coordinator must abort the whole migration transaction on any exception and gate all writers before invocation. The helper refuses to overwrite a nonempty target. A committed cutover marker, backup, EF-scaffolded migration, monitoring/cache reconciliation and runtime integration remain to be implemented.

Adversarial review tightened SQLite constraints against NUL truncation, case-variant credit keys, invalid ownership values, nonpositive author IDs and incomplete backfill validation. Added SQLite integration test source for opt-in model isolation, preserved credits/identities, invalid legacy data and rollback of earlier batches, retry after outer rollback, nonempty target refusal, uniqueness/foreign keys, identifier validation and stale revision rejection. A local Python SQLite 3.46.1 smoke test using equivalent hand-written DDL passed 11 constraint/savepoint checks; this is NOT the EF-generated schema, .NET test execution, a legacy upgrade or a live application container test. DevSpace is not available in the current session; local Docker/.NET remain absent. New .NET tests and full CI still require confirmation on the latest commit.
