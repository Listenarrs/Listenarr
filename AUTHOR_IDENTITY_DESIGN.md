# First-class author identity

Status: proposed (design review; no runtime or schema changes in this PR).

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

## Decision proposed

Introduce durable author identities independent of metadata caches:
- Author: internal ID, display name, normalized search name, resolution status. Name is not a unique identity.
- AudiobookAuthor: book ID, author ID, credited name, position. Preserve credit order and unresolved credits; a unique book/position constraint prevents ambiguous ordering.
- AuthorExternalIdentifier: author ID, provider namespace, region where relevant, external ID; unique provider/region/identifier association. Normalize provider-specific identifiers consistently. Do not conflate distinct people sharing a name.
- AuthorCacheEntry remains refreshable metadata (portrait, biography, catalog); associate cache data to verified identity rather than treating cache lifetime as library identity.

Keep domain rules in domain, orchestration/contracts in application, EF Core and provider adapters in infrastructure, and HTTP contracts in API per BACKEND_ARCHITECTURE.md.

## Write paths and reconciliation

Use one application-owned author identity service across add/import, manual edits, metadata refresh, rescan and enrichment. Audit all writers of Authors and AuthorAsins before cutover. Accept explicit provider name/identifier pairs only when identity is established; never reconstruct associations by index. Preserve unresolved credits with a stable local identity, even if metadata is unavailable. Reconcile conflicting candidates without guessing; same-name matches alone must not silently merge identities. Apply changes transactionally, preserve ordering, handle concurrent edits and retries idempotently. Do not replace manually edited credits with stale enrichment results.

## Migration and compatibility

1. Add relational schema and indexes using the project's EF migration conventions.
2. Backfill from existing credited names and positions without network requests or positional ASIN assignment. Preserve ambiguous credits separately until identity can be established. Existing name-to-ASIN cache entries are candidates, not proof where ambiguous.
3. Run resumable, rate-limited reconciliation outside schema migration. Preserve data on partial failure and restart. Record unresolved/conflicting identities for retry or manual correction.
4. Switch reads and writes coherently; avoid divergent dual-write sources of truth. Keep legacy API fields during the compatibility window and document that authorAsins is not positional. Derive legacy projections from the canonical model once cutover is complete.
5. Invalidate obsolete portrait cache keys without deleting unrelated book artwork. Never reuse an image from an unresolved or mismatched author.

## API proposal

Add authorDetails to both library list and detail DTOs, retaining existing fields initially. Each entry contains stable author ID, display/credited name, position, and nullable image URL. Example:

```json
{"authorDetails":[{"id":101,"name":"Example Author","position":0,"imageUrl":"/api/v1/authors/101/image"},{"id":102,"name":"Unresolved Coauthor","position":1,"imageUrl":null}]}
```

Proposed authenticated endpoints: GET /api/v1/authors, GET /api/v1/authors/{id}, GET /api/v1/authors/{id}/image, GET /api/v1/authors/{id}/audiobooks, POST /api/v1/authors/{id}/refresh. Define pagination, authorization, error semantics and caching before implementation. Resolve library author DTOs in batches; avoid per-book/author provider requests or N+1 database queries. Clients render portraits lazily from stable URLs with validators, and use placeholders when unavailable. Update generated contracts and web/iOS consumers after the additive API ships.

## Delivery sequence

- Schema and migration with tests against actual supported database versions.
- Shared identity resolver and all metadata writers; reconciliation and concurrency tests.
- Additive API projections and author endpoints; performance and authorization tests.
- Web/iOS adoption and legacy deprecation; removal only after compatibility policy permits.

## Acceptance criteria

- Missing middle author identifier and stale equal-length arrays never misattribute portraits.
- Reordered, replaced and removed authors preserve intended credits and ordering.
- Same-name different authors remain distinct; one author may have multiple verified regional identifiers.
- Failed enrichment and retries are safe; interrupted migration/reconciliation resumes without data loss.
- List and detail endpoints agree on author identity; old clients retain supported behavior.
- Author image caches are isolated by verified identity; missing images use placeholders.
- Large library queries avoid N+1 lookups; authorization remains consistent with existing library APIs.
- Integration tests cover migration, manual edits, imports, refresh/rescan, and concurrent updates.

## Open decisions

Identity merge/split administration, region selection, handling of historical same-name credits, and the legacy-field retirement window require maintainer agreement. This document proposes the direction, not a claim that all write paths have been audited or that implementation is complete.
