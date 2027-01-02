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

import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerSW } from 'virtual:pwa-register'
import { registerAppUpdates } from '../services/appUpdates'

vi.mock('virtual:pwa-register', () => ({ registerSW: vi.fn() }))

function start(controlled = true) {
  const active = controlled ? new EventTarget() : null
  const workers = Object.assign(new EventTarget(), { controller: active })
  vi.stubGlobal('navigator', { serviceWorker: workers })
  const registration = Object.assign(new EventTarget(), {
    active,
    installing: null as EventTarget | null,
    waiting: null as EventTarget | null,
  })
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  const activate = vi.fn().mockResolvedValue(undefined)
  const reload = vi.fn()
  vi.mocked(registerSW).mockReturnValue(activate)
  registerAppUpdates(reload)
  const options = vi.mocked(registerSW).mock.calls[0]?.[0]
  const registered = () =>
    options?.onRegisteredSW?.('/sw.js', registration as unknown as ServiceWorkerRegistration)
  function install() {
    registration.installing = new EventTarget()
    registration.dispatchEvent(new Event('updatefound'))
    return registration.installing
  }
  function control() {
    workers.controller = registration.active = new EventTarget()
    workers.dispatchEvent(new Event('controllerchange'))
  }
  return { activate, confirm, reload, registration, options, registered, install, control }
}

describe('service worker updates', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('does nothing on a browser without service workers', () => {
    vi.stubGlobal('navigator', {})
    registerAppUpdates()
    expect(registerSW).not.toHaveBeenCalled()
  })

  it.each([false, true])('only activates a waiting update on confirmation (%s)', (accept) => {
    const app = start()
    app.confirm.mockReturnValue(accept)
    app.registration.waiting = new EventTarget()
    app.registered()
    app.options?.onNeedRefresh?.()
    app.options?.onNeedRefresh?.()

    expect(app.confirm).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/save.*all open Listenarr tabs/i),
    )
    expect(app.activate.mock.calls).toEqual(accept ? [[true]] : [])
    expect(app.reload).not.toHaveBeenCalled()
  })

  it('does not activate a different worker if the waiting update changed during confirmation', () => {
    const app = start()
    app.registration.waiting = new EventTarget()
    app.confirm.mockImplementation(() => {
      app.registration.waiting = new EventTarget()
      return true
    })
    app.registered()
    expect(app.activate).not.toHaveBeenCalled()
  })

  it('keeps following later installations after a failure and a declined update', () => {
    const app = start()
    app.registered()
    const failed = app.install()
    app.registration.installing = null
    failed.dispatchEvent(new Event('statechange'))
    expect(app.confirm).not.toHaveBeenCalled()
    const first = app.install()
    app.registration.installing = null
    app.registration.waiting = first
    first.dispatchEvent(new Event('statechange'))
    app.options?.onNeedRefresh?.()
    expect(app.confirm).toHaveBeenCalledTimes(1)
    expect(app.activate).not.toHaveBeenCalled()

    app.confirm.mockReturnValue(true)
    const second = app.install()
    app.registration.installing = null
    app.registration.waiting = second
    second.dispatchEvent(new Event('statechange'))
    expect(app.confirm).toHaveBeenCalledTimes(2)
    expect(app.activate).toHaveBeenCalledExactlyOnceWith(true)
  })

  it.each([true, false])(
    'offers one complete release after overlapping installs (success=%s)',
    (success) => {
      const app = start()
      app.confirm.mockReturnValue(true)
      const previous = new EventTarget()
      app.registration.waiting = previous
      const incoming = app.install()
      app.registered()
      app.options?.onNeedRefresh?.()
      expect(app.confirm).not.toHaveBeenCalled()

      app.registration.installing = null
      app.registration.waiting = success ? incoming : previous
      incoming.dispatchEvent(new Event('statechange'))
      expect(app.confirm).toHaveBeenCalledTimes(1)
      expect(app.activate).toHaveBeenCalledExactlyOnceWith(true)
    },
  )

  it('reloads a hard-refreshed tab when its active worker is replaced', () => {
    const app = start(false)
    app.registration.active = new EventTarget()
    app.registration.waiting = new EventTarget()
    app.confirm.mockReturnValue(true)
    app.registered()
    expect(app.activate).toHaveBeenCalledExactlyOnceWith(true)
    expect(app.reload).not.toHaveBeenCalled()

    app.control()
    app.options?.onNeedReload?.()
    expect(app.reload).toHaveBeenCalledTimes(1)
  })

  it('claims first-visit tabs quietly and reloads once when another tab accepts an update', () => {
    const app = start(false)
    app.registered()
    app.control()
    expect(app.reload).not.toHaveBeenCalled()
    expect(app.confirm).not.toHaveBeenCalled()

    app.control()
    app.options?.onNeedReload?.()
    expect(app.reload).toHaveBeenCalledTimes(1)
  })

  it('follows later releases after the user cancels an update reload', () => {
    vi.useFakeTimers()
    const app = start()
    app.registered()
    app.control()
    expect(app.reload).toHaveBeenCalledTimes(1)

    // A release that arrives while the reload is pending waits its turn.
    app.registration.waiting = new EventTarget()
    app.options?.onNeedRefresh?.()
    expect(app.confirm).not.toHaveBeenCalled()

    vi.runAllTimers()
    expect(app.confirm).toHaveBeenCalledTimes(1)

    app.registration.waiting = null
    app.control()
    expect(app.reload).toHaveBeenCalledTimes(2)
  })
})
