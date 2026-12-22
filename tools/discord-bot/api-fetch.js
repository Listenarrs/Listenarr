import { AbortError, HttpClient, HttpError, HttpResponse, HttpTransportType, TimeoutError } from '@microsoft/signalr'

// Attach the Listenarr API key only to Listenarr API requests.
// External asset downloads (such as Discord avatars) must never receive the key.
export function isListenarrApiUrl(url, baseUrl) {
  if (!url || !baseUrl) return false

  let target
  let base
  try {
    const raw = typeof url === 'string' ? url : url?.url
    target = new URL(String(raw || ''))
    base = new URL(String(baseUrl))
  } catch {
    return false
  }

  if (target.origin !== base.origin) return false

  const basePath = base.pathname.replace(/\/+$/, '')
  const apiPath = `${basePath}/api`
  return target.pathname === apiPath || target.pathname.startsWith(apiPath + '/')
}

function withApiKey(headers, apiKey) {
  if (headers && typeof headers.has === 'function' && typeof headers.set === 'function') {
    if (headers.has('X-Api-Key') || headers.has('x-api-key')) return headers
    const clone = new Headers(headers)
    clone.set('X-Api-Key', apiKey)
    return clone
  }

  if (Array.isArray(headers)) {
    const hasKey = headers.some(([name]) => String(name).toLowerCase() === 'x-api-key')
    return hasKey ? headers : [...headers, ['X-Api-Key', apiKey]]
  }

  const nextHeaders = { ...(headers || {}) }
  const hasKey = Object.keys(nextHeaders).some(name => name.toLowerCase() === 'x-api-key')
  if (!hasKey) nextHeaders['X-Api-Key'] = apiKey
  return nextHeaders
}

export function createBotFetch({ baseFetch, apiKey, getApiBaseUrl }) {
  const fetchPublic = baseFetch
  if (!apiKey) return { fetch: baseFetch, fetchPublic }

  return {
    fetchPublic,
    fetch: async (url, opts = {}) => {
      if (!isListenarrApiUrl(url, getApiBaseUrl?.())) {
        return baseFetch(url, opts)
      }

      return baseFetch(url, {
        ...(opts || {}),
        headers: withApiKey(opts?.headers, apiKey),
        // fetch-cookie follows redirects below this origin check and does not strip
        // custom credential headers. Return the 3xx to the caller without following it.
        redirect: 'manual'
      })
    }
  }
}
// SignalR can follow both HTTP redirects and a URL in the negotiate payload.
// Keep the bot's credential on its configured hub for both transport setup and polling.
class BotHubHttpClient extends HttpClient {
  constructor(baseFetch, hubUrl) {
    super()
    this.fetch = baseFetch
    this.hub = new URL(hubUrl)
  }

  async send(request) {
    const url = new URL(request.url)
    const path = this.hub.pathname
    if (url.origin !== this.hub.origin || (url.pathname !== path && url.pathname !== path + '/negotiate')) {
      throw new Error('SignalR request is outside the configured hub')
    }

    const abortSignal = request.abortSignal
    if (abortSignal?.aborted) throw new AbortError()
    const controller = new AbortController()
    if (abortSignal) abortSignal.onabort = () => controller.abort(new AbortError())
    const timer = request.timeout > 0
      ? setTimeout(() => controller.abort(new TimeoutError()), request.timeout)
      : undefined
    try {
      const headers = new Headers(request.headers)
      const body = request.content === '' ? undefined : request.content
      if (body != null && !headers.has('Content-Type')) {
        headers.set('Content-Type', typeof body === 'string' ? 'text/plain;charset=UTF-8' : 'application/octet-stream')
      }
      const response = await this.fetch(url.href, {
        method: request.method, headers, body, redirect: 'manual', signal: controller.signal
      })
      const content = request.responseType === 'arraybuffer'
        ? await response.arrayBuffer() : await response.text()
      if (!response.ok) throw new HttpError('SignalR request failed', response.status)
      if (url.pathname === path + '/negotiate' && JSON.parse(content)?.url) {
        throw new Error('SignalR negotiate redirects are disabled for authenticated bot connections')
      }
      return new HttpResponse(response.status, response.statusText, content)
    } catch (error) {
      if (controller.signal.aborted) throw controller.signal.reason
      throw error
    } finally {
      clearTimeout(timer)
      if (abortSignal) abortSignal.onabort = null
    }
  }

  getCookieString(url) {
    return this.fetch.cookieJar?.getCookieStringSync(url) ?? ''
  }
}

export function createBotHubOptions(baseFetch, hubUrl, apiKey) {
  return {
    headers: { 'X-Api-Key': apiKey },
    httpClient: new BotHubHttpClient(baseFetch, hubUrl),
    // SSE uses a separate HTTP client that can follow redirects with these headers.
    transport: HttpTransportType.WebSockets | HttpTransportType.LongPolling
  }
}
