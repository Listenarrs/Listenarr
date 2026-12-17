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
        headers: withApiKey(opts?.headers, apiKey)
      })
    }
  }
}
