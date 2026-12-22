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
import { reactive } from 'vue'
import { vi } from 'vitest'

// The route and router of the Library Import page's specs: what they mock vue-router with. Apart from the
// page's own support module, which imports the page, and so the router: a mock that imports its own
// importer never resolves

export const routeQuery = { value: {} as Record<string, string> }
export const routerReplace = vi.fn()
export const routerPush = vi.fn()
// The route of the page, reactive like vue-router's: a test changes it to navigate while the page
// stays mounted (the same route with another query reuses the page)
export const routeState = {
  route: null as null | { name: string; query: Record<string, string | undefined> },
}
export const routerModule = {
  // One route per mounted page: the pages earlier tests left mounted keep their own
  useRoute: () => {
    routeState.route = reactive({ name: 'library-import', query: routeQuery.value })
    return routeState.route
  },
  useRouter: () => ({ replace: routerReplace, push: routerPush }),
}
