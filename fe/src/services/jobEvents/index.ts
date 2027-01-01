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
import { createHttpJobEventTransport } from '@/services/jobEvents/jobEventTransport'
import { getBrowserId, getSessionId } from '@/services/jobEvents/jobEventIdentity'
import { createJobEventService, type JobEventService } from '@/services/jobEvents/jobEventService'
import {
  createInternalChannel,
  type InternalChannel,
} from '@/services/jobEvents/jobEventInternalChannel'
import { createSignalRJobEventSource } from '@/services/jobEvents/signalrJobEventSource'
import { logger } from '@/utils/logger'

let tabService: JobEventService | null = null

// The one job event service of this tab, made the first time it is asked for
export function getJobEventService(): JobEventService {
  if (tabService) return tabService
  tabService = createJobEventService({
    source: createSignalRJobEventSource(),
    transport: createHttpJobEventTransport(),
    browserId: () => getBrowserId(),
    sessionId: () => getSessionId(),
    isVisible: () => typeof document === 'undefined' || !document.hidden,
    now: () => Date.now(),
    log: logger,
  })
  return tabService
}

let internalChannel: InternalChannel | null = null

// The channel to the browser's other tabs, made the first time it is asked for
export function getInternalChannel(): InternalChannel {
  internalChannel ??= createInternalChannel()
  return internalChannel
}

// For the tests that need a new service
export function resetJobEventServiceForTests() {
  tabService?.stop()
  tabService = null
}
