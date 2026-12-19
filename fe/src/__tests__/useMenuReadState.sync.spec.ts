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
    // What another tab sent
    hear: (event: unknown) => listeners.forEach((listener) => listener(event)),
  }
})
vi.mock('@/services/jobEvents', () => ({ getInternalChannel: () => channel }))

import { useMenuReadState } from '@/composables/useMenuReadState'

const item = (id: string, title = 'Scan finished') => ({ id, title })
let keyNumber = 0
const newKey = () => `listenarr.test.read.${++keyNumber}`

describe('what the user read, told to the other tabs of the browser', () => {
  beforeEach(() => {
    sessionStorage.clear()
    channel.send.mockClear()
  })

  it('tells the other tabs the keys it marked read, under the menu they belong to', () => {
    const key = newKey()
    const read = useMenuReadState(key)

    read.markRead([item('job-1'), item('job-2')])

    expect(channel.send).toHaveBeenCalledExactlyOnceWith({
      kind: 'NotificationsRead',
      menu: key,
      keys: ['job-1\nScan finished', 'job-2\nScan finished'],
    })
  })

  it('tells nothing when everything it marks was read already', () => {
    const read = useMenuReadState(newKey())
    read.markRead([item('job-1')])
    channel.send.mockClear()

    read.markRead([item('job-1')])

    expect(channel.send).not.toHaveBeenCalled()
  })

  it('reads what another tab read, for its menu only, and keeps it for the session', () => {
    const key = newKey()
    const read = useMenuReadState(key)
    expect(read.unreadCount([item('job-1')])).toBe(1)

    channel.hear({
      kind: 'NotificationsRead',
      menu: 'another.menu',
      keys: ['job-1\nScan finished'],
    })
    expect(read.unreadCount([item('job-1')])).toBe(1)

    channel.hear({ kind: 'NotificationsRead', menu: key, keys: ['job-1\nScan finished'] })
    expect(read.unreadCount([item('job-1')])).toBe(0)
    expect(JSON.parse(sessionStorage.getItem(key)!)).toContain('job-1\nScan finished')
  })

  it('does not tell the other tabs back what they just told it', () => {
    const key = newKey()
    useMenuReadState(key)

    channel.hear({ kind: 'NotificationsRead', menu: key, keys: ['job-9\nScan finished'] })

    expect(channel.send).not.toHaveBeenCalled()
  })

  it('applies the same news twice without harm: it is a union', () => {
    const key = newKey()
    const read = useMenuReadState(key)
    const news = { kind: 'NotificationsRead', menu: key, keys: ['job-1\nScan finished'] }

    channel.hear(news)
    channel.hear(news)

    expect(read.unreadCount([item('job-1'), item('job-2')])).toBe(1)
  })

  it('reads nothing of what another tab dismissed: only what it read counts', () => {
    const key = newKey()
    const read = useMenuReadState(key)

    channel.hear({ kind: 'NotificationsDismissed', menu: key, keys: ['job-1\nScan finished'] })

    expect(read.unreadCount([item('job-1')])).toBe(1)
  })

  it('keeps what it read itself when another tab tells what it read', () => {
    const key = newKey()
    const read = useMenuReadState(key)
    read.markRead([item('job-1')])

    channel.hear({ kind: 'NotificationsRead', menu: key, keys: ['job-2\nScan finished'] })

    expect(read.unreadCount([item('job-1'), item('job-2')])).toBe(0)
  })
})
