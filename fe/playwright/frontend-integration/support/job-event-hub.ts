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
import type { Page, WebSocketRoute } from '@playwright/test'

// A SignalR server for a page: the hubs the app connects to answer the handshake of the JSON protocol,
// and a test sends job events down the settings hub (where the server sends them) as invocation frames.
// The app connects straight to the sockets with no negotiate request; only the downloads hub is
// connected first (the settings hub follows once it is open), so both are routed. Opt in per page: a
// spec that does not call this keeps the app's hubs failing to connect, as they do without a server

// A SignalR JSON message ends with the record separator
const RECORD_SEPARATOR = '\x1e'
const INVOCATION_TYPE = 1

export interface JobEventHub {
  // The settings sockets open now
  connections: () => number
  // The settings sockets this page opened since it was routed (a reconnection makes one more)
  totalConnections: () => number
  // Sends the event, named as the server sends it, to the page's open settings sockets
  push: (eventName: string, event: unknown) => Promise<void>
  // Closes the settings sockets: the app connects again by itself, after its reconnection delay
  drop: () => Promise<void>
}

// Answers the client as a hub does: its handshake with an empty message (the protocol is accepted)
function speakSignalR(socket: WebSocketRoute) {
  socket.onMessage((message) => {
    for (const frame of String(message).split(RECORD_SEPARATOR).filter(Boolean)) {
      const sent = JSON.parse(frame) as { protocol?: string }
      if (sent.protocol) socket.send(`{}${RECORD_SEPARATOR}`)
    }
  })
}

export async function routeJobEventHub(page: Page): Promise<JobEventHub> {
  const settingsSockets = new Set<WebSocketRoute>()
  let opened = 0

  await page.routeWebSocket(/\/hubs\/downloads/, speakSignalR)
  await page.routeWebSocket(/\/hubs\/settings/, (socket) => {
    opened++
    settingsSockets.add(socket)
    socket.onClose(() => settingsSockets.delete(socket))
    speakSignalR(socket)
  })

  return {
    connections: () => settingsSockets.size,
    totalConnections: () => opened,
    push: async (eventName, event) => {
      const invocation = JSON.stringify({
        type: INVOCATION_TYPE,
        target: eventName,
        arguments: [event],
      })
      for (const socket of settingsSockets) socket.send(`${invocation}${RECORD_SEPARATOR}`)
    },
    drop: async () => {
      for (const socket of [...settingsSockets]) await socket.close()
    },
  }
}
