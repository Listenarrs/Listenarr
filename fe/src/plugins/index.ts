/*
 * Listenarr - Audiobook Management System
 * Copyright (C) 2024-2026 Listenarr Contributors
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 */
import { shallowRef, type Component } from 'vue'
import type { RouteRecordRaw, Router } from 'vue-router'
import { API_BASE_PATH } from '@/services/apiBase'

/**
 * A frontend plugin contributes an optional always-mounted root component (e.g. a floating
 * player bar) and/or routes. Plugins are loaded at runtime (see runtime.ts) from packages
 * dropped into the host's plugins/ folder — no rebuild required.
 */
export interface PluginNavItem {
  label: string
  to: string
  icon?: Component
}

export interface ListenarrPlugin {
  id: string
  root?: Component
  routes?: RouteRecordRaw[]
  /** Sidebar entries contributed by the plugin. */
  nav?: PluginNavItem[]
}

/** Reactive registry; App.vue renders each plugin's root, router gets each plugin's routes. */
export const plugins = shallowRef<ListenarrPlugin[]>([])

let router: Router | null = null

/** Called once by the app after the router is created, so runtime registrations can add routes. */
export function setPluginRouter(r: Router): void {
  router = r
}

/** Resolve from the host base, independent of the current client-side route. */
export function pluginBasePath(): string {
  const apiPrefix = API_BASE_PATH.replace(/\/api(?:\/v\d+(?:\.\d+)?)?$/i, '')
  const base = new URL(apiPrefix || import.meta.env.BASE_URL, window.location.origin).pathname
  return `${base.replace(/^\/+/, '/').replace(/\/+$/, '')}/plugins/`
}

function protectedRoute(route: RouteRecordRaw, target: Router): RouteRecordRaw | null {
  // Vue Router replaces an existing named route when another uses its name.
  if (route.name != null && target.hasRoute(route.name)) return null
  if (target.getRoutes().some((existing) => existing.path === route.path)) return null
  const children = route.children?.map((child) => protectedRoute(child, target))
  if (children?.some((child) => child == null)) return null
  return {
    ...route,
    ...(children ? { children } : {}),
    meta: { ...route.meta, requiresAuth: true },
  } as RouteRecordRaw
}

/** Register each plugin once and resolve a direct link opened before registration. */
export function registerPlugin(plugin: ListenarrPlugin): void {
  if (
    !plugin?.id ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(plugin.id) ||
    plugins.value.some((p) => p.id.toLowerCase() === plugin.id.toLowerCase())
  ) {
    return
  }

  if (router && plugin.routes) {
    for (const route of plugin.routes) {
      const record = protectedRoute(route, router)
      if (record) router.addRoute(record)
    }
    const { matched, fullPath } = router.currentRoute.value
    if (!matched.length && router.resolve(fullPath).matched.length) {
      void router.replace(fullPath).catch(() => undefined)
    }
  }
  plugins.value = [...plugins.value, plugin]
}
