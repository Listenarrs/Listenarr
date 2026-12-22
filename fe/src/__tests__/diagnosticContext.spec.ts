import { afterEach, describe, expect, it, vi } from 'vitest'
import { diagnosticRoute, diagnosticFailure, diagnosticMethod } from '@/services/diagnosticContext'

const secret = 'synthetic-browser-settings-key'

describe('credential-safe browser diagnostics', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each([
    ['/configuration/settings?apiKey=' + secret, '/configuration/settings'],
    ['/download-clients/' + secret + '/test', '/download-clients/<redacted>'],
    ['/search/' + secret, '/search/<redacted>'],
    ['https://' + secret + '.example/api', '[omitted]'],
    ['//' + secret + '.example/api', '[omitted]'],
    ['/' + secret, '[omitted]'],
  ])('projects only known API routes', (endpoint, expected) => {
    expect(diagnosticRoute(endpoint)).toBe(expected)
  })

  it('stores and logs only safe error categories, status and known context', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { errorTracking } = await vi.importActual<typeof import('@/services/errorTracking')>(
      '@/services/errorTracking',
    )
    errorTracking.clearErrors()
    const failure = Object.assign(new TypeError(secret), { status: 403, body: secret })
    errorTracking.captureException(failure, {
      component: 'SettingsView',
      operation: 'saveSettings',
      userId: secret,
      metadata: { key: secret, nested: { token: secret } },
    })
    errorTracking.captureException(secret, { component: secret, operation: secret })
    errorTracking.captureMessage(secret, 'warning')
    const entries = errorTracking.getRecentErrors()
    expect(entries[0]).toMatchObject({
      message: 'TypeError HTTP 403',
      context: { component: 'SettingsView', operation: 'saveSettings' },
    })
    expect(entries[1]?.context).toEqual({ component: 'Unknown', operation: 'unknown' })
    expect(entries[2]?.message).toContain('content omitted')
    expect(JSON.stringify([entries, log.mock.calls, warn.mock.calls])).not.toContain(secret)
    entries[0]!.message = secret
    expect(JSON.stringify(errorTracking.getRecentErrors())).not.toContain(secret)
    expect(diagnosticMethod(secret)).toBe('OTHER')
    expect(diagnosticFailure(Object.assign(new Error(secret), { status: secret }))).toEqual({
      category: 'Error',
    })
    errorTracking.clearErrors()
  })

  it('projects API failures at the console boundary while retaining their response body', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { apiService } = await vi.importActual<typeof import('@/services/api')>('@/services/api')
    const { logger } = await vi.importActual<typeof import('@/utils/logger')>('@/utils/logger')
    const api = apiService as unknown as {
      request<T>(endpoint: string, options: RequestInit): Promise<T>
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(secret, { status: 502 })),
    )
    const failure = await api.request('/indexers', { method: 'GET' }).catch((err) => err)
    expect(failure.body).toBe(secret)
    expect(failure.status).toBe(502)
    logger.warn('Indexer request failed', failure)
    logger.error('Indexer request failed', Object.assign(new Error(secret), { body: secret }))
    expect(warn.mock.calls).toContainEqual([
      '[WARN] Indexer request failed',
      { category: 'Error', statusCode: 502 },
    ])
    expect(error.mock.calls).toContainEqual([
      '[ERROR] Indexer request failed',
      { category: 'Error' },
    ])
    expect(JSON.stringify([warn.mock.calls, error.mock.calls])).not.toContain(secret)
  })

  it('does not throw or invoke arbitrary accessors when projecting failures', () => {
    const revoked = Proxy.revocable(new Error(secret), {})
    revoked.revoke()
    expect(diagnosticFailure(revoked.proxy)).toEqual({ category: 'UnknownError' })
    const getter = vi.fn(() => {
      throw new Error(secret)
    })
    const error = Object.defineProperty(new Error(secret), 'status', { get: getter })
    expect(diagnosticFailure(error)).toEqual({ category: 'Error' })
    expect(getter).not.toHaveBeenCalled()
    const abort = Object.defineProperty(new DOMException(secret, 'AbortError'), 'name', {
      get: getter,
    })
    expect(diagnosticFailure(abort)).toEqual({ category: 'AbortError' })
    expect(getter).not.toHaveBeenCalled()
  })

  it('preserves outgoing auth, CSRF retry and API response while logging safe metadata', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { apiService } = await vi.importActual<typeof import('@/services/api')>('@/services/api')
    const api = apiService as unknown as {
      request<T>(endpoint: string, options: RequestInit): Promise<T>
    }
    const csrf = 'synthetic-fresh-csrf'
    const calls: { url: string; headers: Headers; body: RequestInit['body'] }[] = []
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      calls.push({ url, headers, body: init?.body })
      if (url.endsWith('/antiforgery/token')) {
        return new Response(JSON.stringify({ token: csrf }), {
          headers: { 'Content-Type': 'application/json' },
        })
      }
      if (headers.get('X-XSRF-TOKEN') !== csrf)
        return new Response('CSRF rejected ' + secret, { status: 400 })
      return new Response(JSON.stringify({ result: secret }), {
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetch)
    const endpoint = '/configuration/settings?key=' + secret
    const result = await api.request(endpoint, {
      method: 'POST',
      headers: { 'X-Api-Key': secret },
      body: JSON.stringify({ token: secret }),
    })
    expect(result).toEqual({ result: secret })
    expect(
      calls.some(
        (c) => c.url.endsWith('/antiforgery/token') && c.headers.get('X-Api-Key') === secret,
      ),
    ).toBe(true)
    expect(
      calls.some(
        (c) =>
          c.url.includes(secret) &&
          c.headers.get('X-XSRF-TOKEN') === csrf &&
          String(c.body).includes(secret),
      ),
    ).toBe(true)
    const logs = JSON.stringify([log.mock.calls, warn.mock.calls, error.mock.calls])
    expect(logs).toContain('/configuration/settings')
    expect(logs).toContain('"status":400')
    expect(logs).toContain('"attempt":1')
    expect(logs).toContain('durationMs')
    expect(logs).not.toContain(secret)
    expect(logs).not.toContain(csrf)
  })

  it('does not expose legacy auth markers, arbitrary context or storage key names', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const group = vi.spyOn(console, 'group').mockImplementation(() => {})
    vi.spyOn(console, 'groupEnd').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { logSessionState } =
      await vi.importActual<typeof import('@/utils/sessionDebug')>('@/utils/sessionDebug')
    // Simulate a legacy installation without writing a credential to real browser storage.
    vi.spyOn(localStorage, 'getItem').mockImplementation((key) =>
      key === 'listenarr_session_token' ? secret : null,
    )
    vi.stubGlobal('sessionStorage', { length: 1, key: () => 'listenarr-' + secret })
    logSessionState(secret)
    expect(log.mock.calls).toContainEqual(['Stored auth marker present:', true])
    expect(log.mock.calls).toContainEqual(['Session storage item count:', 1])
    expect(JSON.stringify([log.mock.calls, group.mock.calls, error.mock.calls])).not.toContain(
      secret,
    )
  })
})
