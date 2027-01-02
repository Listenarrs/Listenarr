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

import { registerSW } from 'virtual:pwa-register'

const RELOAD_GRACE_MS = 5000

export function registerAppUpdates(reload = () => window.location.reload()) {
  if (!('serviceWorker' in navigator)) return

  const workers = navigator.serviceWorker
  let controller = workers.controller
  let reloading = false

  // The first install claims this tab without reloading it. A replacement
  // must reload every controlled tab, even if a different tab accepted it.
  function onControllerChange() {
    const next = workers.controller
    if (!next || next === controller || reloading) return
    const replacing = controller !== null
    controller = next
    if (replacing) {
      reloading = true
      reload()
      // A page guard can let the user stay on this page. Resume following
      // updates then, or this tab would miss every later release.
      window.setTimeout(() => {
        reloading = false
        promptForUpdate()
      }, RELOAD_GRACE_MS)
    }
  }
  workers.addEventListener('controllerchange', onControllerChange)

  let registration: ServiceWorkerRegistration | undefined
  let prompted: ServiceWorker | null = null

  function promptForUpdate() {
    const waiting = registration?.waiting
    // If another install is already underway, its statechange will offer
    // the newest complete release (or the previous one if the install fails).
    if (
      !waiting ||
      !registration?.active ||
      registration.installing ||
      waiting === prompted ||
      reloading
    )
      return
    prompted = waiting
    if (
      window.confirm(
        'A Listenarr update is ready. Save your edits in all open Listenarr tabs before continuing. Reload all tabs now?',
      ) &&
      registration.waiting === waiting
    ) {
      void activate(true)
    }
  }

  // Workbox can classify later releases as external and stop observing
  // updatefound. Keep following the registration after a decline or failure.
  function followInstall() {
    registration?.installing?.addEventListener('statechange', promptForUpdate)
    promptForUpdate()
  }

  const activate = registerSW({
    onNeedRefresh: promptForUpdate,
    onNeedReload: onControllerChange,
    onRegisteredSW(_url, current) {
      registration = current
      // A hard reload bypasses the active worker. Its replacement still
      // needs to refresh this tab when it takes control.
      controller ??= current?.active ?? null
      registration?.addEventListener('updatefound', followInstall)
      followInstall()
    },
  })
}
