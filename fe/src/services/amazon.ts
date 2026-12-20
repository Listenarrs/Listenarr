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
import { apiService } from './api'
import { getApiDisplayMessage } from './apiErrors'

export interface AsinLookupResponse {
  success: boolean
  asin?: string
  error?: string
}

export const amazonService = {
  async getAsinFromIsbn(isbn: string): Promise<AsinLookupResponse> {
    try {
      const data = await apiService['request']<AsinLookupResponse>(
        `/metadata/asin-from-isbn/${encodeURIComponent(isbn)}`,
      )
      return data
    } catch (error) {
      const message = getApiDisplayMessage(error, 'ASIN lookup failed')
      return { success: false, error: message }
    }
  },
}

export default amazonService
