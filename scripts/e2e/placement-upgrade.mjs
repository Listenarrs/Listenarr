// Release validation: a real 1.3.4 application writes the database and audio,
// then the candidate application starts on those same isolated Docker volumes.
// Run after building the candidate production image:
//   node scripts/e2e/placement-upgrade.mjs <candidate-image>
// For local iteration only, LISTENARR_UPGRADE_PUBLISH may point to a freshly
// published Linux API directory to mount over /app in the candidate runtime.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
    availablePort,
    repositoryRoot,
    waitFor,
} from "../lib/listenarr-stack.mjs";

const releasedImage =
    "ghcr.io/listenarrs/listenarr@sha256:99b4ae68cf7478dd364c19c3ae379d115ec3b127dfdae5666b0a480de75d8f34";
const candidateImage = process.argv[2];
if (!candidateImage || process.argv.length !== 3)
    throw new Error(
        "Usage: node scripts/e2e/placement-upgrade.mjs <candidate-image>",
    );
const publish = process.env.LISTENARR_UPGRADE_PUBLISH;
if (publish && !existsSync(join(resolve(publish), "Listenarr.Api.dll")))
    throw new Error(
        "LISTENARR_UPGRADE_PUBLISH must contain the published Linux API.",
    );

const prefix = `listenarr-placement-upgrade-${randomUUID().slice(0, 12)}`;
const old = `${prefix}-released`;
const current = `${prefix}-candidate`;
const config = `${prefix}-config`;
const library = `${prefix}-library`;
const root = "/audiobooks/legacy-library";
const placement = `${root}/Legacy Author/Custom Book Folder`;
const incoming = "/audiobooks/incoming";
const port = await availablePort();
const base = `http://127.0.0.1:${port}/api/v1`;
const docker = (...args) =>
    execFileSync("docker", args, { encoding: "utf8", timeout: 180_000 }).trim();
const containers = [];
const volumes = [];
const checksum = (name, path) =>
    docker("exec", name, "sha256sum", path).split(/\s+/)[0];

// The caller has stopped the container so the copied SQLite state is stable.
// Verify that a mistakenly supplied old image cannot pass as the candidate.
function assertPlacementSchema(name, migrated) {
    const directory = mkdtempSync(join(tmpdir(), "listenarr-upgrade-schema-"));
    try {
        docker("cp", `${name}:/app/config/database/.`, directory);
        const db = new DatabaseSync(join(directory, "listenarr.db"), { readOnly: true });
        try {
            const columns = db.prepare('PRAGMA table_info("MoveJobs")').all().map(row => row.name);
            const migrations = db.prepare('SELECT MigrationId FROM "__EFMigrationsHistory"').all().map(row => row.MigrationId);
            assert.equal(columns.includes("PlacementSourcePath"), migrated);
            assert.equal(columns.includes("PlacementTargetPath"), migrated);
            assert.equal(migrations.includes("20261210142131_AddMovePlacementCoordinates"), migrated);
        } finally {
            db.close();
        }
    } finally {
        rmSync(directory, { recursive: true, force: true });
    }
}

async function start(name, image, candidate = false) {
    docker(
        "run",
        "-d",
        "--name",
        name,
        "--label",
        "listenarr.validation=placement-upgrade",
        "--platform",
        "linux/amd64",
        "-p",
        `127.0.0.1:${port}:4545`,
        "-e",
        "PUID=0",
        "-e",
        "PGID=0",
        "--mount",
        `type=volume,source=${config},target=/app/config`,
        "--mount",
        `type=volume,source=${library},target=/audiobooks`,
        ...(candidate && publish
            ? [
                  "--mount",
                  `type=bind,source=${resolve(publish)},target=/app,readonly`,
              ]
            : []),
        image,
    );
    containers.push(name);
    await waitFor(`${base}/configuration/bootstrap`, name);
}

function apiClient() {
    let headers;
    return async (method, path, data) => {
        if (method !== "GET" && !headers) {
            const response = await fetch(`${base}/antiforgery/token`, {
                signal: AbortSignal.timeout(10_000),
            });
            assert.ok(response.ok, "Could not obtain an antiforgery token");
            const { token } = await response.json();
            headers = {
                "Content-Type": "application/json",
                "X-XSRF-TOKEN": token,
                Cookie: response.headers
                    .getSetCookie()
                    .map((value) => value.split(";", 1)[0])
                    .join("; "),
            };
        }
        const response = await fetch(base + path, {
            method,
            headers,
            ...(data === undefined ? {} : { body: JSON.stringify(data) }),
            signal: AbortSignal.timeout(120_000),
        });
        const raw = await response.text();
        assert.ok(
            response.ok,
            `${method} ${path}: ${response.status} ${raw.slice(0, 2000)}`,
        );
        return JSON.parse(raw);
    };
}

try {
    for (const volume of [config, library]) {
        docker(
            "volume",
            "create",
            "--label",
            "listenarr.validation=placement-upgrade",
            volume,
        );
        volumes.push(volume);
    }
    // The released image predates packaged ffprobe. Provision the candidate's
    // static probe into the old config location so the fixture does not depend
    // on downloading a third-party executable during the test.
    docker(
        "run",
        "--rm",
        "--platform",
        "linux/amd64",
        "--entrypoint",
        "sh",
        "--mount",
        `type=volume,source=${config},target=/legacy-config`,
        candidateImage,
        "-ec",
        'mkdir -p /legacy-config/ffmpeg; probe=/app/ffprobe; if [ ! -f "$probe" ]; then probe=/app/runtimes/linux-x64/native/ffprobe; fi; test -f "$probe"; cp "$probe" /legacy-config/ffmpeg/ffprobe; chmod 755 /legacy-config/ffmpeg/ffprobe; /legacy-config/ffmpeg/ffprobe -version >/dev/null',
    );
    await start(old, releasedImage);
    const api = apiClient();
    docker("exec", old, "mkdir", "-p", root, incoming);
    docker(
        "cp",
        join(repositoryRoot, "tests/Fixtures/Audiobooks/no-tags.m4b"),
        `${old}:${incoming}/source.m4b`,
    );
    const profile = await api("POST", "/qualityprofile", {
        name: "Legacy Profile",
        isDefault: true,
        qualities: [],
    });
    const folder = await api("POST", "/rootfolders", {
        name: "Legacy Root",
        path: root,
        isDefault: true,
        caseSensitivityMode: "Sensitive",
    });
    const settings = await api("GET", "/configuration/settings");
    await api("POST", "/configuration/settings", {
        ...settings,
        outputPath: root,
        folderNamingPattern: "{Author}/{Title}",
        fileNamingPattern: "{Title}",
        enableCoverArtDownload: false,
    });
    const added = await api("POST", "/library/add", {
        metadata: {
            title: "Legacy Book",
            subtitle: "Legacy Subtitle",
            authors: ["Legacy Author"],
        },
        monitored: false,
        autoSearch: false,
        qualityProfileId: profile.id,
        destinationPath: placement,
    });
    const id = added.audiobook.id;
    const imported = await api("POST", "/library/manual-import", {
        path: incoming,
        mode: "interactive",
        action: "copy",
        items: [
            {
                fullPath: `${incoming}/source.m4b`,
                relativePath: "source.m4b",
                matchedAudiobookId: id,
            },
        ],
    });
    assert.equal(imported.results.length, 1);
    assert.ok(imported.results[0].success, JSON.stringify(imported));
    const before = await api("GET", `/library/${id}`);
    assert.equal(before.basePath, placement);
    assert.equal(before.files.length, 1);
    const file = before.files[0].path;
    const hash = checksum(old, file);
    assert.equal(hash, checksum(old, `${incoming}/source.m4b`));
    docker("stop", old);
    assertPlacementSchema(old, false);
    await start(current, candidateImage, true);
    const verify = async () => {
        const read = apiClient();
        const book = await read("GET", `/library/${id}`);
        for (const field of [
            "title",
            "subtitle",
            "basePath",
            "qualityProfileId",
        ])
            assert.equal(book[field], before[field], field);
        assert.deepEqual(book.authors, before.authors);
        assert.deepEqual(
            book.files.map((f) => f.path),
            [file],
        );
        assert.equal(checksum(current, file), hash);
        assert.equal(
            (await read("GET", `/rootfolders/${folder.id}`)).path,
            root,
        );
        const currentSettings = await read("GET", "/configuration/settings");
        assert.equal(currentSettings.folderNamingPattern, "{Author}/{Title}");
        assert.equal(currentSettings.fileNamingPattern, "{Title}");
    };
    await verify();
    console.log(
        "PASS: released 1.3.4 placement, metadata, root, quality profile and audio survive upgrade",
    );
    docker("stop", current);
    assertPlacementSchema(current, true);
    docker("start", current);
    await waitFor(`${base}/configuration/bootstrap`, current);
    await verify();
    assert.doesNotMatch(
        docker("logs", current),
        /\[ERR\]|\[FTL\]/,
        "Candidate logged runtime errors",
    );
    console.log(
        "PASS: repeated startup preserves migrated placement and audio checksum",
    );
} catch (error) {
    for (const name of containers) {
        try {
            console.error(
                `--- ${name} ---\n${docker("logs", "--tail", "100", name)}`,
            );
        } catch {
            /* preserve original failure */
        }
    }
    throw error;
} finally {
    for (const name of containers.reverse()) {
        try {
            docker("rm", "-f", name);
        } catch (error) {
            console.error(error);
            process.exitCode = 1;
        }
    }
    for (const volume of volumes.reverse()) {
        try {
            docker("volume", "rm", volume);
        } catch (error) {
            console.error(error);
            process.exitCode = 1;
        }
    }
}
