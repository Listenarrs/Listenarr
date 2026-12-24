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
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'

vi.mock('vue-router', async () => (await import('./support/libraryImportViewRoute')).routerModule)
vi.mock('@/stores/scanJobs', async () => (await import('./support/scanJobsFake')).scanJobsModule)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/scanJobsFake')).identityModule,
)

import { clearScans, setScanTask } from './support/scanJobsFake'
import { mountView, task } from './support/libraryImportViewScan'
import { routeQuery } from './support/libraryImportViewRoute'

describe('LibraryImportView opened from "Scan for unmatched files"', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearScans()
    sessionStorage.clear()
    // The scans every tab of the browser shares
    localStorage.clear()
  })
  describe('Cancel Scan', () => {
    const cancelButton = (wrapper: ReturnType<typeof mountView>['wrapper']) =>
      wrapper.get('[data-testid="cancel-scan-button"]')
    const joinedModal = (wrapper: ReturnType<typeof mountView>['wrapper']) =>
      wrapper.find('[data-testid="cancel-joined-modal"]')

    // Started from another browser: canceling it stops it there too, so the page asks first
    it('asks first before canceling a scan started from another browser', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      await wrapper.get('select.folder-select').setValue(2)
      setScanTask({ ...task(2), joined: true })
      await flushPromises()

      await cancelButton(wrapper).trigger('click')
      await flushPromises()
      expect(joinedModal(wrapper).text()).toContain('started from another browser')
      expect(store.cancelScan).not.toHaveBeenCalled()

      await joinedModal(wrapper).get('.cancel-button').trigger('click')
      await flushPromises()
      expect(joinedModal(wrapper).exists()).toBe(false)
      expect(store.cancelScan).not.toHaveBeenCalled()

      await cancelButton(wrapper).trigger('click')
      await flushPromises()
      await joinedModal(wrapper).get('.btn-danger').trigger('click')
      await flushPromises()
      expect(store.cancelScan).toHaveBeenCalledExactlyOnceWith('job-2')
    })

    // Another tab made another joined scan current while the question was open: the question was
    // about the first one, it goes, and nothing is canceled
    it('closes the question when another scan replaces the one it asks about', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      await wrapper.get('select.folder-select').setValue(2)
      setScanTask({ ...task(2), joined: true })
      await flushPromises()
      await cancelButton(wrapper).trigger('click')
      await flushPromises()

      setScanTask({ ...task(2), jobExternalId: 'another-scan', joined: true })
      await flushPromises()

      expect(joinedModal(wrapper).exists()).toBe(false)
      expect(store.cancelScan).not.toHaveBeenCalled()
    })

    // The scan ended while the user read the question (the other browser canceled it, or it
    // finished): nothing left to cancel, the question goes
    it('closes the question when the joined scan ends meanwhile', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      await wrapper.get('select.folder-select').setValue(2)
      setScanTask({ ...task(2), joined: true })
      await flushPromises()
      await cancelButton(wrapper).trigger('click')
      await flushPromises()

      setScanTask({ ...task(2, 'done'), joined: true })
      await flushPromises()

      expect(joinedModal(wrapper).exists()).toBe(false)
      expect(store.cancelScan).not.toHaveBeenCalled()
    })

    it('is offered but disabled when no scan runs', async () => {
      routeQuery.value = {}
      const { wrapper } = mountView()
      await flushPromises()

      expect(cancelButton(wrapper).text()).toBe('Cancel Scan')
      expect(cancelButton(wrapper).attributes('disabled')).toBeDefined()
    })

    it('is enabled only on the folder being scanned, and cancels its scan', async () => {
      routeQuery.value = {}
      const { wrapper, store } = mountView()
      await flushPromises()
      setScanTask(task(3))
      await flushPromises()
      expect(cancelButton(wrapper).attributes('disabled')).toBeDefined()

      await wrapper.get('select.folder-select').setValue(3)
      await flushPromises()
      expect(cancelButton(wrapper).attributes('disabled')).toBeUndefined()
      expect(cancelButton(wrapper).classes()).toContain('btn-danger')

      await cancelButton(wrapper).trigger('click')
      expect(store.cancelScan).toHaveBeenCalledWith('job-3')
    })

    it('is disabled again once the scan has finished', async () => {
      routeQuery.value = {}
      const { wrapper } = mountView()
      await flushPromises()
      setScanTask(task(2))
      await flushPromises()
      expect(cancelButton(wrapper).attributes('disabled')).toBeUndefined()

      setScanTask(task(2, 'done'))
      await flushPromises()

      expect(cancelButton(wrapper).attributes('disabled')).toBeDefined()
    })
  })
})
