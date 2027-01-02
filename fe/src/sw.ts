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

/// <reference lib="webworker" />

import { clientsClaim } from 'workbox-core'
import { PrecacheController, PrecacheRoute } from 'workbox-precaching'
import type { PrecacheEntry } from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: PrecacheEntry[] }

const precache = new PrecacheController()
precache.addToCacheList(self.__WB_MANIFEST)
self.addEventListener('install', (event) => {
  void precache.install(event)
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting())
})

self.addEventListener('activate', (event) => {
  // A tab can accept this release (or the last tab can close) while the
  // next worker is already populating the same cache. Only the newest
  // worker knows which chunks can be deleted. Workbox handles waitUntil.
  if (!self.registration.installing && !self.registration.waiting) {
    void precache.activate(event)
  }
})
clientsClaim()

registerRoute(new PrecacheRoute(precache))
registerRoute(
  new NavigationRoute(precache.createHandlerBoundToURL('/index.html'), {
    // Only Vue routes get the app shell. Leave server routes, files and
    // reverse-proxy callbacks alone, including future ones.
    allowlist: [
      /^\/(?:audiobooks(?:\/[^/?]+)?|collection\/[^/?]+\/[^/?]+|add-new|library-import|activity|wanted|calendar|downloads|settings|system|logs|login)\/?(?:\?.*)?$/i,
      /^\/(?:\?.*)?$/,
    ],
  }),
)
