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
import { signalRService } from '@/services/signalr'
import type { JobEventSource } from '@/services/jobEvents/jobEventTypes'

// The app's event source: the job events the settings hub sends, and the state of that connection
export function createSignalRJobEventSource(
  service: typeof signalRService = signalRService,
): JobEventSource {
  return {
    onEvent: (listener) => service.onJobEvent(listener),
    onConnected: (listener) => service.onJobEventsConnected(listener),
    onDisconnected: (listener) => service.onJobEventsDisconnected(listener),
  }
}
