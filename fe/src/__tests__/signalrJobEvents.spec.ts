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

// The page-wide mock of the service is for the other specs: this one reads the real one
const { signalRService } =
  await vi.importActual<typeof import('@/services/signalr')>('@/services/signalr')

const hubSends = (target: string, payload: unknown) =>
  JSON.stringify({ type: 1, target, arguments: [payload] }) + '\x1e'
const receive = (data: string) =>
  (signalRService as unknown as { handleMessage(data: string): void }).handleMessage(data)

describe('the SignalR job events', () => {
  it.each(['UnmatchedScanJobChanged', 'UnmatchedScanComplete', 'JobEventsOverflow'])(
    'hands the job event service the %s envelope, named as the server sent it',
    (eventName) => {
      const heard = vi.fn()
      const stop = signalRService.onJobEvent(heard)
      const event = { jobType: 'UnmatchedScan', eventId: '1-0', payload: {} }

      receive(hubSends(eventName, event))

      expect(heard).toHaveBeenCalledExactlyOnceWith(eventName, event)
      stop()
    },
  )

  it('stops once the listener is removed', () => {
    const heard = vi.fn()
    signalRService.onJobEvent(heard)()

    receive(hubSends('UnmatchedScanJobChanged', { eventId: '1-0' }))

    expect(heard).not.toHaveBeenCalled()
  })
})
