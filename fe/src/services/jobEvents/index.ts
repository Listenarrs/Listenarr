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
import { createSignalRJobEventSource } from '@/services/jobEvents/signalrJobEventSource'
import type { JobEventSource } from '@/services/jobEvents/jobEventTypes'
import { logger } from '@/utils/logger'

// The test seam: the frontend-integration tests have no SignalR, so they put a stub source here
// (createStubJobEventSource) before the app starts, and push the events through it
declare global {
  interface Window {
    __listenarrJobEventSource?: JobEventSource
  }
}

let tabService: JobEventService | null = null

// The one job event service of this tab, made the first time it is asked for
export function getJobEventService(): JobEventService {
  if (tabService) return tabService
  tabService = createJobEventService({
    source: window.__listenarrJobEventSource ?? createSignalRJobEventSource(),
    transport: createHttpJobEventTransport(),
    browserId: () => getBrowserId(),
    sessionId: () => getSessionId(),
    isVisible: () => typeof document === 'undefined' || !document.hidden,
    now: () => Date.now(),
    log: logger,
  })
  return tabService
}

// For the tests that need a new service
export function resetJobEventServiceForTests() {
  tabService?.stop()
  tabService = null
}
