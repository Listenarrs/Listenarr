# Adding a download client

Implement the adapter, define its settings, register its services, and add protocol fixtures and tests. Shared selection, torrent classification, and the settings editor discover registered `IDownloadClientAdapter` implementations. Do not add client-name switches to those paths.

## Adapter and definition

- Implement `IDownloadClientAdapter`. Keep transport, authentication, external IDs, categories, polling, import lookup, and removal behind it. Return remote paths unchanged; the gateway owns remote path mapping and filesystem identity checks.
- Supply `Definition` beside the adapter. Its ID and protocols must match `ClientType` and `Protocols`. The catalog rejects mismatches and duplicate IDs. Keep identifiers stable once released.
- Define a display name, default port, port guidance, selection order, and settings fields. Fields describe a group, label, type (`text`, `password`, `boolean`, or `select`), default, required status, help, placeholder, and select options. Username/password use `Location: "configuration"`; other fields use the existing settings dictionary. Do not put credentials into schema defaults.
- Mark every secret as a `password` field, even if its name does not contain “password”, “token”, or “key”. The controller uses this metadata to preserve blank or masked saved values and redact responses. Changing client type does not inherit credentials.
- Use option aliases for supported legacy values. `AllowUnlistedValues` is reserved for settings whose existing planner intentionally accepts arbitrary values with a fallback. Set `Trim` only when the setting requires it; category names and other exact values retain whitespace. Backend validation runs before saving or testing a connection; protocol-specific validation still belongs to the adapter.

The existing persisted format is unchanged: connection fields remain on `DownloadClientConfiguration`, client settings remain in its JSON dictionary, and unknown saved settings survive edits to the same type. Explicitly clearing ordinary fields removes them. Secret fields retain the existing blank-means-keep behavior.

## Registration and selection

Register the adapter as a scoped `IDownloadClientAdapter`, together with its workflows and HTTP client, in the infrastructure download-client registration. Keep circuit breakers isolated and cookies under the adapter's authentication policy. The catalog is scoped because adapters can have scoped dependencies; do not capture it in hosted-service singletons. Resolve it inside the operation's scope.

Manual and automatic selection both use `DownloadClientSelector` and `IDownloadClientCatalog.Select`. Enabled configurations are filtered by registered supported protocols, then ordered by the definition's `SelectionOrder`. Equal priorities retain configuration order. Existing precedence is qBittorrent → Transmission → Deluge for torrents and SABnzbd → NZBGet for Usenet. New clients default to order 100. Explicit choices continue through the gateway's supported-protocol check. DDL stays internal.

The authenticated `GET /api/v1/download-clients/definitions` endpoint supplies the generic Vue editor. No frontend union, port map, authentication switch, or conditional form section is required for a new identifier. An optional SVG under `fe/src/assets/icons/clients/{identifier}.svg` is discovered automatically.

## Safety contract and tests

Inherit `DownloadClientAdapterContract` from `tests/Common/DownloadClientAdapterContract.cs` and supply a real adapter plus a protocol fixture. Torrent adapters inherit `TorrentDownloadClientAdapterContract`, which additionally checks that live seeding items cannot authorize movement. All five existing clients run the common suite for verified submission IDs, cancellation, failed/incomplete polling, and tracked identity after category changes. `DelugeAdapterContractTests` retains an additional import-resolution source-protection test; the other clients demonstrate the reusable controlled protocol fixture. Extend client-specific tests for rejection, rollback, authentication, state transitions, and current-source verification. Some protocols need additional cases beyond the common contract.

Failed polls must throw. Partial polls must report an incomplete snapshot or throw; absence in a partial snapshot cannot authorize cleanup. `GetTrackedQueueAsync` ignores configured categories and returns identity-only rows. Those rows do not authorize importing, moving, or deleting files.

Movement and removal permissions remain per-item decisions from current client state and ownership. Definition metadata never grants them. Preserve remote Windows/Unix/UNC paths, current-source verification, and seeding files. Recheck live state before actions; cached telemetry is insufficient.

For real-client E2E scenarios, reuse `fe/playwright/e2e/support/download-client-fixtures.ts` for synthetic audio, private loopback web-seed torrents, and bounded Docker commands. Use the existing isolated stack and `ListenarrApi` helper in `support/test.ts`; clean up sidecars in `finally`. The Deluge scenario demonstrates both direct and mapped paths, paused submission, import, and retained seeding sources. Never use public downloads or a user's configured clients as fixtures.

`live-download-clients.spec.ts` covers qBittorrent, Transmission, SABnzbd, and NZBGet with direct and remotely mapped paths. Each scenario uses the production catalog and generic UI to test, save, reopen, and resave the client before submitting a real download and importing it. Imported audio is checked by SHA-256; torrent sources must remain intact and available for seeding. The Usenet clients fetch a single synthetic yEnc article from the loopback-only `nntp-fixture.py` server. Client images are pinned by digest, and the test host permits only the fixed loopback protocol endpoints. Metadata fixtures and deterministic worker triggers are test-host controls; the download client APIs and transfer/import paths are real.

Run all five clients with Docker available: `node scripts/e2e/run.mjs -- --grep "live client|Deluge imports"`. These scenarios also run in the ordinary full browser E2E suite.

A separate SABnzbd recovery case uses direct paths and withholds the NNTP greeting on the first two connections (including its address probe), requiring the real client to time out and reconnect before downloading. The local news-server configuration uses SABnzbd's minimum supported 20-second connection timeout so retries fit inside the unchanged 90-second completion check. The test verifies the client's timeout log, successful history, and the exact imported audio hash; no client status or transfer is simulated. The ordinary direct and mapped SABnzbd cases inject no failures, keeping path-mapping coverage independent of connection recovery.

Create the SABnzbd news server through its configuration API after startup. Pre-populating a server in a minimal INI runs legacy conversions that force one pipelined request; a newly configured server uses two. The fixture reads the resulting configuration back and checks that the current default is retained.

After changing definitions, capture the authenticated definitions response into `fe/src/__tests__/fixtures/download-client-definitions.json`. This is test data, not a production registry. `DownloadClientCatalogTests.FrontendSchemaFixture_MatchesRegisteredProductionDefinitions` verifies it against registered production adapters. Add a frontend test configuring the new schema; the future-client test demonstrates an identifier with previously unknown fields.

Run the focused adapter/catalog/API/form tests, the complete production service-graph validation, formatting, frontend type checking and API contract checks. Run native Windows and Linux backend checks and the existing real-client E2E suite on the final commit. A platform skip does not validate that platform.
