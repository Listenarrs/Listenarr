// Only code-owned identifiers are emitted; unknown identifiers use a fixed fallback.
const components = new Set([
  'ActivityView',
  'ApiService',
  'AssignQualityProfileModal',
  'AudiobookDetailView',
  'AudiobooksView',
  'AudnexusService',
  'AuthStore',
  'CollectionView',
  'ConfigurationStore',
  'DiscordBotTab',
  'DownloadClientsTab',
  'DownloadsStore',
  'DownloadsView',
  'Global',
  'ISBNService',
  'IndexersTab',
  'LibraryStore',
  'LogsView',
  'NotificationsTab',
  'OpenLibraryService',
  'QualityProfilesTab',
  'RootFoldersSettings',
  'SettingsView',
  'Vue',
  'WantedView',
  'WebVitals',
])
const operations = new Set([
  'afterAssign',
  'assign',
  'bulkRemoveFromLibrary',
  'cancelDownload',
  'checkBotStatus',
  'checkDiscordBotRunning',
  'checkDiscordStatus',
  'confirmBulkDelete',
  'confirmRootFolder',
  'copyInviteLink',
  'deleteApiConfig',
  'deleteApiConfiguration',
  'deleteDownloadClient',
  'deleteDownloadClientConfiguration',
  'deleteIndexer',
  'deleteMapping',
  'deleteQualityProfile',
  'deleteRootFolder',
  'ensureAuthorCover',
  'executeDelete',
  'executeDeleteWebhook',
  'fetchLibrary',
  'handleImageError',
  'handleImageError.clearHandler',
  'handleImageError.flagCheck',
  'handleImageErrorCleanup',
  'importProwlarrIndexers',
  'loadAdminUsers',
  'loadApiConfigurations',
  'loadApplicationSettings',
  'loadAudiobook',
  'loadAuthorCatalog',
  'loadAuthorLookup',
  'loadAuthorMonitoringStatus',
  'loadDownloadClientConfigurations',
  'loadDownloads',
  'loadIndexers',
  'loadLogs',
  'loadModule',
  'loadProwlarrImportSettings',
  'loadQualityProfiles',
  'loadRemotePathMappings',
  'loadSeriesCatalog',
  'loadSeriesLookup',
  'loadSeriesMonitoringStatus',
  'loadTabContents',
  'logout',
  'openStatusDetails',
  'persistWebhooks',
  'queueRefreshInterval',
  'refreshAuthorMetadata',
  'refreshQueue',
  'refreshSeriesMetadata',
  'registerCommands',
  'removeFromLibrary',
  'removeFromQueue',
  'request',
  'rescanMetadata',
  'saveApiConfiguration',
  'saveApplicationSettings',
  'saveClientConfig',
  'saveDownloadClientConfiguration',
  'saveMapping',
  'saveMetadataSource',
  'saveQualityProfile',
  'saveSettings',
  'saveWebhook',
  'scanFiles',
  'search',
  'searchBooks',
  'searchWanted',
  'setDefaultFolder',
  'setDefaultProfile',
  'setGroupBy.clearSelection',
  'setGroupBy.scheduleObservation',
  'setGroupBy.updateVisibleRange',
  'signalr.onAudiobookUpdate',
  'signalr.onFilesRemoved',
  'startBot',
  'startDownload',
  'stopBot',
  'testDiscordIntegration',
  'testDownloadClient',
  'testIndexer',
  'testWebhook',
  'testWebhookConfig',
  'toastServiceFallback',
  'toggleAuthorMonitoring',
  'toggleDownloadClient',
  'toggleIndexer',
  'toggleSeriesMonitoring',
  'unhandledError',
  'unhandledRejection',
  'vueErrorHandler',
])
const routes = [
  '/configuration/prowlarr-import',
  '/diagnostics/test-notification',
  '/configuration/settings',
  '/search/audible/series',
  '/system/logs/download',
  '/configuration/apis',
  '/notifications/test',
  '/remotepathmappings',
  '/antiforgery/token',
  '/download-clients',
  '/search/indexers',
  '/qualityprofiles',
  '/system/discord',
  '/search/audible',
  '/download/queue',
  '/qualityprofile',
  '/notifications',
  '/startupconfig',
  '/system/logs',
  '/search/test',
  '/rootfolders',
  '/filesystem',
  '/downloads',
  '/indexers',
  '/prowlarr',
  '/metadata',
  '/discord',
  '/account',
  '/library',
  '/history',
  '/authors',
  '/system',
  '/search',
  '/images',
  '/series',
  '/wanted',
]

export function diagnosticContext(component?: string, operation?: string) {
  return {
    component: component && components.has(component) ? component : 'Unknown',
    operation: operation && operations.has(operation) ? operation : 'unknown',
  }
}

export function diagnosticRoute(endpoint: string): string {
  if (!endpoint.startsWith('/') || endpoint.startsWith('//') || endpoint.includes('\\'))
    return '[omitted]'
  const pathname = endpoint.split(/[?#]/, 1)[0] ?? ''
  const route = routes.find(
    (candidate) => pathname === candidate || pathname.startsWith(candidate + '/'),
  )
  return route ? route + (pathname === route ? '' : '/<redacted>') : '[omitted]'
}

export function diagnosticMethod(method: string): string {
  return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(method)
    ? method
    : 'OTHER'
}

export function diagnosticFailure(error: unknown): { category: string; statusCode?: number } {
  let category = 'UnknownError'
  // Thrown values can be revoked proxies or contain hostile getters. Diagnostic
  // projection must never replace the original failure with a second exception.
  try {
    if (error instanceof TypeError) category = 'TypeError'
    else if (error instanceof SyntaxError) category = 'SyntaxError'
    else if (error instanceof RangeError) category = 'RangeError'
    else if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
      // Invoke the native getter rather than a caller-defined name accessor.
      const name = Object.getOwnPropertyDescriptor(DOMException.prototype, 'name')?.get
      if (name?.call(error) === 'AbortError') category = 'AbortError'
    } else if (error instanceof Error) category = 'Error'
  } catch {
    // Prototype inspection can itself throw.
  }
  try {
    const status =
      error && typeof error === 'object'
        ? Object.getOwnPropertyDescriptor(error, 'status')?.value
        : undefined
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599)
      return { category, statusCode: status }
  } catch {
    // Do not serialize the exception or invoke a status getter.
  }
  return { category }
}

const targets = new Set([
  'DownloadUpdate',
  'DownloadsList',
  'QueueUpdate',
  'AudiobookUpdate',
  'ScanJobUpdate',
  'MoveJobUpdate',
  'RootFolderRelocationUpdate',
  'FilesRemoved',
  'SearchProgress',
  'ToastMessage',
  'Notification',
  'IndexersUpdated',
  'UnmatchedScanComplete',
  'SettingsUpdated',
])

export function diagnosticTarget(target: unknown): string {
  return typeof target === 'string' && targets.has(target) ? target : 'unknown'
}
