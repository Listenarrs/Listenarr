import { anyApiRoute, type ApiReply, type ReplySource } from './api-stub-core.js'
import { JobEventStubs } from './api-stub-job-events.js'
import {
  fileSystemCheckVolumeFixture,
  fileSystemValidateFixture,
  libraryAudiobookFixture,
  settingsFixture,
  systemReadinessFixture,
  type AudiobookResponse,
  type BootstrapResponse,
  type DownloadsResponse,
  type FileSystemCheckVolumeResponse,
  type LibraryResponse,
  type RepairIdentifier,
  type RootFolder,
  type SettingsResponse,
  type SystemHealthResponse,
} from './api-fixtures.js'

export type { ApiReply, OwnReplySource, RecordedRequest } from './api-stub-core.js'
export * from './api-fixtures.js'
export type {
  LibraryImportScanJob,
  LibraryImportScanJobOptions,
  ScanBlocker,
} from './job-event-server.js'

type RepairWriteReplies = {
  identifiers?: ApiReply[]
  metadata?: ApiReply[]
  rescan?: ApiReply[]
}

export class ApiStubs extends JobEventStubs {
  /** No user by default, as with authentication disabled; a signed-in user runs the app's authenticated start. */
  stubAccount(user: { authenticated: boolean; name?: string } = { authenticated: false }) {
    return this.stubJson('GET', '**/api/v1/account/me', user, 'getCurrentUser')
  }

  stubBootstrap() {
    return this.stubJson(
      'GET',
      '**/api/v1/configuration/bootstrap',
      { authenticationRequired: false, apiVersion: '1' } satisfies BootstrapResponse,
      'getStartupConfig',
    )
  }

  stubSettings(overrides: Partial<SettingsResponse>) {
    // The API returns the whole settings object; a partial override must not become the whole response.
    return this.stubJson(
      'GET',
      '**/api/v1/configuration/settings',
      settingsFixture(overrides),
      'getSettings',
    )
  }

  stubLibrary(audiobooks: LibraryResponse) {
    return this.stubJson('GET', '**/api/v1/library', audiobooks, 'getLibrary')
  }

  stubAudiobook(id: number, audiobook: AudiobookResponse) {
    return this.stubJson('GET', `**/api/v1/library/${id}`, audiobook, 'getAudiobook')
  }

  stubAudiobookReplies(id: number, replies: ApiReply[]) {
    let replyIndex = 0
    return this.register('GET', `**/api/v1/library/${id}`, 'getAudiobook', () => {
      const reply = replies[Math.min(replyIndex, replies.length - 1)]!
      replyIndex += 1
      return reply
    })
  }

  stubAudiobookIdentifiers(id: number, identifiers: RepairIdentifier[], alias = 'identifiers') {
    return this.stubJson(
      'GET',
      `**/api/v1/library/${id}/identifiers`,
      { audiobookId: id, identifiers },
      alias,
    )
  }

  stubWeakStorageMissingFiles(id: number, alias = 'weakStorage') {
    return this.stubJson(
      'GET',
      `**/api/v1/library/${id}/weak-storage-missing-files`,
      { items: [] },
      alias,
    )
  }

  async stubRepairPage(id: number, audiobook: AudiobookResponse, identifiers: RepairIdentifier[]) {
    await this.stubLibrary([
      libraryAudiobookFixture({
        id,
        title: audiobook.title,
        authors: audiobook.authors,
        asin: audiobook.asin,
      }),
    ])
    await this.stubAudiobook(id, audiobook)
    await this.stubAudiobookIdentifiers(id, identifiers)
    await this.stubWeakStorageMissingFiles(id)
  }

  async stubRepairPageWithResults(
    id: number,
    audiobook: AudiobookResponse,
    identifiers: RepairIdentifier[],
    rescanAudiobooks: AudiobookResponse[],
  ) {
    let currentAudiobook = audiobook
    let currentIdentifiers = identifiers
    let rescanIndex = 0
    await this.stubLibrary([
      libraryAudiobookFixture({
        id,
        title: audiobook.title,
        authors: audiobook.authors,
        asin: audiobook.asin,
      }),
    ])
    await this.register('GET', `**/api/v1/library/${id}`, 'getAudiobook', () => ({
      body: currentAudiobook,
    }))
    await this.register('GET', `**/api/v1/library/${id}/identifiers`, 'identifiers', () => ({
      body: { audiobookId: id, identifiers: currentIdentifiers },
    }))
    await this.stubWeakStorageMissingFiles(id)
    await this.register(
      'PUT',
      `**/api/v1/library/${id}/identifiers`,
      'saveAudiobookIdentifiers',
      (request) => {
        currentIdentifiers = request.body.identifiers
        return {
          body: {
            message: 'Identifiers updated',
            audiobook: { id },
            identifiers: currentIdentifiers,
          },
        }
      },
    )
    await this.register('PUT', `**/api/v1/library/${id}`, 'clearAudiobookMetadata', (request) => {
      currentAudiobook = { ...currentAudiobook, ...request.body }
      return { body: { message: 'Audiobook updated', audiobook: currentAudiobook } }
    })
    await this.register(
      'POST',
      `**/api/v1/library/${id}/rescan-metadata`,
      'rescanAudiobookMetadata',
      () => {
        currentAudiobook = rescanAudiobooks[Math.min(rescanIndex, rescanAudiobooks.length - 1)]!
        rescanIndex += 1
        const primaryAsin = currentIdentifiers.find(
          (identifier) => identifier.type === 'Asin' && identifier.isPrimary,
        )
        return {
          body: {
            message: 'Metadata refreshed',
            audiobookId: id,
            asin: primaryAsin?.value,
            region: primaryAsin?.region,
            audiobook: currentAudiobook,
          },
        }
      },
    )
  }

  async stubRepairWrites(id: number, replies: ApiReply[] | RepairWriteReplies = []) {
    const stages: RepairWriteReplies = Array.isArray(replies) ? { rescan: replies } : replies
    const replyIndexes = new Map<ApiReply[], number>()
    const replyInSequence = (
      stageReplies: ApiReply[] | undefined,
      fallbackBody: () => unknown,
    ): ApiReply => {
      const sequence = stageReplies?.length ? stageReplies : [{}]
      const index = replyIndexes.get(stageReplies ?? sequence) ?? 0
      replyIndexes.set(stageReplies ?? sequence, index + 1)
      const reply = sequence[Math.min(index, sequence.length - 1)]!
      return {
        statusCode: reply.statusCode ?? 200,
        body: reply.body ?? fallbackBody(),
        ...(reply.delay === undefined ? {} : { delay: reply.delay }),
      }
    }

    await this.register(
      'PUT',
      `**/api/v1/library/${id}/identifiers`,
      'saveAudiobookIdentifiers',
      (request) =>
        replyInSequence(stages.identifiers, () => ({
          message: 'Identifiers updated',
          audiobook: { id },
          identifiers: request.body.identifiers,
        })),
    )
    await this.register('PUT', `**/api/v1/library/${id}`, 'clearAudiobookMetadata', (request) =>
      replyInSequence(stages.metadata, () => ({
        message: 'Audiobook updated',
        audiobook: { id, ...request.body },
      })),
    )
    await this.register(
      'POST',
      `**/api/v1/library/${id}/rescan-metadata`,
      'rescanAudiobookMetadata',
      () =>
        replyInSequence(stages.rescan, () => ({ message: 'Metadata refreshed', audiobookId: id })),
    )
  }

  /** `reply` is a fixed reply, or a function called for each request. */
  stubSearch(reply: ReplySource = { statusCode: 200, body: { results: [] } }, alias = 'search') {
    return this.register('POST', '**/api/v1/search', alias, reply)
  }

  stubMetadata(
    reply: ReplySource = {
      statusCode: 200,
      body: { metadata: { asin: 'B008DFUGCQ', title: 'Dune' } },
    },
    alias = 'metadata',
  ) {
    return this.register(undefined, '**/api/v1/metadata/**', alias, reply)
  }

  stubSettingsUpdate(alias = 'saveSettings') {
    return this.register('POST', '**/api/v1/configuration/settings', alias, (request) => ({
      body: request.body,
    }))
  }

  stubRootFolderPathChange(id: number, alias = 'putRoot') {
    return this.stubJson(
      'POST',
      `**/api/v1/rootfolders/${id}/path-changes`,
      { status: 'Completed' },
      alias,
    )
  }

  stubAudiobookMove(id: number, alias = 'moveAudiobook') {
    return this.register('POST', `**/api/v1/library/${id}/move`, alias, (request) => ({
      body: request.body.moveFiles
        ? { message: 'queued', jobId: 'job-test-1', target: request.body.destinationPath }
        : { message: 'Destination updated' },
    }))
  }

  stubFileSystemCheckVolume(
    overrides: Partial<FileSystemCheckVolumeResponse> = {},
    alias = 'checkVolume',
  ) {
    return this.stubJson(
      'GET',
      '**/api/v1/filesystem/check-volume*',
      fileSystemCheckVolumeFixture(overrides),
      alias,
    )
  }

  stubFileSystemValidate(alias = 'validateManualImportFolder') {
    return this.stubJson(
      'GET',
      '**/api/v1/filesystem/validate?path=*',
      fileSystemValidateFixture(),
      alias,
    )
  }

  stubManualImportPreview(
    items: unknown[],
    alias = 'previewManualImport',
    route = '**/api/v1/library/manual-import/preview?path=*',
  ) {
    return this.stubJson('GET', route, { items }, alias)
  }

  stubManualImport(
    response: { importedCount: number; totalCount: number; results: unknown[] },
    alias = 'importManualFiles',
  ) {
    return this.stubJson('POST', '**/api/v1/library/manual-import', response, alias)
  }

  stubAddLibrary(audiobook: AudiobookResponse, alias = 'addAudiobookToLibrary') {
    return this.stubJson(
      'POST',
      '**/api/v1/library/add',
      { message: 'Audiobook added', audiobook },
      alias,
    )
  }

  stubQualityProfiles(profiles: { id: number; name: string; isDefault: boolean }[]) {
    return this.stubJson('GET', '**/api/v1/qualityprofile', profiles, 'getQualityProfiles')
  }

  stubLibraryPathPreview(
    fullPath: string,
    relativePath: string,
    root: string,
    alias = 'previewLibraryPath',
  ) {
    return this.stubJson(
      'POST',
      '**/api/v1/library/preview-path',
      { fullPath, relativePath, root },
      alias,
    )
  }

  /** What every integration test starts from; the `api` fixture registers it before the test body runs. */
  async stubIntegrationDefaults() {
    await this.register('GET', anyApiRoute, undefined, { body: [] })
    await this.stubBootstrap()
    await this.stubSettings(
      settingsFixture({
        outputPath: '/audiobooks',
        fileNamingPattern: '{Author}/{Title}',
        multiFileNamingPattern: '{Title}-{DiskNumber:00}',
        completedFileAction: 'move',
        defaultSearchRegion: 'us',
        defaultSearchLanguage: 'english',
      }),
    )
    await this.stubAccount()
    await this.stubSystemHealth()
    await this.stubSystemReadiness()
    await this.stubJson('GET', '**/api/v1/download/queue', [], 'getDownloadQueue')
    await this.stubJson(
      'GET',
      '**/api/v1/configuration/apikey',
      { apiKey: 'integration-test-key' },
      'getApiKey',
    )
    await this.stubJson(
      'GET',
      '**/api/v1/antiforgery/token',
      { token: 'integration-test-token' },
      'getAntiforgeryToken',
    )
    await this.register(/POST|PUT|PATCH|DELETE/, anyApiRoute, undefined, {
      statusCode: 501,
      body: { message: 'No mutation stub was configured.' },
    })
  }

  stubDownloads(downloads: DownloadsResponse = [], alias = 'getDownloads') {
    return this.stubJson('GET', '**/api/v1/downloads', downloads, alias)
  }

  stubSystemHealth(health: SystemHealthResponse = { status: 'healthy', version: 'test' }) {
    return this.stubJson('GET', '**/api/v1/system/health', health, 'getSystemHealth')
  }

  /** `heldUntil` holds the answer back, for what the page shows while its folder list loads. */
  stubRootFolders(folders: RootFolder[] = [], heldUntil?: Promise<unknown>) {
    for (const folder of folders) this.jobEvents.paths.set(folder.id, folder.path)
    return this.register('GET', '**/api/v1/rootfolders', 'getRootFolders', {
      body: folders,
      heldUntil,
    })
  }

  stubSystemReadiness(readiness = systemReadinessFixture()) {
    return this.stubJson('GET', '**/api/v1/system/ready', readiness, 'getSystemReadiness')
  }

  /** The settings page's own data: the defaults already answer bootstrap, account, and every list with []. */
  stubSettingsPage(settings = settingsFixture()) {
    return this.stubSettings(settings)
  }
}
