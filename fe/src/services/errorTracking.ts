/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
import { diagnosticContext, diagnosticFailure } from './diagnosticContext'

export interface ErrorContext {
  component?: string
  operation?: string
  userId?: string
  metadata?: Record<string, unknown>
}

export interface TrackedError {
  message: string
  context?: ErrorContext
  timestamp: Date
}

class ErrorTrackingService {
  private errors: TrackedError[] = []
  private maxStoredErrors = 100

  captureException(error: unknown, context?: ErrorContext): void {
    const failure = diagnosticFailure(error)
    this.record(
      {
        message:
          failure.category +
          (failure.statusCode === undefined ? '' : ' HTTP ' + failure.statusCode),
        context: diagnosticContext(context?.component, context?.operation),
        timestamp: new Date(),
      },
      'error',
    )
  }

  captureMessage(
    _message: string,
    level: 'info' | 'warning' | 'error' = 'info',
    context?: ErrorContext,
  ): void {
    const severity = level === 'error' || level === 'warning' ? level : 'info'
    this.record(
      {
        message: 'Diagnostic message (content omitted)',
        context: diagnosticContext(context?.component, context?.operation),
        timestamp: new Date(),
      },
      severity,
    )
  }

  private record(error: TrackedError, level: 'info' | 'warning' | 'error'): void {
    this.errors.push(error)
    if (this.errors.length > this.maxStoredErrors) this.errors.shift()

    if (import.meta.env.DEV) {
      const log =
        level === 'error' ? console.error : level === 'warning' ? console.warn : console.info
      log('[ErrorTracking]', error.message, error.context)
    }
    // No external reporting service is configured. Any future reporter must use this
    // safe projection rather than the original exception or request context.
  }

  getRecentErrors(count = 10): TrackedError[] {
    // Return copies so callers cannot mutate the stored safe projection.
    return this.errors.slice(-count).map((error) => ({
      ...error,
      timestamp: new Date(error.timestamp),
      context: error.context ? { ...error.context } : undefined,
    }))
  }

  clearErrors(): void {
    this.errors = []
  }

  setUserContext(_userId: string, _email?: string, _username?: string): void {
    void _userId
    void _email
    void _username
    if (import.meta.env.DEV) console.log('[ErrorTracking] User context set')
  }

  addBreadcrumb(_message: string, _category?: string, _data?: Record<string, unknown>): void {
    void _message
    void _category
    void _data
    if (import.meta.env.DEV) console.log('[ErrorTracking] Breadcrumb recorded')
  }
}

export const errorTracking = new ErrorTrackingService()

if (typeof window !== 'undefined') {
  window.addEventListener('error', (event) => {
    errorTracking.captureException(event.error, {
      component: 'Global',
      operation: 'unhandledError',
    })
  })
  window.addEventListener('unhandledrejection', (event) => {
    errorTracking.captureException(event.reason, {
      component: 'Global',
      operation: 'unhandledRejection',
    })
  })
}
