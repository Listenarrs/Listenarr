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
import { beforeEach, describe, expect, it } from 'vitest'
import { getBrowserId, getSessionId } from '@/services/jobEvents/jobEventIdentity'

describe('who a tab is for the server', () => {
  beforeEach(() => {
    localStorage.clear()
    sessionStorage.clear()
  })

  it('makes a browser id once and keeps it in localStorage, for every tab', () => {
    const first = getBrowserId()

    expect(first).toMatch(/^[0-9a-f-]{36}$/)
    expect(getBrowserId()).toBe(first)
    expect(localStorage.getItem('listenarr.browserId')).toBe(first)
  })

  it('keeps the tab id in sessionStorage: it survives a reload of the tab, another tab has its own', () => {
    const first = getSessionId()

    expect(getSessionId()).toBe(first)
    expect(sessionStorage.getItem('listenarr.sessionId')).toBe(first)
    expect(first).not.toBe(getBrowserId())
  })

  it('makes a new tab id when the tab has none, and reads one a duplicated tab copied', () => {
    const copied = '0b6f1c52-8d0e-4c0e-9d57-3f0c2d9a7b11'
    sessionStorage.setItem('listenarr.sessionId', copied)

    expect(getSessionId()).toBe(copied)
  })

  it.each([
    ['browser id', 'listenarr.browserId', () => localStorage, getBrowserId],
    ['tab id', 'listenarr.sessionId', () => sessionStorage, getSessionId],
  ])(
    'replaces a stored %s that is not a UUID with a new one: the server refuses anything else',
    (_name, key, storage, read) => {
      storage().setItem(key, 'copied-id')

      const made = read()

      expect(made).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
      expect(storage().getItem(key)).toBe(made)
    },
  )

  it('keeps a stored UUID whatever its case', () => {
    const stored = '0B6F1C52-8D0E-4C0E-9D57-3F0C2D9A7B11'
    localStorage.setItem('listenarr.browserId', stored)

    expect(getBrowserId()).toBe(stored)
  })

  it('still answers when storage is blocked, with an id of its own for the life of the page', () => {
    const blocked = {
      getItem() {
        throw new Error('blocked')
      },
      setItem() {
        throw new Error('blocked')
      },
    }
    const browserId = getBrowserId(blocked as unknown as Storage)

    expect(browserId).toMatch(/^[0-9a-f-]{36}$/)
    expect(getBrowserId(blocked as unknown as Storage)).toBe(browserId)
  })
})
