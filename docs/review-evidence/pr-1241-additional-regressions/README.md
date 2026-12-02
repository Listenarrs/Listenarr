# Additional durable regressions

Source: `7c0bd3b729658731da4f118245eba17c27d87840`.
Tree: `bdb3729ff7b78a40d529443389644ac014e58c39`.

## Added coverage

1. **Complete Repair through the real API.** Generate two 30-second silent AAC tracks inside the existing test container, register them, rank/select the compatible synthetic one-minute edition, change its region from US to UK, confirm Repair, and reload. Verify persisted primary ASIN/region, refreshed catalogue runtime/narrator, identical recorded file rows and unchanged SHA-256 file hashes. This executes Repair; the earlier live test stopped after selection.
2. **Corrupt discovered track.** Add deliberately invalid text as a fourth MP3 beside the valid generated tracks. Verify every track stays listed, total duration is unknown and automatic matching is declined at 37%, even when the candidate duration exactly matches the playable tracks. This is a durable CI case rather than a one-off playground check.
3. **Real browser hydration timeout.** Hold full metadata, advance the browser clock beyond the search deadline, deliver the late response and verify the timeout message, no published result, no selected Repair and no mutation requests. Retry must issue a fresh search and show hydrated catalogue runtime successfully. The test uses virtual time rather than sleeping for 30 seconds.

## Defect found by the new test

The corrupt-track case failed before the production fix. ffprobe rejects the text when given its `.mp3` filename, but both the system and packaged probes can classify the same bytes as CD Graphics video through the extensionless pinned descriptor path. They report a positive `0.003333`-second format duration and exit successfully. The scanner previously counted this as audio duration, yielding `3.003333` seconds for the four-track row.

The parser now requests stream information and credits duration only when an audio stream exists. Missing, malformed, video-only and data-only streams leave duration unknown while preserving tags. A positive audio-plus-cover-art case prevents rejecting legitimate audiobook artwork. The new live case passes with this safeguard; all existing import/Repair scenarios remain passing.

## Local validation

- **80 native Linux backend checks passed**, including parser/scan evidence, architecture and production composition. Seven new parser cases cover stream evidence.
- **7 Repair browser workflow tests passed**, with the strengthened timeout/retry case additionally rerun successfully.
- **28 production-container cases passed**, including the new cases and existing matching, edition, import apply and table flows. The image contains the rebuilt parser and embedded catalogue fixture.
- C#/frontend staged lint and formatting, repository paths, version synchronization and browser type checks passed.
- Two consecutive unchanged adversarial self-review passes completed after the audio-stream safeguard and final assertions. No additional reviewers or agents were used.

**Exact-head CI passed:** all six test jobs (Linux backend, Windows backend, backend integration, frontend unit/type/build/publish, frontend integration and full Linux E2E), CodeQL analyses and version-label validation succeeded. Coverage was skipped by the workflow. [Run Tests](https://github.com/Listenarrs/Listenarr/actions/runs/46902385189) · [CodeQL](https://github.com/Listenarrs/Listenarr/actions/runs/46902385302) · [Checks](ci-checks.json) · [Run/job snapshot](ci-run.json).

## Credential and isolation audit

The new tests use generated silent audio, intentionally corrupt test bytes, the committed synthetic `B00REPAIR2.json` catalogue record and isolated seed databases/filesystems. The host already supplies FFmpeg; no host-runner FFmpeg install or workflow edit is needed. Generated tracks are written as the runner UID/GID, preserving non-root Linux cleanup. Browser API responses are controlled for timeout/selection scenarios; the complete Repair metadata refresh uses the real API and embedded provider fixture.

No private credentials, provider API keys, Prowlarr server details, user library paths or private network endpoints are included or required. Existing test-host outbound stubs and DNS isolation remain in force. Standard CI checkout/container infrastructure is separate from provider credentials; no new secrets or secret configuration were added.

## Review coverage matrix

Both self-review passes used the complete authoritative PR production-file inventory against canary `7289d8ad10161304ba3b7fa2ef1c1b8ec9234d40`, with the six-file follow-up diff and its callers checked in detail.

| Surface | Pass 1 | Pass 2 |
|---|---|---|
| Composition/DI | Reviewed: parser remains static; registrations/lifetimes unchanged | Reviewed: production composition checks passed; test host substitution is limited to outbound catalogue replies |
| Persistence/migrations | Reviewed: no schema change | Reviewed: real Repair persists identifiers/metadata and preserves tracked rows/hashes after reload |
| Concurrency/cancellation | Reviewed: existing owned-process cancellation and pipe draining preserved | Reviewed: actual browser timeout, late completion and fresh retry; no Repair writes |
| Filesystem/security | Reviewed: pinned metadata access unchanged; corrupt data cannot establish audio duration through a video guess | Reviewed: generated paths stay in E2E mount; runner ownership; no private configuration or source library access |
| Serialization/identity | Reviewed: stream kind/type validation before duration; finite invariant seconds; tags retained | Reviewed: audio with artwork remains accepted; strict/advisory matching policies and identifier trust unchanged |
| Recovery/restart | Reviewed: test fixture reset and post-Repair reload | Reviewed: no stale timeout result/cache mutation and successful retry |
| Frontend/backend contract | Reviewed: stored file durations and real catalogue refresh | Reviewed: saved primary ASIN/region, runtime/narrator and unknown-duration UI/selection assertions |
| Platform | Reviewed: native Linux probe behavior and portable parser cases | Reviewed: Linux container/pinned paths, Windows-host fixture operations; exact-head CI supplies native Windows and full Linux validation |
| Tests | Reviewed: reproduced failure before fix; targeted backend and browser checks | Reviewed: final rebuilt-container run; positive cover-art control; all three requested cases automatically discovered by existing jobs |

No confirmed defects remained in either final clean pass. Confidence remains heuristic; requiring an audio stream does not prove that every audio packet decodes or that no undiscovered chapter is absent. Coverage and CodeQL were not run locally for this follow-up; CI status is recorded separately.
