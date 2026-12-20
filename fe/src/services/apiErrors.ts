export interface ApiValidationErrorPayload {
  code?: string
  field?: string
  message: string
  resolvedDestination?: string | null
  jobId?: string
  status?: string
  requestedPath?: string
  recoveryDisposition?: string
  canRetry?: boolean
}

type ApiErrorWithBody = Error & {
  status?: number
  body?: string
}

// Response details belong in user-facing validation feedback, never diagnostics.
export function getApiDisplayMessage(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback
  const response = error as ApiErrorWithBody
  if (response.status && error.message === `API error: ${response.status}` &&
      response.status >= 400 && response.status < 500) {
    return getApiValidationError(error)?.message ?? getLegacyValidationMessage(response.body) ?? error.message
  }
  return error.message || fallback
}

// Some controllers still return legacy error objects, ModelState, or plain text.
function getLegacyValidationMessage(body?: string): string | null {
  if (!body?.trim()) return null
  try {
    const payload = JSON.parse(body) as { error?: unknown; errors?: unknown } | null
    if (typeof payload?.error === 'string' && payload.error.trim()) return payload.error
    if (typeof payload?.errors === 'object' && payload.errors !== null) {
      const messages = Object.values(payload.errors).flat().filter(
        (message): message is string => typeof message === 'string' && Boolean(message.trim()),
      )
      if (messages.length) return messages.join(' ')
    }
  } catch {
    // Avoid showing HTML error pages or malformed JSON responses.
    const text = body.trim()
    if (!text.startsWith('<') && !text.startsWith('{') && !text.startsWith('[')) return text
  }
  return null
}

export function getApiValidationError(
  error: unknown,
  expectedField?: string,
): ApiValidationErrorPayload | null {
  if (!(error instanceof Error)) return null

  const candidate = error as ApiErrorWithBody
  if (!candidate.body) return null

  try {
    const payload = JSON.parse(candidate.body) as Partial<ApiValidationErrorPayload> & {
      detail?: unknown
    }
    const message =
      typeof payload.message === 'string' && payload.message.trim().length > 0
        ? payload.message
        : typeof payload.detail === 'string' && payload.detail.trim().length > 0
          ? payload.detail
          : null
    if (message == null) {
      return null
    }
    if (expectedField && payload.field !== expectedField) return null

    return {
      code: typeof payload.code === 'string' ? payload.code : undefined,
      field: typeof payload.field === 'string' ? payload.field : undefined,
      message,
      resolvedDestination:
        typeof payload.resolvedDestination === 'string' || payload.resolvedDestination === null
          ? payload.resolvedDestination
          : undefined,
      jobId: typeof payload.jobId === 'string' ? payload.jobId : undefined,
      status: typeof payload.status === 'string' ? payload.status : undefined,
      requestedPath: typeof payload.requestedPath === 'string' ? payload.requestedPath : undefined,
      recoveryDisposition:
        typeof payload.recoveryDisposition === 'string' ? payload.recoveryDisposition : undefined,
      canRetry: typeof payload.canRetry === 'boolean' ? payload.canRetry : undefined,
    }
  } catch {
    return null
  }
}
