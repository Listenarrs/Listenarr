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
import { vi } from 'vitest'

// The collaborators the specs of the job log replace (see jobsStoreMocks). A spec imports this before the
// store: the mocks are registered when this module loads
const mocks = vi.hoisted(() => () => import('./jobsStoreMocks'))
vi.mock('@/stores/scanJobs', async () => {
  const { scanJobs } = await mocks()
  return { useScanJobsStore: () => scanJobs }
})
vi.mock('@/services/jobEvents/jobEventIdentity', async () => {
  const { own } = await mocks()
  return { getBrowserId: () => own.browserId, getSessionId: () => own.sessionId }
})
vi.mock('@/services/jobEvents', async () => {
  const { channel } = await mocks()
  return { getInternalChannel: () => channel }
})
vi.mock('@/stores/rootFolders', async () => {
  const { rootFolders } = await mocks()
  return { useRootFoldersStore: () => rootFolders }
})
vi.mock('@/stores/libraryImport', async () => {
  const { libraryImport } = await mocks()
  return { useLibraryImportStore: () => libraryImport }
})
