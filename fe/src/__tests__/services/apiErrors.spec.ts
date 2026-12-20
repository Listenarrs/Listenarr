import { describe, expect, it } from 'vitest'
import { getApiDisplayMessage, getApiValidationError } from '@/services/apiErrors'
import { searchErrorText } from '@/utils/bookSearch'
import { diagnosticFailure } from '@/services/diagnosticContext'

describe('searchErrorText', () => {
  it('uses validation feedback for search failures and keeps the diagnostic message generic', () => {
    const error = Object.assign(new Error('API error: 400'), {
      status: 400,
      body: JSON.stringify({ message: 'Enter a title' }),
    })
    expect(searchErrorText(error, false)).toBe('The search failed: Enter a title')
    expect(error.message).toBe('API error: 400')
  })
})

describe('getApiDisplayMessage', () => {
  it('displays a structured validation response without copying it into diagnostic errors', () => {
    const error = Object.assign(new Error('API error: 404'), {
      status: 404,
      body: JSON.stringify({ message: 'Audiobook not found' }),
    })
    expect(getApiDisplayMessage(error, 'Failed to organize')).toBe('Audiobook not found')
    expect(error.message).toBe('API error: 404')
    expect(diagnosticFailure(error)).toEqual({ category: 'Error', statusCode: 404 })
  })

  it.each([
    ['Plain text validation failure', 'Plain text validation failure'],
    ['{"error":"Profile is in use"}', 'Profile is in use'],
    [
      '{"errors":{"name":["Name is required"],"port":["Invalid port"]}}',
      'Name is required Invalid port',
    ],
    ['{"detail":"Login requires an admin"}', 'Login requires an admin'],
    ['<html>Error</html>', 'API error: 400'],
  ])('formats client validation feedback %s', (body, expected) => {
    const error = Object.assign(new Error('API error: 400'), { status: 400, body })
    expect(getApiDisplayMessage(error, 'Failed')).toBe(expected)
    expect(error.message).toBe('API error: 400')
  })

  it('omits arbitrary server failure details', () => {
    const error = Object.assign(new Error('API error: 500'), {
      status: 500,
      body: JSON.stringify({ message: 'synthetic-secret' }),
    })
    expect(getApiDisplayMessage(error, 'Failed to organize')).toBe('API error: 500')
  })
})

describe('getApiValidationError', () => {
  it('returns a matching structured field error and preserves the resolved destination', () => {
    const error = Object.assign(new Error('API error'), {
      status: 400,
      body: JSON.stringify({
        code: 'destination_path_outside_roots',
        field: 'destinationPath',
        message: 'DestinationPath must be inside a configured root folder or output path',
        resolvedDestination: '/outside/Author/Title',
      }),
    })

    expect(getApiValidationError(error, 'destinationPath')).toEqual({
      code: 'destination_path_outside_roots',
      field: 'destinationPath',
      message: 'DestinationPath must be inside a configured root folder or output path',
      resolvedDestination: '/outside/Author/Title',
    })
  })

  it('uses RFC problem-details detail for filesystem initialization failures', () => {
    const error = Object.assign(new Error('API error'), {
      status: 503,
      body: JSON.stringify({
        title: 'Service unavailable',
        status: 503,
        code: 'filesystem_initializing',
        detail: 'Library filesystem initialization is still in progress.',
      }),
    })

    expect(getApiValidationError(error)).toEqual({
      code: 'filesystem_initializing',
      field: undefined,
      message: 'Library filesystem initialization is still in progress.',
      resolvedDestination: undefined,
      jobId: undefined,
      status: undefined,
      requestedPath: undefined,
      recoveryDisposition: undefined,
      canRetry: undefined,
    })
  })

  it('does not return an error for another field', () => {
    const error = Object.assign(new Error('API error'), {
      body: JSON.stringify({
        field: 'title',
        message: 'Title is invalid',
      }),
    })

    expect(getApiValidationError(error, 'destinationPath')).toBeNull()
  })

  it.each(['not-json', '{}', '{"message":""}'])(
    'fails closed for an unusable response body: %s',
    (body) => {
      expect(getApiValidationError(Object.assign(new Error('API error'), { body }))).toBeNull()
    },
  )
})
