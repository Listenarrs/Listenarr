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
import type { UnmatchedScanJobChangedPayload } from '@/services/signalr'

// The page-wide mock of the service is for the other specs: this one reads the real one
const { signalRService } =
  await vi.importActual<typeof import('@/services/signalr')>('@/services/signalr')

// What the hub sends for an invocation: a JSON message ended by the record separator
const hubSends = (target: string, payload: unknown) =>
  JSON.stringify({ type: 1, target, arguments: [payload] }) + '\x1e'
const receive = (data: string) =>
  (signalRService as unknown as { handleMessage(data: string): void }).handleMessage(data)

describe('the SignalR event of a scan job that changed on the server', () => {
  it('tells its subscribers which job was replaced, and by which', () => {
    const heard = vi.fn<(payload: UnmatchedScanJobChangedPayload) => void>()
    const unsubscribe = signalRService.onUnmatchedScanJobChanged(heard)

    receive(
      hubSends('UnmatchedScanJobChanged', {
        jobExternalId: 'job-a',
        status: 'Replaced',
        replacedBy: 'job-b',
      }),
    )

    expect(heard).toHaveBeenCalledExactlyOnceWith({
      jobExternalId: 'job-a',
      status: 'Replaced',
      replacedBy: 'job-b',
    })
    unsubscribe()
  })

  it('stops telling a subscriber that unsubscribed', () => {
    const heard = vi.fn()
    signalRService.onUnmatchedScanJobChanged(heard)()

    receive(hubSends('UnmatchedScanJobChanged', { jobExternalId: 'job-a', status: 'Expired' }))

    expect(heard).not.toHaveBeenCalled()
  })
})
