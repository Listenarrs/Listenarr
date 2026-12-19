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

type JobEventCallback = (eventName: string, event: unknown) => void

// The job event service's listeners on the settings hub: every job event as the server sent it (by its
// event name), and that connection coming and going, which is what the service has to know to catch up
// (the downloads hub's connection is another one). The SignalR service forwards to it.
export class JobEventListeners {
  private readonly events = new Set<JobEventCallback>()
  private readonly connectedListeners = new Set<() => void>()
  private readonly disconnectedListeners = new Set<() => void>()

  dispatch(eventName: string, event: unknown) {
    this.events.forEach((callback) => callback(eventName, event))
  }

  connected() {
    this.connectedListeners.forEach((listener) => listener())
  }

  disconnected() {
    this.disconnectedListeners.forEach((listener) => listener())
  }

  onEvent(callback: JobEventCallback): () => void {
    return this.subscribe(this.events, callback)
  }

  onConnected(callback: () => void): () => void {
    return this.subscribe(this.connectedListeners, callback)
  }

  onDisconnected(callback: () => void): () => void {
    return this.subscribe(this.disconnectedListeners, callback)
  }

  private subscribe<T>(listeners: Set<T>, callback: T): () => void {
    listeners.add(callback)
    return () => {
      listeners.delete(callback)
    }
  }
}
