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
/**
 * Simple logger utility for consistent logging across the application
 * Logs are only output in development mode by default
 */

import { diagnosticFailure } from '@/services/diagnosticContext'

const isDev = import.meta.env.DEV

function diagnosticArgument(value: unknown): unknown {
  try {
    if (
      value instanceof Error ||
      (typeof DOMException !== 'undefined' && value instanceof DOMException)
    )
      return diagnosticFailure(value)
  } catch {
    // A revoked or hostile proxy cannot be inspected safely.
    return diagnosticFailure(value)
  }
  return value
}

export const logger = {
  /**
   * Log debug information (only in development)
   */
  debug: (message: string, ...args: unknown[]) => {
    if (isDev) {
      console.log(`[DEBUG] ${message}`, ...args.map(diagnosticArgument))
    }
  },

  /**
   * Log general information
   */
  info: (message: string, ...args: unknown[]) => {
    if (isDev) {
      console.info(`[INFO] ${message}`, ...args.map(diagnosticArgument))
    }
  },

  /**
   * Log warnings
   */
  warn: (message: string, ...args: unknown[]) => {
    console.warn(`[WARN] ${message}`, ...args.map(diagnosticArgument))
  },

  /**
   * Log errors
   */
  error: (message: string, ...args: unknown[]) => {
    console.error(`[ERROR] ${message}`, ...args.map(diagnosticArgument))
  },

  /**
   * Log with a custom prefix/category
   */
  log: (category: string, message: string, ...args: unknown[]) => {
    if (isDev) {
      console.log(`[${category}] ${message}`, ...args.map(diagnosticArgument))
    }
  },
}
