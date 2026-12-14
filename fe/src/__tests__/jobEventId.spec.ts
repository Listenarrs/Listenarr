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
import { describe, expect, it } from 'vitest'
import {
  compareJobEventIds,
  formatJobEventId,
  parseJobEventId,
} from '@/services/jobEvents/jobEventId'

describe('job event ids', () => {
  it('reads "<boot>-<count>" into numbers, and writes it back', () => {
    expect(parseJobEventId('1765700000000-7')).toEqual({ boot: 1765700000000, count: 7 })
    expect(formatJobEventId({ boot: 1765700000000, count: 7 })).toBe('1765700000000-7')
  })

  it.each(['', '5', '5-', '-5', '5-5-5', '+5-5', '5--5', ' 5-5', '5-5 ', 'a-b', '5.1-2'])(
    'refuses "%s"',
    (text) => {
      expect(parseJobEventId(text)).toBeNull()
    },
  )

  it('refuses what is not text', () => {
    expect(parseJobEventId(null)).toBeNull()
    expect(parseJobEventId(12)).toBeNull()
  })

  it('orders a newer boot first, whatever the counts, then the higher count', () => {
    expect(compareJobEventIds({ boot: 2, count: 0 }, { boot: 1, count: 99 })).toBeGreaterThan(0)
    expect(compareJobEventIds({ boot: 1, count: 3 }, { boot: 1, count: 4 })).toBeLessThan(0)
    expect(compareJobEventIds({ boot: 1, count: 4 }, { boot: 1, count: 4 })).toBe(0)
  })
})
