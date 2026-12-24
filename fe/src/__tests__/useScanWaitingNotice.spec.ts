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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, reactive } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { useToast } from '@/services/toastService'
import type { LibraryImportScanTask } from '@/stores/libraryImport'

const libraryImportStore = reactive({
  scanTask: null as LibraryImportScanTask | null,
  waitingAnsweredFor: null as string | null,
})
vi.mock('@/stores/libraryImport', () => ({ useLibraryImportStore: () => libraryImportStore }))

import { useScanWaitingNotice } from '@/composables/useScanWaitingNotice'

const waitingScan = (extra: Partial<LibraryImportScanTask> = {}): LibraryImportScanTask => ({
  jobExternalId: 'job-1',
  rootFolderId: 7,
  folderName: 'Audiobooks A',
  status: 'queued',
  startedAt: '2026-10-21T10:40:00Z',
  finishedAt: null,
  error: null,
  itemCount: null,
  waitingForUser: {
    reason: 'queued',
    blockedBy: { rootFolderPath: '/srv/other', startedAt: '2026-10-21T10:30:00Z' },
  },
  ...extra,
})

const toasts = () => useToast().toasts

describe('the toast of a Library Import scan that waits for the user', () => {
  let wrapper: VueWrapper | undefined

  beforeEach(() => {
    libraryImportStore.scanTask = null
    libraryImportStore.waitingAnsweredFor = null
    toasts().splice(0)
    sessionStorage.clear()
  })
  afterEach(() => {
    wrapper?.unmount()
    wrapper = undefined
  })

  async function mountApp(startAt = '/jobs') {
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/jobs', name: 'jobs', component: { template: '<div />' } },
        { path: '/library-import', name: 'library-import', component: { template: '<div />' } },
      ],
    })
    await router.push(startAt)
    await router.isReady()
    wrapper = mount(
      defineComponent({
        setup() {
          useScanWaitingNotice()
          return () => null
        },
      }),
      { global: { plugins: [router] } },
    )
    await flushPromises()
    return router
  }

  it('says a scan needs attention, with a link to its folder, when this tab got the answer elsewhere than Library Import', async () => {
    await mountApp('/jobs')

    libraryImportStore.scanTask = waitingScan()
    libraryImportStore.waitingAnsweredFor = 'job-1'
    await flushPromises()

    expect(toasts()).toHaveLength(1)
    expect(toasts()[0]).toMatchObject({
      message: 'A Library Import scan needs your attention',
      link: { to: { name: 'library-import', query: { rootFolder: '7' } } },
    })
  })

  it('says nothing of a scan it already told before this tab was reloaded, and remembers what it told', async () => {
    await mountApp('/jobs')
    libraryImportStore.scanTask = waitingScan()
    libraryImportStore.waitingAnsweredFor = 'job-1'
    await flushPromises()
    expect(toasts()).toHaveLength(1)
    expect(JSON.parse(sessionStorage.getItem('listenarr.scanWaitingNotice.notified')!)).toEqual([
      'job-1',
    ])

    // The tab reloads: its session is the same, so it is still the one that started the scan
    wrapper?.unmount()
    toasts().splice(0)
    libraryImportStore.scanTask = null
    libraryImportStore.waitingAnsweredFor = null
    await mountApp('/jobs')
    libraryImportStore.scanTask = waitingScan()
    libraryImportStore.waitingAnsweredFor = 'job-1'
    await flushPromises()

    expect(toasts()).toHaveLength(0)
  })

  it('leaves the modal of Library Import to say it, with no toast', async () => {
    await mountApp('/library-import')

    libraryImportStore.scanTask = waitingScan()
    libraryImportStore.waitingAnsweredFor = 'job-1'
    await flushPromises()

    expect(toasts()).toHaveLength(0)
  })

  it('says nothing in a tab that did not get the answer', async () => {
    await mountApp('/jobs')

    libraryImportStore.scanTask = waitingScan()
    await flushPromises()

    expect(toasts()).toHaveLength(0)
  })

  it('says nothing once the user decided', async () => {
    await mountApp('/jobs')
    libraryImportStore.waitingAnsweredFor = 'job-1'

    libraryImportStore.scanTask = waitingScan({ waitingForUser: undefined })
    await flushPromises()

    expect(toasts()).toHaveLength(0)
  })

  it('says it when the user leaves Library Import with the scan still waiting, once for the scan', async () => {
    const router = await mountApp('/library-import')
    libraryImportStore.scanTask = waitingScan()
    libraryImportStore.waitingAnsweredFor = 'job-1'

    await router.push('/jobs')
    await router.push('/library-import')
    await router.push('/jobs')
    await flushPromises()

    expect(toasts()).toHaveLength(1)
  })

  it('closes its toast once the scan no longer waits: the user decided in this tab or another, or it ended', async () => {
    await mountApp('/jobs')
    libraryImportStore.scanTask = waitingScan()
    libraryImportStore.waitingAnsweredFor = 'job-1'
    await flushPromises()
    expect(toasts()).toHaveLength(1)

    libraryImportStore.scanTask = waitingScan({ waitingForUser: undefined })
    await flushPromises()

    expect(toasts()).toHaveLength(0)
  })

  // Library Import reached from the nav: the scan still waits there, so the toast stays, until the
  // modal's answer ends the wait
  it('closes its toast when the user answers on Library Import, reached from the nav', async () => {
    const router = await mountApp('/jobs')
    libraryImportStore.scanTask = waitingScan()
    libraryImportStore.waitingAnsweredFor = 'job-1'
    await flushPromises()
    await router.push('/library-import')
    await flushPromises()
    expect(toasts()).toHaveLength(1)

    libraryImportStore.scanTask = waitingScan({ waitingForUser: undefined })
    await flushPromises()

    expect(toasts()).toHaveLength(0)
  })

  it('says it again for the next scan that waits', async () => {
    await mountApp('/jobs')
    libraryImportStore.scanTask = waitingScan()
    libraryImportStore.waitingAnsweredFor = 'job-1'
    await flushPromises()

    libraryImportStore.scanTask = waitingScan({ jobExternalId: 'job-2' })
    libraryImportStore.waitingAnsweredFor = 'job-2'
    await flushPromises()

    expect(toasts()).toHaveLength(2)
  })
})
