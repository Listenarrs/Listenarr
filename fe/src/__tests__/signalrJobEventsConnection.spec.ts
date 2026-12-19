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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The page-wide mock of the service is for the other specs: this one reads the real one
const { signalRService } =
  await vi.importActual<typeof import('@/services/signalr')>('@/services/signalr')

// The job events come over the settings hub: its connection is the one whose loss makes a tab miss
// them, whatever the downloads hub does
class FakeSocket {
  static readonly OPEN = 1
  static instances: FakeSocket[] = []
  readyState = 0
  url: string
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  sent: string[] = []
  constructor(url: string) {
    this.url = url
    FakeSocket.instances.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  open() {
    this.readyState = FakeSocket.OPEN
    this.onopen?.()
  }
  drop() {
    this.readyState = 3
    this.onclose?.()
  }
}

describe('the connection of the job events', () => {
  const realSocket = globalThis.WebSocket
  beforeEach(() => {
    vi.useFakeTimers()
    FakeSocket.instances = []
    globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket
    ;(signalRService as unknown as { settingsConnection: unknown }).settingsConnection = null
  })
  afterEach(() => {
    globalThis.WebSocket = realSocket
    vi.useRealTimers()
  })

  it('tells its listeners when the settings hub connects and when it is lost', async () => {
    const connected = vi.fn()
    const lost = vi.fn()
    const stopConnected = signalRService.onJobEventsConnected(connected)
    const stopLost = signalRService.onJobEventsDisconnected(lost)

    await signalRService.connectSettings()
    const socket = FakeSocket.instances.find((candidate) =>
      candidate.url.includes('/hubs/settings'),
    )!
    socket.open()
    socket.drop()

    expect(connected).toHaveBeenCalledOnce()
    expect(lost).toHaveBeenCalledOnce()
    stopConnected()
    stopLost()
  })

  it('does not tell a listener that stopped listening', async () => {
    const connected = vi.fn()
    signalRService.onJobEventsConnected(connected)()

    await signalRService.connectSettings()
    FakeSocket.instances.find((candidate) => candidate.url.includes('/hubs/settings'))!.open()

    expect(connected).not.toHaveBeenCalled()
  })
})
