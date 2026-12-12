# Real download-client matrix

Run from the repository root with Node and a Linux Docker daemon. This suite is
opt-in because it builds the application and test host, downloads pinned client
images when absent, and creates a fresh stack per case.

```sh
npm run test:e2e-client-matrix
npm run test:e2e-client-matrix -- --phase all
npm run test:e2e-client-matrix -- --client qbittorrent --volume same --phase before
```

The default matrix covers qBittorrent, Transmission, Deluge, SABnzbd and NZBGet,
same-volume hardlinks and cross-volume copy fallback for uninterrupted imports.
Use `--phase all` to also interrupt imports immediately before and after persisting
the FilesImported checkpoint, or `--help` to select a subset. Each case submits a real private
trackerless torrent or a fixture NZB through the normal download API, waits for
actual client completion, and checks two distinct generated WAV files, mapped
paths, logical placement, chapter filenames, SHA-256 hashes, source retention,
device/inode identity, repeated cycles and the terminal job state.

The opt-in test host enables narrowly scoped loopback-only fixtures and a
one-shot crash interceptor keyed to the download ID. The interceptor terminates
the test process at the real database save boundary, and the test verifies the
persisted checkpoint and recovery of the same job after restart. The test host
drives monitor/import cycles manually and calls the production startup recovery
service; this does not exercise the normal hosted-worker scheduler. No
production endpoints, outbound URL policy changes, or real media are involved.
The separate direct-download HTTP path is not covered.

Known limitation: on a case-insensitive Windows-backed Docker bind mount,
same-volume `--phase before` can fail when the published source files are
already hardlinked and their source case-sensitivity probe is inconclusive.
This is tracked in [#1293](https://github.com/Listenarrs/Listenarr/issues/1293)
and reproduced on canary. The recovery case intentionally remains an assertion
of successful recovery, not a skipped or expected-failure test. The default
uninterrupted matrix does not exercise that crash boundary.

Images are pinned to digests and pulled only when absent using the shared
bounded registry retry helper. Client configuration is generated in disposable
containers; test containers and run-specific application images are removed
after the run. Do not point these scenarios at a real library or client.
