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
import type { JobEventSource } from '@/services/jobEvents/jobEventTypes'

// An event source a test drives: the unit tests of the service, and the frontend-integration tests, which
// have no SignalR. It is handed the events the server would send, the reconnection of the connection, and
// the loss of it
export interface StubJobEventSource extends JobEventSource {
  push: (eventName: string, event: unknown) => void
  connect: () => void
  disconnect: () => void
}

export function createStubJobEventSource(): StubJobEventSource {
  const eventListeners = new Set<(eventName: string, event: unknown) => void>()
  const connectedListeners = new Set<() => void>()
  const disconnectedListeners = new Set<() => void>()
  const subscribe = <T>(set: Set<T>, listener: T) => {
    set.add(listener)
    return () => set.delete(listener)
  }
  return {
    onEvent: (listener) => subscribe(eventListeners, listener),
    onConnected: (listener) => subscribe(connectedListeners, listener),
    onDisconnected: (listener) => subscribe(disconnectedListeners, listener),
    push: (eventName, event) => eventListeners.forEach((listener) => listener(eventName, event)),
    connect: () => connectedListeners.forEach((listener) => listener()),
    disconnect: () => disconnectedListeners.forEach((listener) => listener()),
  }
}
