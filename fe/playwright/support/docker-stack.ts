import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { access, cp, readdir, rm, writeFile } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { APIRequestContext } from '@playwright/test'

// The Listenarr container the E2E suite talks to, started by
// scripts/lib/listenarr-stack.mjs (through scripts/e2e/run.mjs).
const container = process.env.LISTENARR_E2E_CONTAINER
const configDirectory = process.env.LISTENARR_E2E_CONFIG_DIR
const seedConfigDirectory = process.env.LISTENARR_E2E_SEED_CONFIG_DIR
const filesystemDirectory = process.env.LISTENARR_E2E_FILESYSTEM_DIR
const seedFilesystemDirectory = process.env.LISTENARR_E2E_SEED_FILESYSTEM_DIR
const baseUrl = process.env.LISTENARR_E2E_BASE_URL ?? 'http://localhost:4545'

/** Where the container sees the E2E filesystem (`LISTENARR_E2E_FILESYSTEM_DIR` on the host). */
const containerFilesystemRoot = '/e2e/'

async function waitForApi(requireFilesystemReady = false) {
  const readyUrl = new URL('/api/v1/system/ready', baseUrl)
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    try {
      const response = await fetch(readyUrl, { signal: AbortSignal.timeout(2_000) })
      if (response.ok) {
        if (!requireFilesystemReady) return
        const readiness = (await response.json()) as { filesystemReady?: boolean }
        if (readiness.filesystemReady === true) return
      }
    } catch {
      // The container is still starting.
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 500))
  }

  throw new Error(
    `Listenarr did not become ${requireFilesystemReady ? 'filesystem ' : ''}ready at ${readyUrl}.`,
  )
}

/**
 * Makes a directory hold exactly what another holds. The directory itself stays: it is mounted into the
 * running container, which would keep seeing a removed one.
 */
async function replaceContents(directory: string, source: string) {
  for (const entry of await readdir(directory)) {
    await rm(join(directory, entry), { recursive: true, force: true })
  }
  await cp(source, directory, { recursive: true })
}

/** Stops the app inside its container and waits until it exited (scripts/e2e/e2e-host-entrypoint.sh). */
async function stopApp(name: string) {
  execFileSync('docker', ['kill', '--signal', 'USR1', name], { stdio: 'ignore' })
  const deadline = Date.now() + 120_000
  while (Date.now() < deadline) {
    try {
      execFileSync('docker', ['exec', name, 'test', '-f', '/run/listenarr-host.stopped'], {
        stdio: 'ignore',
      })
      return
    } catch {
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
    }
  }
  throw new Error('The Listenarr test host did not stop.')
}

/**
 * Puts the database and the files back as they were seeded, with the app stopped meanwhile. The app
 * restarts inside its running container: restarting the container would change the host's network,
 * and Chromium would abort the page loads in flight.
 */
export async function restoreSeed({ placementWorkers = false } = {}) {
  if (
    !container ||
    !configDirectory ||
    !seedConfigDirectory ||
    !filesystemDirectory ||
    !seedFilesystemDirectory
  ) {
    throw new Error('This suite needs the container started by scripts/e2e/run.mjs.')
  }

  await stopApp(container)
  await replaceContents(configDirectory, seedConfigDirectory)
  await replaceContents(filesystemDirectory, seedFilesystemDirectory)
  if (placementWorkers) {
    await writeFile(join(configDirectory, 'e2e-placement-workers'), '')
  }
  execFileSync('docker', ['kill', '--signal', 'USR2', container], { stdio: 'ignore' })
  await waitForApi(placementWorkers)
}

/** Restart the isolated app without restoring its seed or changing its persisted state. */
export async function restartAppOnSameRoot() {
  if (!container) throw new Error('This suite needs the isolated E2E container.')
  await stopApp(container)
  execFileSync('docker', ['kill', '--signal', 'USR2', container], { stdio: 'ignore' })
  await waitForApi(true)
}

/** Hold a real queued move before worker claim, using only the disposable test database. */
export async function holdQueuedPlacementMove(id: number, hold: boolean) {
  if (
    !container ||
    !configDirectory ||
    !seedConfigDirectory ||
    !container.startsWith('listenarr-') ||
    resolve(configDirectory) === resolve(seedConfigDirectory) ||
    !Number.isSafeInteger(id) ||
    id <= 0
  ) {
    throw new Error('Move hold requires the isolated placement fixture.')
  }
  await access(join(configDirectory, 'e2e-placement-workers'))
  await stopApp(container)
  try {
    const db = new DatabaseSync(join(configDirectory, 'database', 'listenarr.db'))
    try {
      if (hold) {
        db.exec(`CREATE TRIGGER e2e_hold_placement_move AFTER INSERT ON MoveJobs
          WHEN NEW.AudiobookId = ${id} AND NEW.Status = 'Queued'
          BEGIN UPDATE MoveJobs SET NextAttemptAt = '2099-01-01 00:00:00' WHERE Id = NEW.Id; END;`)
      } else {
        db.exec('BEGIN; DROP TRIGGER IF EXISTS e2e_hold_placement_move;')
        db.prepare(
          "UPDATE MoveJobs SET NextAttemptAt = NULL WHERE AudiobookId = ? AND Status = 'Queued' AND NextAttemptAt = '2099-01-01 00:00:00'",
        ).run(id)
        db.exec('COMMIT;')
      }
    } finally {
      db.close()
    }
  } finally {
    execFileSync('docker', ['kill', '--signal', 'USR2', container], { stdio: 'ignore' })
    await waitForApi(true)
  }
}

/** Kill the actual worker after verified publication, then hold its durable recovery until inspected. */
export async function crashPublishedPlacementMove(id: number, trigger: () => Promise<unknown>) {
  if (
    !container ||
    !configDirectory ||
    !seedConfigDirectory ||
    !container.startsWith('listenarr-') ||
    resolve(configDirectory) === resolve(seedConfigDirectory)
  ) {
    throw new Error('Move crash requires the isolated placement fixture.')
  }
  await access(join(configDirectory, 'e2e-placement-workers'))
  const marker = join(configDirectory, 'e2e-move-crash')
  const observed = join(configDirectory, 'e2e-move-crash-observed')
  const { readFile } = await import('node:fs/promises')
  await rm(observed, { force: true })
  await writeFile(marker, '', { flag: 'wx' })
  let triggerError: unknown
  try {
    // A sufficiently fast worker can terminate before the enqueue response arrives.
    await trigger().catch((error) => {
      triggerError = error
    })
    const deadline = Date.now() + 60_000
    while (true) {
      try {
        execFileSync('docker', ['exec', container, 'test', '-f', '/run/listenarr-host.stopped'], {
          stdio: 'ignore',
        })
        break
      } catch {
        if (Date.now() >= deadline)
          throw new Error('Move publication crash was not observed.', { cause: triggerError })
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
      }
    }
    const jobId = (await readFile(observed, 'utf8')).trim()
    const db = new DatabaseSync(join(configDirectory, 'database', 'listenarr.db'))
    try {
      const job = db
        .prepare(
          'SELECT Id, Phase, Status FROM MoveJobs WHERE lower(Id) = lower(?) AND AudiobookId = ?',
        )
        .get(jobId, id)
      if (!job || job.Phase !== 'Published' || job.Status !== 'Running') {
        throw new Error(`Unexpected durable crash state: ${JSON.stringify(job)}`)
      }
      // Change only scheduling, not the real publication journal or recovery phase.
      db.prepare("UPDATE MoveJobs SET NextAttemptAt = '2099-01-01 00:00:00' WHERE Id = ?").run(
        job.Id,
      )
      return jobId
    } finally {
      db.close()
    }
  } finally {
    await rm(marker, { force: true })
    await rm(observed, { force: true })
    await stopApp(container)
    execFileSync('docker', ['kill', '--signal', 'USR2', container], { stdio: 'ignore' })
    await waitForApi(true)
  }
}

/** Advance the isolated scheduler past the abandoned lease without changing journal evidence. */
export async function releasePublishedPlacementMove(jobId: string) {
  if (
    !container ||
    !configDirectory ||
    !seedConfigDirectory ||
    !container.startsWith('listenarr-') ||
    resolve(configDirectory) === resolve(seedConfigDirectory)
  ) {
    throw new Error('Move recovery requires the isolated placement fixture.')
  }
  await access(join(configDirectory, 'e2e-placement-workers'))
  await stopApp(container)
  try {
    const db = new DatabaseSync(join(configDirectory, 'database', 'listenarr.db'))
    try {
      const result = db
        .prepare(
          "UPDATE MoveJobs SET NextAttemptAt = NULL, LeaseExpiresAt = NULL WHERE lower(Id) = lower(?) AND Status = 'Running' AND Phase = 'Published' AND NextAttemptAt = '2099-01-01 00:00:00'",
        )
        .run(jobId)
      if (result.changes !== 1) throw new Error('Published recovery fixture was not found.')
    } finally {
      db.close()
    }
  } finally {
    execFileSync('docker', ['kill', '--signal', 'USR2', container], { stdio: 'ignore' })
    await waitForApi(true)
  }
}

/** Construct legacy-only placement states that the current add API refuses.
 * Only the isolated E2E database is edited, with the application stopped.
 */
export async function seedLegacyBasePath(id: number, basePath: string | null) {
  if (
    !container ||
    !configDirectory ||
    !seedConfigDirectory ||
    !filesystemDirectory ||
    !container.startsWith('listenarr-') ||
    resolve(configDirectory) === resolve(seedConfigDirectory)
  ) {
    throw new Error('Legacy fixtures require the isolated E2E stack.')
  }
  // Only the opted-in placement suite can construct these legacy states.
  await access(join(configDirectory, 'e2e-placement-workers'))
  await stopApp(container)
  try {
    const db = new DatabaseSync(join(configDirectory, 'database', 'listenarr.db'))
    try {
      const result = db.prepare('UPDATE Audiobooks SET BasePath = ? WHERE Id = ?').run(basePath, id)
      if (result.changes !== 1) throw new Error('Legacy fixture audiobook was not found.')
    } finally {
      db.close()
    }
  } finally {
    execFileSync('docker', ['kill', '--signal', 'USR2', container], { stdio: 'ignore' })
    await waitForApi(true)
  }
}

/** Crash only the opted-in test host at an initial claim's actual SQLite commit boundary. */
export async function crashDuringInitialClaim(
  id: number,
  phase: 'before' | 'after',
  trigger: () => Promise<unknown>,
) {
  if (
    !container ||
    !configDirectory ||
    !seedConfigDirectory ||
    !container.startsWith('listenarr-') ||
    resolve(configDirectory) === resolve(seedConfigDirectory)
  ) {
    throw new Error('Crash fixtures require the isolated E2E stack.')
  }
  await access(join(configDirectory, 'e2e-placement-workers'))
  const marker = join(configDirectory, 'e2e-placement-crash')
  const observed = join(configDirectory, 'e2e-placement-crash-observed')
  const value = `${id}:${phase}`
  await rm(observed, { force: true })
  await writeFile(marker, value, { flag: 'wx' })
  try {
    await trigger()
    const deadline = Date.now() + 45_000
    let stopped = false
    while (Date.now() < deadline) {
      try {
        execFileSync('docker', ['exec', container, 'test', '-f', '/run/listenarr-host.stopped'], {
          stdio: 'ignore',
        })
        stopped = true
        break
      } catch {
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 250))
      }
    }
    if (!stopped) throw new Error('The armed claim did not terminate the test host.')
    const { readFile } = await import('node:fs/promises')
    if ((await readFile(observed, 'utf8')) !== value) throw new Error('Unexpected crash boundary.')
    const db = new DatabaseSync(join(configDirectory, 'database', 'listenarr.db'), {
      readOnly: true,
    })
    try {
      const book = db.prepare('SELECT BasePath AS basePath FROM Audiobooks WHERE Id = ?').get(id)
      if (!book) throw new Error('Missing crash fixture audiobook.')
      const files = db
        .prepare('SELECT Path AS path FROM AudiobookFiles WHERE AudiobookId = ?')
        .all(id)
      return { basePath: book.basePath, paths: files.map((file) => file.path) }
    } finally {
      db.close()
    }
  } finally {
    await rm(marker, { force: true })
    await rm(observed, { force: true })
    await stopApp(container)
    execFileSync('docker', ['kill', '--signal', 'USR2', container], { stdio: 'ignore' })
    await waitForApi(true)
  }
}

/** The host path of a file the container sees under /e2e/. */
export function hostPath(containerPath: string) {
  if (!filesystemDirectory || !containerPath.startsWith(containerFilesystemRoot)) {
    throw new Error(`'${containerPath}' is not inside the E2E filesystem mount.`)
  }

  const root = resolve(filesystemDirectory)
  const path = resolve(root, containerPath.slice(containerFilesystemRoot.length))
  if (!path.startsWith(`${root}${sep}`))
    throw new Error(`'${containerPath}' escapes the E2E filesystem mount.`)
  return path
}

/** The scale test needs native storage for strong companion-file identities. */
export async function createNativeLibraryFixture() {
  if (
    !container ||
    !configDirectory ||
    !seedConfigDirectory ||
    !container.startsWith('listenarr-') ||
    resolve(configDirectory) === resolve(seedConfigDirectory) ||
    process.env.LISTENARR_E2E_LARGE_LIBRARY !== '1'
  ) {
    throw new Error('Native library fixtures require the opt-in isolated E2E stack.')
  }
  await access(join(configDirectory, 'e2e-placement-workers'))
  const name = container
  const mount = execFileSync('docker', ['inspect', name, '--format', '{{json .Mounts}}'], {
    encoding: 'utf8',
  })
  if (
    !JSON.parse(mount).some(
      (item: { Type: string; Destination: string }) =>
        item.Type === 'volume' && item.Destination === '/e2e-native',
    )
  )
    throw new Error('The isolated stack has no native test volume.')
  const root = `/e2e-native/${randomUUID()}`
  const run = (
    args: string[],
    input?: string,
    user = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
  ) =>
    execFileSync('docker', ['exec', '-i', '-u', user, name, ...args], {
      encoding: 'utf8',
      input,
      timeout: 15_000,
    })
  run(['mkdir', '-p', root], undefined, '0')
  run(['chown', `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`, root], undefined, '0')
  const path = (relative: string) => {
    if (relative.startsWith('/') || relative.split('/').some((part) => part === '..'))
      throw new Error('Native fixture path escapes its disposable directory.')
    return `${root}/${relative}`
  }
  return {
    path,
    mkdir: (relative: string) => run(['mkdir', '-p', path(relative)]),
    copyAudio: (source: string, relative: string) => {
      hostPath(source) // require a source inside the normal fixture mount
      run(['cp', source, path(relative)])
    },
    write: (relative: string, content: string) => run(['tee', path(relative)], content),
    read: (relative: string) => run(['cat', path(relative)]),
    sha: (relative: string) => run(['sha256sum', path(relative)]).split(/\s+/)[0],
    exists: (relative: string) => {
      try {
        run(['test', '-f', path(relative)])
        return true
      } catch (error) {
        if ((error as { status?: number }).status === 1) return false
        throw error
      }
    },
  }
}

/** Use native storage and prove denial as the actual test-host identity. */
export function createUnreadableImportFixture(relativeBookFolder: string) {
  if (
    !container ||
    !configDirectory ||
    !seedConfigDirectory ||
    !container.startsWith('listenarr-') ||
    resolve(configDirectory) === resolve(seedConfigDirectory) ||
    relativeBookFolder.startsWith('/') ||
    relativeBookFolder.split('/').includes('..')
  ) {
    throw new Error('Unreadable import fixtures require the isolated E2E stack.')
  }
  const name = container
  const root = `/e2e-native/permission-${randomUUID()}`
  const unreadable = `${root}/${relativeBookFolder}`
  const user = `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`
  const run = (args: string[], asUser = '0') =>
    execFileSync('docker', ['exec', '-u', asUser, name, ...args], {
      encoding: 'utf8',
      timeout: 15_000,
    })
  const cleanup = () => {
    run(['chmod', '755', unreadable])
    run(['rm', '-rf', root])
  }
  run(['mkdir', '-p', root])
  try {
    run(['cp', '-r', '/e2e/import/.', root])
    run(['chmod', '-R', 'a+rX', root])
    run(['ls', root], user)
    run(['chmod', '000', unreadable])
    try {
      run(['ls', unreadable], user)
    } catch (error) {
      const failure = error as { status?: number; stderr?: string }
      if (failure.status !== 0 && String(failure.stderr).includes('Permission denied')) {
        return { root, cleanup }
      }
      throw error
    }
    throw new Error('Permission fixture is readable by the test-host identity.')
  } catch (error) {
    try {
      cleanup()
    } catch {
      /* preserve the original fixture failure */
    }
    throw error
  }
}

/** Whether a file the container sees under /e2e/ exists. */
export async function fileExists(containerPath: string) {
  try {
    await access(hostPath(containerPath))
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/** The header a mutating request needs; the matching cookie stays in the request context. */
export async function antiforgeryHeaders(request: APIRequestContext) {
  const response = await request.get('/api/v1/antiforgery/token')
  if (!response.ok())
    throw new Error(`The API did not issue an antiforgery token (${response.status()}).`)
  const { token } = (await response.json()) as { token: string }
  return { 'X-XSRF-TOKEN': token }
}
