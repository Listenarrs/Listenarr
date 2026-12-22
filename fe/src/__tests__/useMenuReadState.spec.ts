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
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useMenuReadState } from '@/composables/useMenuReadState'

const READ_KEY = 'listenarr.test.shared-read'

describe('useMenuReadState', () => {
  beforeEach(() => sessionStorage.clear())

  // The cog and the Jobs page read the same jobs: what one marks read, the other sees at once
  it('shares one read state per storage key, saved for the browser session', () => {
    const cog = useMenuReadState(READ_KEY)
    const jobsPage = useMenuReadState(READ_KEY)
    const items = [{ id: 'job-1', title: 'Scan' }]
    expect(cog.unreadCount(items)).toBe(1)

    jobsPage.markRead(items)

    expect(cog.unreadCount(items)).toBe(0)
    expect(JSON.parse(sessionStorage.getItem(READ_KEY) ?? '[]')).toHaveLength(1)
  })

  // Storage full or blocked: what was read stays read for the page, whoever uses the key next
  it('keeps what was read when it could not be saved, for every later user of the key', () => {
    const blockedKey = 'listenarr.test.blocked-read'
    const failingSave = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const items = [{ id: 'job-1', title: 'Scan' }]
    try {
      useMenuReadState(blockedKey).markRead(items)

      expect(useMenuReadState(blockedKey).unreadCount(items)).toBe(0)
    } finally {
      failingSave.mockRestore()
    }
  })

  it('leaves out of the count an item that asks not to be counted', () => {
    const readState = useMenuReadState(READ_KEY)

    expect(readState.unreadCount([{ id: 'job-1', title: 'Scan', countsAsUnread: false }])).toBe(0)
  })
})
