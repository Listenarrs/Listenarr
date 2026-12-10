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
import { mount } from '@vue/test-utils'
import { setActivePinia, createPinia } from 'pinia'
import { describe, it, beforeEach, expect, vi } from 'vitest'
import { signalRService } from '@/services/signalr'
import AudiobookDetailView from '@/views/library/AudiobookDetailView.vue'
import { useLibraryStore } from '@/stores/library'
import type { Audiobook } from '@/types'

// A book's folder scan says how it ended in a toast
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}))
vi.mock('@/services/toastService', () => ({ useToast: () => toast }))

// Mock useRoute to provide params for the detail view
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { id: '1' } }),
  useRouter: () => ({ push: vi.fn() }),
  // Repair Books asks before the page is left while it repairs
  onBeforeRouteLeave: vi.fn(),
}))

describe('AudiobookDetailView SignalR integration', () => {
  let pinia: ReturnType<typeof createPinia>

  beforeEach(() => {
    pinia = createPinia()
    setActivePinia(pinia)
    vi.clearAllMocks()
  })

  it('updates displayed base path and files when an AudiobookUpdate arrives', async () => {
    // Capture registered callbacks
    const callbacks: Array<(a: Audiobook) => void> = []
    const spy = vi
      .spyOn(signalRService, 'onAudiobookUpdate')
      .mockImplementation((cb?: (...args: unknown[]) => void) => {
        if (cb) callbacks.push(cb as (a: Audiobook) => void)
        return () => {}
      })

    // Ensure other signalR callbacks used by the component exist to avoid runtime errors
    ;(signalRService as unknown).onScanJobUpdate = (cb?: (...args: unknown[]) => void) => {
      void cb
      return () => {}
    }

    // Seed the library store with an initial audiobook
    const store = useLibraryStore()
    store.audiobooks = [
      {
        id: 1,
        title: 'Initial Title',
        basePath: '/old/path',
        files: [{ id: 10, path: '/old/path/oldfile.m4b', format: 'm4b', durationSeconds: 100 }],
      },
    ] as Audiobook[]

    // Mount the component
    const wrapper = mount(AudiobookDetailView, {
      global: { plugins: [pinia] },
    })

    // Allow loadAudiobook to finish
    await new Promise((r) => setTimeout(r, 10))
    await wrapper.vm.$nextTick()

    // Assert initial values present in DOM (details tab)
    expect(wrapper.find('.file-path').text()).toContain('/old/path')

    // Switch to Files tab to check file list
    const fileTab = wrapper.findAll('.tab').find((t) => t.text().includes('Files'))
    expect(fileTab).toBeDefined()
    await fileTab!.trigger('click')
    await wrapper.vm.$nextTick()

    expect(wrapper.findAll('.file-name').some((n) => n.text().includes('oldfile.m4b'))).toBe(true)

    // Simulate server pushing an update with new basePath and files
    const serverDto: Partial<Audiobook> = {
      id: 1,
      title: 'Updated Title',
      basePath: '/new/path',
      files: [{ id: 11, path: '/new/path/newfile.m4b', format: 'm4b', durationSeconds: 200 }],
    }

    // Ensure callback was registered and invoke it
    expect(callbacks.length).toBeGreaterThan(0)

    // Ensure other signalR callbacks used by the component exist to avoid runtime errors
    ;(signalRService as unknown).onScanJobUpdate = (cb?: (...args: unknown[]) => void) => {
      void cb
      return () => {}
    }

    callbacks[0](serverDto as Audiobook)

    // Wait for merge and DOM update
    await new Promise((r) => setTimeout(r, 10))
    await wrapper.vm.$nextTick()

    // Assert DOM updated
    expect(wrapper.find('.file-path').text()).toContain('/new/path')
    const fileNames = wrapper.findAll('.file-name').map((n) => n.text())
    expect(fileNames.some((n) => n.includes('newfile.m4b'))).toBe(true)
    expect(fileNames.some((n) => n.includes('oldfile.m4b'))).toBe(false)

    spy.mockRestore()
  })

  it('toasts a completed folder scan of the book, with what it found', async () => {
    ;(signalRService as unknown).onScanJobUpdate = () => () => {}
    vi.spyOn(signalRService, 'onAudiobookUpdate').mockImplementation(() => () => {})
    const store = useLibraryStore()
    store.audiobooks = [{ id: 1, title: 'Dune', basePath: '/books/dune', files: [] }] as Audiobook[]
    const wrapper = mount(AudiobookDetailView, { global: { plugins: [pinia] } })
    await new Promise((resolve) => setTimeout(resolve, 10))
    const { useScanNotificationsStore } = await import('@/stores/scanNotifications')
    const scans = useScanNotificationsStore()

    scans.registerManualScan('scan-1', 1)
    await wrapper.vm.$nextTick()
    scans.applyUpdate({
      jobId: 'scan-1',
      audiobookId: 1,
      status: 'Completed',
      found: 12,
      created: 2,
    })
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(toast.success).toHaveBeenCalledWith('Scan complete: Dune', '12 files found · 2 added')
    wrapper.unmount()
  })
})
