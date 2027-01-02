/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * Runtime plugin loader. Exposes the host SDK on window.LISTENARR (the stable contract a
 * plugin builds against), fetches the installed-plugin manifest, and injects each plugin's
 * prebuilt bundle. Plugins self-register via window.LISTENARR.registerPlugin.
 */
import * as Vue from 'vue'
import * as VueRouter from 'vue-router'
import * as Pinia from 'pinia'
import { registerPlugin, pluginBasePath } from './index'
import { apiService } from '@/services/api'
import { buildApiPath } from '@/services/apiBase'
import { useLibraryStore } from '@/stores/library'
import { useProtectedImages } from '@/composables/useProtectedImages'
import { getPlaceholderUrl } from '@/utils/placeholder'

/**
 * Install the host SDK as window globals. Plugin bundles externalize vue/vue-router/pinia to
 * the LISTENARR_* globals (one shared framework instance) and read host services + the
 * register hook from window.LISTENARR.
 */
export function installPluginSdk(): void {
  const w = window as unknown as Record<string, unknown>
  w.LISTENARR_VUE = Vue
  w.LISTENARR_VUE_ROUTER = VueRouter
  w.LISTENARR_PINIA = Pinia
  w.LISTENARR = {
    version: '1.0',
    registerPlugin,
    // Curated host services a plugin may use, so it never bundles a second copy.
    api: {
      request: <T>(endpoint: string, options?: RequestInit) =>
        apiService.pluginRequest<T>(endpoint, options),
      buildApiPath,
      ensureAntiforgery: () => apiService.ensureAntiforgeryForCurrentAuth(),
    },
    stores: { useLibraryStore },
    ui: { useProtectedImages, getPlaceholderUrl },
  }
}

function injectStyle(href: string, onFailure: () => void): void {
  if (
    Array.from(document.querySelectorAll('link')).some((link) => link.dataset.pluginStyle === href)
  )
    return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = href
  link.dataset.pluginStyle = href
  link.onerror = () => {
    link.remove()
    onFailure()
  }
  document.head.appendChild(link)
}

function injectScript(src: string, onFailure: () => void): void {
  if (Array.from(document.scripts).some((script) => script.dataset.pluginSrc === src)) return
  const script = document.createElement('script')
  // Classic scripts can download in parallel and still register navigation in manifest order.
  script.async = false
  script.src = src
  script.dataset.pluginSrc = src
  script.onerror = () => {
    script.remove()
    onFailure()
  }
  document.body.appendChild(script)
}

function assetPath(path: unknown, base: string, id: string, extension: string): string | null {
  if (typeof path !== 'string' || !path.toLowerCase().endsWith(extension)) return null

  // A proxy may strip the public prefix before ASP.NET sees the request. Accept only the
  // host's two exact forms, then serve both under the same public base as the manifest.
  const directory = `${id}/ui/`
  const prefix = path.startsWith(base + directory) ? base : '/plugins/'
  if (!path.startsWith(prefix + directory)) return null
  const name = path.slice(prefix.length + directory.length)
  if (!name.split('/').every((part) => /^[a-z0-9_-][a-z0-9_.-]*$/i.test(part))) return null
  return base + directory + name
}

let activeInstance: string | undefined

function fetchManifest(base: string, signal?: AbortSignal): Promise<Response> {
  return fetch(`${base}manifest`, {
    credentials: 'same-origin',
    cache: 'no-store',
    redirect: 'error',
    signal,
  })
}

/** Load only same-origin, declared assets under the matching plugin's UI directory. */
export async function loadInstalledPlugins(signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return
  const base = pluginBasePath()
  const response = await fetchManifest(base, signal)
  const instance = response.headers.get('X-Listenarr-Instance')
  if (!response.ok || !instance || signal?.aborted) return
  const manifest: unknown = await response.json()
  if (!Array.isArray(manifest) || signal?.aborted) return
  if (activeInstance && activeInstance !== instance) {
    window.location.reload()
    return
  }
  if (!manifest.length) return

  // Script and link errors do not expose HTTP status. Recheck the manifest and reload
  // the whole page only when the host changed, since installed scripts cannot be unloaded.
  let checking = false
  const onFailure = () => {
    if (checking || signal?.aborted) return
    checking = true
    void fetchManifest(base, signal)
      .then((latest) => {
        const current = latest.headers.get('X-Listenarr-Instance')
        if (!signal?.aborted && latest.ok && current && current !== instance)
          window.location.reload()
      })
      .catch(() => {
        /* The host may still be restarting. */
      })
      .finally(() => {
        checking = false
      })
  }

  activeInstance = instance
  installPluginSdk()
  for (const entry of manifest) {
    if (
      !entry ||
      typeof entry.id !== 'string' ||
      !/^[a-z0-9_-]{1,64}$/i.test(entry.id) ||
      typeof entry.version !== 'string' ||
      !Array.isArray(entry.styles)
    )
      continue
    const frontend = assetPath(entry.frontend, base, entry.id, '.js')
    if (entry.frontend != null && !frontend) continue
    const styles = (entry.styles as unknown[]).map((style) =>
      assetPath(style, base, entry.id, '.css'),
    )
    if (!styles.every((style) => style !== null)) continue
    const query = `?v=${encodeURIComponent(entry.version)}&instance=${encodeURIComponent(instance)}`
    for (const style of styles) injectStyle(style + query, onFailure)
    if (frontend) injectScript(frontend + query, onFailure)
  }
}
