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
import { INTERNAL_EVENTS_CHANNEL } from '@/services/jobEvents/jobEventConstants'

// What the tabs of a browser tell each other, apart from the server's events: what the user read and
// dismissed in the cog and on the Jobs page. Nothing else is shared between tabs; the backend knows
// nothing of this
// menu names which read or hidden state the keys belong to (the cog's, the Jobs page's)
export type InternalEvent =
  | { kind: 'NotificationsRead'; menu: string; keys: string[] }
  | { kind: 'NotificationsDismissed'; menu: string; keys: string[] }

function isInternalEvent(data: unknown): data is InternalEvent {
  if (typeof data !== 'object' || data === null) return false
  const { kind, menu, keys } = data as { kind?: unknown; menu?: unknown; keys?: unknown }
  return (
    (kind === 'NotificationsRead' || kind === 'NotificationsDismissed') &&
    typeof menu === 'string' &&
    Array.isArray(keys) &&
    keys.every((key) => typeof key === 'string')
  )
}

export interface InternalChannel {
  send: (event: InternalEvent) => void
  onEvent: (listener: (event: InternalEvent) => void) => () => void
  close: () => void
}

type ChannelFactory = (name: string) => BroadcastChannel

// The browser's own, where it has one
const browserChannelFactory = (): ChannelFactory | null =>
  typeof BroadcastChannel === 'undefined' ? null : (name) => new BroadcastChannel(name)

// A BroadcastChannel works on plain HTTP, where a service worker would not; where there is none (null),
// the tab simply keeps its own state
export function createInternalChannel(
  factory: ChannelFactory | null = browserChannelFactory(),
): InternalChannel {
  const listeners = new Set<(event: InternalEvent) => void>()
  const channel = factory ? factory(INTERNAL_EVENTS_CHANNEL) : null
  if (channel)
    channel.onmessage = (message) => {
      if (isInternalEvent(message.data)) listeners.forEach((listener) => listener(message.data))
    }
  return {
    send: (event) => channel?.postMessage(event),
    onEvent: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    close: () => channel?.close(),
  }
}
