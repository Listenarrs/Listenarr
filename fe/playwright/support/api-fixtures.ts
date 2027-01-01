import type {
  GetDownloadsGetDownloadsApiV1DownloadsResponses,
  GetFileSystemCheckVolumeApiV1FilesystemCheckVolumeResponses,
  GetFileSystemValidatePathApiV1FilesystemValidateResponses,
  GetLibraryGetAudiobookApiV1LibraryIdResponses,
  GetLibraryGetAllApiV1LibraryResponses,
  GetSettingsGetApplicationSettingsApiV1ConfigurationSettingsResponses,
  GetStartupConfigurationGetBootstrapConfigApiV1ConfigurationBootstrapResponses,
  GetSystemGetServiceHealthApiV1SystemHealthResponses,
} from './generated-api/index.js'

export type DocumentedResponse<T> = unknown extends T ? never : T
export type BootstrapResponse = DocumentedResponse<
  GetStartupConfigurationGetBootstrapConfigApiV1ConfigurationBootstrapResponses[200]
>
export type DownloadsResponse = DocumentedResponse<
  GetDownloadsGetDownloadsApiV1DownloadsResponses[200]
>
export type FileSystemCheckVolumeResponse = DocumentedResponse<
  GetFileSystemCheckVolumeApiV1FilesystemCheckVolumeResponses[200]
>
export type FileSystemValidateResponse = DocumentedResponse<
  GetFileSystemValidatePathApiV1FilesystemValidateResponses[200]
>
export type AudiobookResponse = DocumentedResponse<
  GetLibraryGetAudiobookApiV1LibraryIdResponses[200]
>
export type SettingsResponse = DocumentedResponse<
  GetSettingsGetApplicationSettingsApiV1ConfigurationSettingsResponses[200]
>
export type SystemHealthResponse = DocumentedResponse<
  GetSystemGetServiceHealthApiV1SystemHealthResponses[200]
>
export type LibraryResponse = DocumentedResponse<GetLibraryGetAllApiV1LibraryResponses[200]>
export type LibraryAudiobook = LibraryResponse[number]
export type DownloadRecord = DownloadsResponse[number]
export type LibraryImportUnmatchedFile = {
  fullPath: string
  sourceFiles: string[]
  relativePath: string
  bookFolder: string
  size: number
  fileCount: number
  durationSeconds?: number | null
  narrator?: string
  narrators?: string[]
  title?: string
  author?: string
  asin?: string
  format: string
}

export type LibraryImportSearchResult = {
  id: string
  asin: string
  title: string
  authors: { name: string }[]
  region: string
  runtime?: number
  narrators?: { name: string }[]
  series?: { name: string; sequence?: number | null }[]
}

export type RepairIdentifier = {
  type: string
  value: string
  region?: string | null
  isPrimary: boolean
  source: string
}

export type RepairSearchResult = {
  asin: string
  title: string
  authors: { name: string }[]
  region: string
  runtime?: number
}

export type RootFolder = {
  id: number
  name: string
  path: string
  isDefault: boolean
  storageState: string
  canChangePath: boolean
  canMutateFilesystem?: boolean
  canScanFilesystem?: boolean
}

export type SystemReadiness = {
  isReady: boolean
  filesystemReady: boolean
  filesystemStatus: string
}

export const settingsFixture = (overrides: Partial<SettingsResponse> = {}) =>
  ({
    folderNamingPattern: '{Author}/{Series}/{Title}',
    fileNamingPattern: '{Author}/{Title}',
    multiFileNamingPattern: '{Title}-{DiskNumber:00}',
    completedFileAction: 'move',
    maxConcurrentDownloads: 2,
    pollingIntervalSeconds: 30,
    ...overrides,
  }) satisfies Partial<SettingsResponse>

export const audiobookFixture = (
  overrides: Partial<AudiobookResponse> & { fileCount?: number } = {},
): AudiobookResponse => ({
  id: 1,
  title: 'Test Book',
  authors: ['Test Author'],
  files: [],
  ...overrides,
})

export const libraryAudiobookFixture = (
  overrides: Partial<LibraryAudiobook> = {},
): LibraryAudiobook => ({
  id: 1,
  title: 'Test Book',
  authors: ['Test Author'],
  ...overrides,
})

export const libraryImportUnmatchedFixture = (
  overrides: Partial<LibraryImportUnmatchedFile> = {},
): LibraryImportUnmatchedFile => ({
  fullPath: '/incoming/Test Author/Test Book/Test Book.m4b',
  sourceFiles: ['/incoming/Test Author/Test Book/Test Book.m4b'],
  relativePath: 'Test Author/Test Book',
  bookFolder: '/incoming/Test Author/Test Book',
  size: 1024,
  fileCount: 1,
  durationSeconds: 36000,
  title: 'Test Book',
  author: 'Test Author',
  format: 'M4B',
  ...overrides,
})

export const libraryImportSearchResultFixture = (
  overrides: Partial<LibraryImportSearchResult> = {},
): LibraryImportSearchResult => ({
  id: 'B000000001',
  asin: 'B000000001',
  title: 'Test Book',
  authors: [{ name: 'Test Author' }],
  region: 'us',
  runtime: 600,
  ...overrides,
})

export const repairSearchResultFixture = (
  overrides: Partial<RepairSearchResult> = {},
): RepairSearchResult => ({
  asin: 'B008DFUGCQ',
  title: 'Dune',
  authors: [{ name: 'Frank Herbert' }],
  region: 'us',
  ...overrides,
})

export const downloadFixture = (overrides: Partial<DownloadRecord> = {}): DownloadRecord => ({
  id: '1',
  title: 'Test Download',
  status: 'Queued',
  ...overrides,
})

export const rootFolderFixture = (overrides: Partial<RootFolder> = {}): RootFolder => ({
  id: 1,
  name: 'Audiobooks',
  path: '/audiobooks',
  isDefault: true,
  storageState: 'Healthy',
  canChangePath: true,
  ...overrides,
})

export const fileSystemCheckVolumeFixture = (
  overrides: Partial<FileSystemCheckVolumeResponse> = {},
) =>
  ({
    sameVolume: true,
    willBreakHardlinks: false,
    sourceVolume: '/mnt',
    destVolume: '/mnt',
    message: 'Same volume',
    ...overrides,
  }) satisfies FileSystemCheckVolumeResponse

export const fileSystemValidateFixture = (overrides: Partial<FileSystemValidateResponse> = {}) =>
  ({
    isValid: true,
    exists: true,
    isWritable: true,
    message: 'Valid',
    ...overrides,
  }) satisfies FileSystemValidateResponse

export const systemReadinessFixture = (
  overrides: Partial<SystemReadiness> = {},
): SystemReadiness => ({
  isReady: true,
  filesystemReady: true,
  filesystemStatus: 'Ready',
  ...overrides,
})
