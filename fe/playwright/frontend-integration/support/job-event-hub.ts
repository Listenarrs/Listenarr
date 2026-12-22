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
import { expect, type Page, type Response, type WebSocketRoute } from '@playwright/test'

// A SignalR server for a page: the hubs the app connects to answer the handshake of the JSON protocol,
// and a test sends job events down the settings hub (where the server sends them) as invocation frames.
// The app connects straight to the sockets with no negotiate request; only the downloads hub is
// connected first (the settings hub follows once it is open), so both are routed. Opt in per page: a
// spec that does not call this keeps the app's hubs failing to connect, as they do without a server

// A SignalR JSON message ends with the record separator
const RECORD_SEPARATOR = '\x1e'
const INVOCATION_TYPE = 1

export interface JobEventHub {
  // The settings sockets open and accepted now
  connections: () => number
  // The settings sockets this page opened since it was routed (a reconnection makes one more)
  totalConnections: () => number
  // Sends the event, named as the server sends it, to the page's open settings sockets
  push: (eventName: string, event: unknown) => Promise<void>
  // Closes the settings sockets: the app connects again by itself, after its reconnection delay
  drop: () => Promise<void>
}

// Answers the client as a hub does: its handshake with an empty message (the protocol is accepted)
// `onAccepted` runs once the handshake is answered: only then does the client take invocations
function speakSignalR(socket: WebSocketRoute, onAccepted?: () => void) {
  socket.onMessage((message) => {
    for (const frame of String(message).split(RECORD_SEPARATOR).filter(Boolean)) {
      const sent = JSON.parse(frame) as { protocol?: string }
      if (sent.protocol) {
        socket.send(`{}${RECORD_SEPARATOR}`)
        onAccepted?.()
      }
    }
  })
}

export async function routeJobEventHub(page: Page): Promise<JobEventHub> {
  const settingsSockets = new Set<WebSocketRoute>()
  let opened = 0

  await page.routeWebSocket(/\/hubs\/downloads/, speakSignalR)
  await page.routeWebSocket(/\/hubs\/settings/, (socket) => {
    opened++
    socket.onClose(() => settingsSockets.delete(socket))
    // An invocation sent before the handshake is answered is lost: the socket counts once it is accepted
    speakSignalR(socket, () => settingsSockets.add(socket))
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

// The answer to the job event service's list of scans
const isJobEventList = (response: Response) =>
  response.url().endsWith('/api/v1/job-events/queries') &&
  (response.request().postData() ?? '').includes('"query":"list"')

/**
 * Opens the url and returns once the page holds the server's list of scans and its hub is connected, so
 * what the test changes next reaches it as an event. `answeredLists` counts the list requests the server answered. A change made before is part of the list the page reads, and is no news; a
 * list the page reads late (a loaded machine) would hold the test's change as well, and so would an event
 * sent while the hub still connects, told to nobody.
 */
export async function goToAndSync(
  page: Page,
  url: string,
  hub: JobEventHub,
  answeredLists: () => number,
) {
  const asked = answeredLists()
  const lists: Array<Promise<unknown>> = []
  const onResponse = (response: Response) => {
    if (isJobEventList(response)) lists.push(response.finished())
  }
  page.on('response', onResponse)
  await page.goto(url)
  await expect
    .poll(answeredLists, { message: 'the page fetching the scans of the server' })
    .toBeGreaterThan(asked)
  await Promise.all(lists)
  page.off('response', onResponse)
  await expect
    .poll(() => hub.connections(), { message: 'the page connecting its job event hub' })
    .toBeGreaterThan(0)
}
