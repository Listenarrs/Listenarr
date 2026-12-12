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
service in the default recovery matrix. No production endpoints, outbound URL
policy changes, or real media are involved.
The separate direct-download HTTP path is covered by the explicit public-network test below.

## Real direct HTTP downloads (opt-in external network)

```sh
npm run test:e2e-public-direct
npm run test:e2e-public-direct -- --action move --count 2
```

This command builds the checkout and runs isolated single-file and two-file
Copy/Move scenarios using the normal hosted direct-download and import workers.
It downloads two small recordings from the public-domain LibriVox item
[`psalm_of_life_1902.poem_librivox`](https://archive.org/details/psalm_of_life_1902.poem_librivox)
at Internet Archive (about 6 MB total across the four cases). The fixture
submits a trusted reference through the normal download API, rather than
inserting a completed download. It checks published sizes and SHA-1 hashes,
logical placement, naming, durable job/import history, retained or removed
staging files, and absence of partial files. SHA-256 hashes are logged as well.

The separate test-host flag permits the production `DirectDownload` HTTP
client to reach only the two fixed HTTPS artifacts and their Archive storage
redirects. The existing source policy and resolved-address checks are unchanged.
Other outbound requests are stubbed. This test requires real network access
and the remote fixture to remain available; it is not part of regular CI.

## Normal background workers and cleanup

The opt-in hosted scenarios enable the normal monitor, import, scan and cleanup
workers. They wait for persisted job completion without manually invoking
processing cycles, then check the library three times over at least 40 seconds.
The same fixture and physical-file assertions apply, with additional checks for
one committed import history event and the expected cleanup history.

```sh
npm run test:e2e-client-matrix -- --hosted --volume same
npm run test:e2e-client-matrix -- --hosted --volume same --cleanup remove
npm run test:e2e-client-matrix -- --hosted --volume same --cleanup remove_and_delete
npm run test:e2e-client-matrix -- --hosted --volume cross --cleanup remove_and_delete
npm run test:e2e-client-matrix -- --hosted --client qbittorrent --volume cross --cleanup remove_and_delete --seed-limit
npm run test:e2e-client-matrix -- --hosted --client transmission --volume cross --cleanup remove_and_delete --seed-limit
npm run test:e2e-client-matrix -- --hosted --client nzbget --volume same --cleanup remove
npm run test:e2e-client-matrix -- --hosted --client nzbget --volume same --cleanup remove_and_delete
npm run test:e2e-client-matrix -- --hosted --client nzbget --volume same --cleanup remove_and_delete --action move
```

With policy `none`, the completed client record and source must remain.
qBittorrent and Transmission removal cases first observe an actively seeding
torrent for 40 seconds with no cleanup request, then stop the torrent with its
seed limits disabled and require client and operational record retirement with
durable cleanup proof. NZBGet removal cases require the same retirement proof
without a torrent seeding gate. Hardlink/Copy must retain the source even with
`remove_and_delete`; NZBGet Move must retire it and permit destructive cleanup.

Deluge and SABnzbd currently lack positive completed-source release evidence
([#1257](https://github.com/Listenarrs/Listenarr/issues/1257),
[#1295](https://github.com/Listenarrs/Listenarr/issues/1295)). Their removal-policy
cases assert that the worker retains the source and client/operational records
without requesting cleanup. A passing case verifies data safety, not successful
automatic removal. Replace these retention assertions with release-and-removal
tests when the corresponding adapter support is implemented. These scenarios
exercise disposable isolated clients only. With `--seed-limit`, qBittorrent
and Transmission also configure and verify a ratio goal of 2.0 (inherited
global limit for qBittorrent, per-torrent limit for Transmission),
stop the torrent while its real upload ratio is below that goal, and assert
that no cleanup request occurs across a further 40-second observation. The
test then explicitly clears the ratio limit and verifies normal cleanup. It
does not simulate uploaded bytes or claim the goal was reached naturally.
Hosted-worker crash injection and natural seed-goal attainment are not
covered by this mode.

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
