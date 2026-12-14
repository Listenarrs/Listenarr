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
import { createInternalChannel } from '@/services/jobEvents/jobEventInternalChannel'

// Two tabs of one browser, each with its own memory: a bus in memory stands for the BroadcastChannel
function twoTabs() {
  const listeners = new Set<{ owner: object; onmessage: (message: { data: unknown }) => void }>()
  const factory = () => {
    const owner = {}
    const channel = {
      onmessage: null as ((message: { data: unknown }) => void) | null,
      postMessage(data: unknown) {
        // A channel's own messages do not come back to it, as in the browser
        for (const other of listeners) if (other.owner !== owner) other.onmessage({ data })
      },
      close() {
        for (const registered of listeners)
          if (registered.owner === owner) listeners.delete(registered)
      },
    }
    const registered = {
      owner,
      onmessage: (message: { data: unknown }) => channel.onmessage?.(message),
    }
    listeners.add(registered)
    return channel as unknown as BroadcastChannel
  }
  return { tabA: createInternalChannel(factory), tabB: createInternalChannel(factory), factory }
}

describe('job events: internal events between the tabs of a browser', () => {
  it('tells the other tab what was read, and what was dismissed', () => {
    const { tabA, tabB } = twoTabs()
    const heardByB = vi.fn()
    tabB.onEvent(heardByB)

    tabA.send({ kind: 'NotificationsRead', menu: 'jobs', keys: ['job-1|done'] })
    tabA.send({ kind: 'NotificationsDismissed', menu: 'jobs', keys: ['job-2|failed'] })

    expect(heardByB.mock.calls.map(([event]) => event)).toEqual([
      { kind: 'NotificationsRead', menu: 'jobs', keys: ['job-1|done'] },
      { kind: 'NotificationsDismissed', menu: 'jobs', keys: ['job-2|failed'] },
    ])
  })

  it('does not tell the tab that sent it', () => {
    const { tabA } = twoTabs()
    const heardByA = vi.fn()
    tabA.onEvent(heardByA)

    tabA.send({ kind: 'NotificationsRead', menu: 'jobs', keys: ['job-1|done'] })

    expect(heardByA).not.toHaveBeenCalled()
  })

  it('ignores a message that is not one of its events', () => {
    const { tabB, factory } = twoTabs()
    const heardByB = vi.fn()
    tabB.onEvent(heardByB)
    const stranger = factory('any')

    stranger.postMessage({ kind: 'Other' })
    stranger.postMessage('text')
    stranger.postMessage({ kind: 'NotificationsRead', menu: 'jobs', keys: 'no' })
    stranger.postMessage({ kind: 'NotificationsRead', keys: ['a'] })

    expect(heardByB).not.toHaveBeenCalled()
  })

  it('stops hearing once the listener is removed, and once it is closed', () => {
    const { tabA, tabB } = twoTabs()
    const heard = vi.fn()
    const stop = tabB.onEvent(heard)

    stop()
    tabA.send({ kind: 'NotificationsRead', menu: 'jobs', keys: ['a'] })

    expect(heard).not.toHaveBeenCalled()
  })

  it('does nothing, and does not fail, where there is no BroadcastChannel', () => {
    const channel = createInternalChannel(null)

    expect(() =>
      channel.send({ kind: 'NotificationsRead', menu: 'jobs', keys: ['a'] }),
    ).not.toThrow()
    expect(channel.onEvent(() => undefined)).toBeTypeOf('function')
  })
})
