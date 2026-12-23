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
import { describe, expect, it, vi } from 'vitest'

vi.unmock('../services/api')

import { apiService as svc } from '../services/api'
import { API_BASE_PATH } from '@/services/apiBase'

describe('ApiService image URLs', () => {
  it('returns backend image URLs without appending a query token', () => {
    expect(svc.getImageUrl(`${API_BASE_PATH}/images/ASIN000001`)).toBe(
      `${API_BASE_PATH}/images/ASIN000001`,
    )
  })

  it('preserves the cache version token on backend image URLs', () => {
    expect(svc.getImageUrl(`${API_BASE_PATH}/images/ASIN000001?v=abc123`)).toBe(
      `${API_BASE_PATH}/images/ASIN000001?v=abc123`,
    )
  })

  it('moves a library cache path version token to the images API URL', () => {
    expect(svc.getImageUrl('/config/cache/images/library/B0DD5FX7QG.jpg?v=17b2ac-4')).toBe(
      `${API_BASE_PATH}/images/B0DD5FX7QG?v=17b2ac-4`,
    )
  })

  it('moves an author cache path version token to the images API URL', () => {
    expect(svc.getImageUrl('/config/cache/images/authors/AUTHOR123.jpg?v=99aa-10')).toBe(
      `${API_BASE_PATH}/images/AUTHOR123?v=99aa-10`,
    )
  })

  it('keeps unversioned cache paths working', () => {
    expect(svc.getImageUrl('/config/cache/images/library/B0DD5FX7QG.jpg')).toBe(
      `${API_BASE_PATH}/images/B0DD5FX7QG`,
    )
  })
})
