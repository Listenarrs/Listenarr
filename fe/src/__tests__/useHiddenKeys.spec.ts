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

const channel = vi.hoisted(() => {
  const listeners = new Set<(event: unknown) => void>()
  return {
    send: vi.fn(),
    onEvent: (listener: (event: unknown) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: vi.fn(),
    hear: (event: unknown) => listeners.forEach((listener) => listener(event)),
  }
})
vi.mock('@/services/jobEvents', () => ({ getInternalChannel: () => channel }))

import { useHiddenKeys } from '@/composables/useHiddenKeys'

let keyNumber = 0
const newKey = () => `listenarr.test.hidden.${++keyNumber}`

describe('what the user hid, kept for the tab and told to the other tabs', () => {
  beforeEach(() => {
    sessionStorage.clear()
    channel.send.mockClear()
  })

  it('hides keys, keeps them for the session, and tells the other tabs which', () => {
    const key = newKey()
    const hidden = useHiddenKeys(key)

    hidden.hide(['job-1:done', 'job-2:failed'])

    expect(hidden.keys.value).toEqual(['job-1:done', 'job-2:failed'])
    expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual(['job-1:done', 'job-2:failed'])
    expect(channel.send).toHaveBeenCalledExactlyOnceWith({
      kind: 'NotificationsDismissed',
      menu: key,
      keys: ['job-1:done', 'job-2:failed'],
    })
  })

  it('starts from what the session kept, and shares it with whoever uses the same key', () => {
    const key = newKey()
    sessionStorage.setItem(key, JSON.stringify(['job-1:done', 5]))

    const first = useHiddenKeys(key)
    const second = useHiddenKeys(key)
    first.hide(['job-3:done'])

    expect(second.keys.value).toEqual(['job-1:done', 'job-3:done'])
  })

  it('keeps only the keys it is told are still worth keeping', () => {
    const hidden = useHiddenKeys(newKey())
    hidden.hide(['job-1:done', 'job-2:done'])

    hidden.hide(['job-3:done'], (key) => !key.startsWith('job-1'))

    expect(hidden.keys.value).toEqual(['job-2:done', 'job-3:done'])
  })

  it('hides what another tab hid, as a union, and does not tell it back', () => {
    const key = newKey()
    const hidden = useHiddenKeys(key)
    hidden.hide(['job-1:done'])
    channel.send.mockClear()

    channel.hear({ kind: 'NotificationsDismissed', menu: 'another.menu', keys: ['job-9:done'] })
    expect(hidden.keys.value).toEqual(['job-1:done'])

    const news = { kind: 'NotificationsDismissed', menu: key, keys: ['job-1:done', 'job-2:done'] }
    channel.hear(news)
    channel.hear(news)

    expect(hidden.keys.value).toEqual(['job-1:done', 'job-2:done'])
    expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual(['job-1:done', 'job-2:done'])
    expect(channel.send).not.toHaveBeenCalled()
  })

  it('tells nothing when it hides what was hidden already', () => {
    const hidden = useHiddenKeys(newKey())
    hidden.hide(['job-1:done'])
    channel.send.mockClear()

    hidden.hide(['job-1:done'])

    expect(channel.send).not.toHaveBeenCalled()
  })

  it('hides nothing of what another tab read: only its dismissals count', () => {
    const key = newKey()
    const hidden = useHiddenKeys(key)

    channel.hear({ kind: 'NotificationsRead', menu: key, keys: ['job-1:done'] })

    expect(hidden.keys.value).toEqual([])
  })

  it('tells the other tabs only the keys that are new when it hides some known and some new', () => {
    const key = newKey()
    const hidden = useHiddenKeys(key)
    hidden.hide(['job-1:done'])
    channel.send.mockClear()

    hidden.hide(['job-1:done', 'job-2:done'])

    expect(channel.send).toHaveBeenCalledExactlyOnceWith({
      kind: 'NotificationsDismissed',
      menu: key,
      keys: ['job-2:done'],
    })
  })
})
