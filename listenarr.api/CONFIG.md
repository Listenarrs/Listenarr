# Listenarr API Configuration

Listenarr stores runtime configuration and user data beneath the active content root.

- Local development: launch profiles set `LISTENARR_CONTENT_ROOT=../.env/development`, so runtime files live under `.env/development/config/`.
- Docker: the content root is `/app`, so runtime files live under `/app/config/`. Mount `/app/config` as a persistent volume.
- Tests and specialized hosts can override the content root or SQLite path to avoid shared state.

## Config Folder Structure

```text
config/
|-- appsettings/
|   `-- appsettings.json
|-- cache/
|   `-- images/
|       |-- authors/
|       |-- library/
|       |-- negative/
|       |-- series/
|       `-- temp/
|-- database/
|   `-- listenarr.db
|-- dataprotection-keys/
|-- ffmpeg/
|-- logs/
|   `-- listenarr-YYYYMMDD.log
`-- temp/
    `-- downloads/
```

## Directory Purposes

### appsettings/

Contains external application configuration:

- `appsettings.json` - Runtime overrides such as logging levels.

On first startup, the API creates `config/appsettings/appsettings.json` under the active content root if it does not exist. In local development that file is `.env/development/config/appsettings/appsettings.json`.

### cache/images/

Stores cached book cover, author, and series images:

- `temp/` - Temporary cache for newly downloaded images.
- `library/` - Permanent book cover cache.
- `authors/` - Permanent author image cache.
- `series/` - Permanent series image cache.
- `negative/` - Empty marker files that remember completed no-image provider lookups for 24 hours, scoped by identifier and region. Provider errors and transient candidate download failures remain retryable. Successful caching or image deletion clears all markers for the identifier; daily cleanup removes expired markers.

### database/

Contains SQLite database files:

- `listenarr.db` - Main application database.

### dataprotection-keys/

Contains ASP.NET Core data protection keys used for authentication cookies and related protected payloads.

### ffmpeg/

Optional. ffprobe ships with the application as a NuGet-provided binary; an `ffprobe` (or `ffprobe.exe`) placed here is used only when no packaged binary matches the running platform. Nothing is downloaded here. Older releases downloaded ffprobe into this directory on every platform; such a copy is ignored while a packaged one exists.

### logs/

Contains application log files:

- Daily log files named `listenarr-YYYYMMDD.log`.
- Automatically cleaned up by the application according to retention settings.

### temp/downloads/

Temporary storage for DDL (Direct Download Link) files:

- Files download here first, then get processed and moved to final locations.
- Automatically cleaned up after successful processing or after retention expires.

## Important Notes

- The `config/` folder contains user-specific data and should be backed up.
- Database files are SQLite-based and contain application data.
- Temp and cache directories are automatically managed by background services.
- Log files can contain sensitive diagnostic data; restrict access accordingly.

## ExternalRequests Configuration

The application supports an `ExternalRequests` configuration section that controls retry behavior for external scrapes (Amazon/Audible) and a named `us` HttpClient used for US-domain retries when necessary.

Example `config/appsettings/appsettings.json`:

```json
{
  "ExternalRequests": {
    "PreferUsDomain": true
  }
}
```

- `PreferUsDomain`: when true, services attempt a retry using a `.com` (US) domain if a localized, redirected, or noisy page is detected.

## Logging Configuration

Set `LISTENARR_LOG_LEVEL` for runtime overrides, or edit `config/appsettings/appsettings.json` under the active content root and set `Serilog:MinimumLevel:Default` or `Logging:LogLevel:Default`.

Accepted log levels are: `Verbose` (or `Trace`), `Debug`, `Information`, `Warning`, `Error`, `Fatal` (or `Critical`).
Log level parsing is case-insensitive. If an unrecognized log level is specified, a startup warning is logged to the console and the level falls back to the underlying configuration or `Information`.

### Credential-safe integration diagnostics

Debug logging records HTTP pipeline method, outcome, status and elapsed time. Trace (Verbose) also records transport attempts inside the retry pipeline and approved integration-specific fields. For integrations with a source-aware diagnostic policy, destinations include the recognized route template; unknown path segments, URL userinfo, query contents and fragments are omitted. For requests without that policy, the generic HTTP logger does not guess whether the destination contains credentials.

The existing `Listenarr:EnableRequestBodyLogging` setting enables request-body metadata such as content length, not a raw payload dump. Selected operations emit structured diagnostics after their input has already been interpreted. Unknown webhook destinations omit their entire authority; known providers retain fixed endpoint diagnostics.
Debug and Trace do not enable raw passwords, API keys, tokens, cookies or arbitrary request/response bodies. Failure diagnostics use safe error metadata instead of remote exception messages. Downloaded logs replace recognizable network addresses with numbered host aliases that are consistent within each export, omit unknown URL paths and query strings, and mask Data Protection key identifiers. Ports and recognized diagnostic routes remain visible. When authentication is enabled, log history, exports and the live log hub require an administrator session or API key. The in-app log viewer and stored log files retain the original entries. Log downloads read a fixed snapshot incrementally and stage only the anonymized output in a private temporary stream that is discarded when the download completes. Historical log files are not rewritten; review old logs before sharing them and rotate credentials that may have been exposed in earlier versions.
