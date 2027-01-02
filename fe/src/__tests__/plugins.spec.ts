/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { flushPromises } from '@vue/test-utils'
import { plugins, registerPlugin, setPluginRouter } from '@/plugins'
import { loadInstalledPlugins } from '@/plugins/runtime'

const manifestEntry = {
  id: 'demo',
  version: '1.2.0',
  frontend: '/plugins/demo/ui/demo.js',
  styles: ['/plugins/demo/ui/demo.css'],
}

function manifestResponse(entries: unknown[], instance = 'host-a'): Response {
  return Response.json(entries, { headers: { 'X-Listenarr-Instance': instance } })
}

describe('Plugin UI', () => {
  afterEach(() => {
    plugins.value = []
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    document
      .querySelectorAll('[data-plugin-style], [data-plugin-src]')
      .forEach((node) => node.remove())
    for (const key of ['LISTENARR', 'LISTENARR_VUE', 'LISTENARR_PINIA', 'LISTENARR_VUE_ROUTER']) {
      Reflect.deleteProperty(window, key)
    }
  })

  it('resolves from the host root on deep links and only mounts declared local assets once', async () => {
    window.history.replaceState({}, '', '/audiobooks/123')
    const manifest = [
      null,
      { ...manifestEntry, frontend: 'https://other.example/app.js' },
      { ...manifestEntry, frontend: '/plugins/demo/ui/../app.js' },
      { ...manifestEntry, frontend: '/plugins/other/ui/app.js' },
      { ...manifestEntry, styles: ['//other.example/demo.css'] },
      { ...manifestEntry, frontend: '/plugins/demo/ui/demo.js?injected' },
      manifestEntry,
    ]
    const fetch = vi.fn(async () => manifestResponse(manifest))
    vi.stubGlobal('fetch', fetch)
    // Only inspect jsdom elements. No plugin bundle is fetched or executed.
    await loadInstalledPlugins()
    await loadInstalledPlugins()
    expect(fetch).toHaveBeenCalledWith(
      '/plugins/manifest',
      expect.objectContaining({
        credentials: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
      }),
    )
    expect(
      Array.from(document.querySelectorAll('[data-plugin-src]'), (node) =>
        node.getAttribute('src'),
      ),
    ).toEqual(['/plugins/demo/ui/demo.js?v=1.2.0&instance=host-a'])
    expect(
      Array.from(document.querySelectorAll('[data-plugin-style]'), (node) =>
        node.getAttribute('href'),
      ),
    ).toEqual(['/plugins/demo/ui/demo.css?v=1.2.0&instance=host-a'])
    window.history.replaceState({}, '', '/')
  })

  it('requests ordered execution of plugin scripts in manifest order', async () => {
    const second = {
      ...manifestEntry,
      id: 'other',
      frontend: '/plugins/other/ui/app.js',
      styles: [],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => manifestResponse([manifestEntry, second])),
    )

    await loadInstalledPlugins()

    const scripts = Array.from(document.querySelectorAll<HTMLScriptElement>('[data-plugin-src]'))
    expect(scripts.map((script) => [script.getAttribute('src'), script.async])).toEqual([
      ['/plugins/demo/ui/demo.js?v=1.2.0&instance=host-a', false],
      ['/plugins/other/ui/app.js?v=1.2.0&instance=host-a', false],
    ])
  })

  it.each(['', '/listenarr'])(
    'uses the public prefix when the server base is "%s"',
    async (serverBase) => {
      vi.stubEnv('BASE_URL', '/listenarr/')
      const frontend = `${serverBase}/plugins/demo/ui/app.js`
      const styles = [`${serverBase}/plugins/demo/ui/app.css`]
      const fetch = vi.fn(async () =>
        manifestResponse([
          { ...manifestEntry, frontend: '/other/plugins/demo/ui/app.js' },
          { ...manifestEntry, frontend: '/plugins/demo/ui/../app.js' },
          { ...manifestEntry, frontend: '/listenarr/plugins/demo/ui/%2e%2e/app.js' },
          { ...manifestEntry, frontend: '/plugins/other/ui/app.js' },
          { ...manifestEntry, frontend: '//outside.example/plugins/demo/ui/app.js' },
          { ...manifestEntry, frontend, styles },
        ]),
      )
      vi.stubGlobal('fetch', fetch)

      await loadInstalledPlugins()

      expect(fetch).toHaveBeenCalledWith('/listenarr/plugins/manifest', expect.anything())
      expect(
        Array.from(document.querySelectorAll('[data-plugin-src]'), (node) =>
          node.getAttribute('src'),
        ),
      ).toEqual(['/listenarr/plugins/demo/ui/app.js?v=1.2.0&instance=host-a'])
      expect(
        Array.from(document.querySelectorAll('[data-plugin-style]'), (node) =>
          node.getAttribute('href'),
        ),
      ).toEqual(['/listenarr/plugins/demo/ui/app.css?v=1.2.0&instance=host-a'])
    },
  )

  it('does not request unbound assets when the manifest has no instance identifier', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json([manifestEntry])),
    )
    await loadInstalledPlugins()
    expect(document.querySelector('[data-plugin-src], [data-plugin-style]')).toBeNull()
  })

  it.each([
    ['host-a', 0],
    ['host-b', 1],
  ] as const)(
    'rechecks the manifest once for failed assets and reloads only on a changed instance (%s)',
    async (instance, expectedReloads) => {
      const reload = vi.fn()
      vi.stubGlobal('location', { origin: window.location.origin, reload })
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(manifestResponse([manifestEntry]))
        .mockResolvedValueOnce(manifestResponse([manifestEntry], instance))
      vi.stubGlobal('fetch', fetch)
      await loadInstalledPlugins()
      document.querySelector('[data-plugin-src]')!.dispatchEvent(new Event('error'))
      document.querySelector('[data-plugin-style]')!.dispatchEvent(new Event('error'))
      await flushPromises()
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(fetch).toHaveBeenLastCalledWith(
        '/plugins/manifest',
        expect.objectContaining({ cache: 'no-store' }),
      )
      expect(reload).toHaveBeenCalledTimes(expectedReloads)
      expect(document.querySelector('[data-plugin-src], [data-plugin-style]')).toBeNull()
    },
  )

  it('reloads instead of injecting a new release into a page with an active plugin', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { origin: window.location.origin, reload })
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(manifestResponse([manifestEntry]))
      .mockResolvedValueOnce(manifestResponse([{ ...manifestEntry, version: '2.0.0' }], 'host-b'))
    vi.stubGlobal('fetch', fetch)
    await loadInstalledPlugins()
    await loadInstalledPlugins()
    expect(reload).toHaveBeenCalledOnce()
    expect(document.querySelectorAll('[data-plugin-src]')).toHaveLength(1)
    expect(document.querySelector('[data-plugin-src]')?.getAttribute('src')).toContain(
      'v=1.2.0&instance=host-a',
    )
  })

  it('ignores a stale asset failure after the session has ended', async () => {
    const controller = new AbortController()
    const fetch = vi.fn(async () => manifestResponse([manifestEntry]))
    vi.stubGlobal('fetch', fetch)
    await loadInstalledPlugins(controller.signal)
    controller.abort()
    document.querySelector('[data-plugin-src]')!.dispatchEvent(new Event('error'))
    await flushPromises()
    expect(fetch).toHaveBeenCalledOnce()
  })

  it('does not activate a manifest received after session cancellation', async () => {
    const controller = new AbortController()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        controller.abort()
        return manifestResponse([manifestEntry])
      }),
    )
    await loadInstalledPlugins(controller.signal)
    expect(document.querySelector('[data-plugin-src]')).toBeNull()
    expect('LISTENARR' in window).toBe(false)
  })

  it('preserves existing routes, requires authentication, and resolves a pending deep link', async () => {
    const component = { template: '<div />' }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ name: 'settings', path: '/settings', component }],
    })
    setPluginRouter(router)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await router.push('/demo?selected=1')
    warn.mockRestore()
    registerPlugin({
      id: 'demo',
      routes: [
        { name: 'settings', path: '/other', component },
        { name: 'demo', path: '/demo', component, meta: { requiresAuth: false } },
      ],
    })
    registerPlugin({ id: 'DEMO' })

    await vi.waitFor(() => expect(router.currentRoute.value.name).toBe('demo'))
    expect(router.currentRoute.value.meta.requiresAuth).toBe(true)
    expect(router.currentRoute.value.query.selected).toBe('1')
    expect(router.resolve({ name: 'settings' }).path).toBe('/settings')
    expect(plugins.value).toHaveLength(1)
  })

  it('rejects external SDK requests and keeps host diagnostics and redirect policy on valid calls', async () => {
    const fetch = vi.fn(async () => Response.json({ ok: true }))
    vi.stubGlobal('fetch', fetch)
    const { apiService } = await vi.importActual<typeof import('@/services/api')>('@/services/api')
    for (const endpoint of ['https://other.example/app', '//other.example', '/%2e%2e/outside']) {
      await expect(apiService.pluginRequest(endpoint)).rejects.toThrow()
    }
    expect(fetch).not.toHaveBeenCalled()
    await expect(apiService.pluginRequest('/demo/list')).resolves.toEqual({ ok: true })
    expect(fetch).toHaveBeenCalledWith(
      '/api/v1/demo/list',
      expect.objectContaining({
        redirect: 'error',
        credentials: 'include',
      }),
    )
  })
})
