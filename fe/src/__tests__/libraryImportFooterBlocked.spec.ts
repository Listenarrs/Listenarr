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
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getActivePinia } from 'pinia'
import LibraryImportFooter from '@/components/domain/audiobook/LibraryImportFooter.vue'
import { useConfigurationStore } from '@/stores/configuration'
import { useFilesystemReadinessStore } from '@/stores/filesystemReadiness'
import { useRootFoldersStore } from '@/stores/rootFolders'
import {
  deferred,
  disposeStores,
  getSavedUnmatchedFiles,
  resetHarness,
  unmatchedFile,
  runningEvent,
  serverPushes,
} from './support/libraryImportScanHarness'
import {
  anotherBrowserCompletes,
  matchingHeld,
  NEWER_AT,
  pageShowingFolder1,
  REVEAL_MS,
  revealOff,
  revealOn,
} from './support/libraryImportNewerResultsHelpers'

vi.mock(
  '@/services/api',
  async () => (await import('./support/libraryImportScanHarness')).apiModule,
)
vi.mock(
  '@/services/jobEvents',
  async () => (await import('./support/libraryImportScanHarness')).jobEventsModule,
)
vi.mock(
  '@/services/jobEvents/jobEventIdentity',
  async () => (await import('./support/libraryImportScanHarness')).identityModule,
)
vi.mock('@/utils/uuid', async () => (await import('./support/libraryImportScanHarness')).uuidModule)
vi.mock(
  '@/utils/logger',
  async () => (await import('./support/libraryImportScanHarness')).loggerModule,
)

const WAIT = 'Wait: the results are being updated'

// The footer under a page that shows folder 1: one row, never searched (Start Matching is shown), and
// selected (Import could run)
async function footerOnFolder1() {
  const store = await pageShowingFolder1()
  Object.values(store.items).forEach((item) => (item.selected = true))
  useFilesystemReadinessStore().readiness = { filesystemReady: true } as never
  useConfigurationStore().loadQualityProfiles = vi.fn().mockResolvedValue(undefined)
  store.action = 'none'
  const wrapper = mount(LibraryImportFooter, {
    props: { folders: useRootFoldersStore().folders },
    global: { plugins: [getActivePinia()!], stubs: { RouterLink: true } },
  })
  await flushPromises()
  const button = (label: string) =>
    wrapper.findAll('button').find((candidate) => candidate.text().includes(label))
  return {
    store,
    wrapper,
    startMatching: () => button('Start Matching'),
    importButton: () => button('Import'),
  }
}

describe('the footer while the results area is being updated', () => {
  beforeEach(() => {
    resetHarness()
    revealOn()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  })
  afterEach(() => {
    revealOff()
    delete (document as { hidden?: boolean }).hidden
    disposeStores(getActivePinia())
  })

  it('disables Start Matching and Import, saying why, under the wheel and through the reveal', async () => {
    const { store, wrapper, startMatching, importButton } = await footerOnFolder1()
    expect(startMatching()?.attributes('disabled')).toBeUndefined()
    expect(importButton()?.attributes('disabled')).toBeUndefined()

    // Another browser's scan ended on the folder shown: its results are loaded under the wheel
    anotherBrowserCompletes()
    const answer = deferred<unknown>()
    getSavedUnmatchedFiles.mockReset().mockReturnValueOnce(answer.promise)
    await vi.waitFor(() => expect(store.resultsReveal.pending).toBe(true))
    expect(startMatching()?.attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="footer-start-matching-wrap"]').attributes('title')).toBe(WAIT)
    expect(importButton()?.attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="footer-import-wrap"]').attributes('title')).toBe(WAIT)

    // The reveal says what changed
    answer.resolve({ items: [unmatchedFile('/srv/1/B.mp3')], lastScannedAt: NEWER_AT })
    await vi.waitFor(() => expect(store.resultsReveal.revealing).toBe(true))
    expect(startMatching()?.attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="footer-start-matching-wrap"]').attributes('title')).toBe(WAIT)
    expect(importButton()?.attributes('disabled')).toBeDefined()
    expect(wrapper.get('[data-testid="footer-import-wrap"]').attributes('title')).toBe(WAIT)

    // Over: the footer works again
    await vi.advanceTimersByTimeAsync(REVEAL_MS)
    expect(store.resultsReveal.revealing).toBe(false)
    expect(startMatching()?.attributes('disabled')).toBeUndefined()
    expect(
      wrapper.get('[data-testid="footer-start-matching-wrap"]').attributes('title'),
    ).toBeUndefined()
    expect(wrapper.get('[data-testid="footer-import-wrap"]').attributes('title') ?? '').not.toBe(
      WAIT,
    )
  })

  it('says why they wait to the keyboard and screen readers, not only as a tooltip', async () => {
    const { store, wrapper, startMatching, importButton } = await footerOnFolder1()
    anotherBrowserCompletes()
    getSavedUnmatchedFiles.mockReset().mockReturnValueOnce(deferred<unknown>().promise)
    await vi.waitFor(() => expect(store.resultsReveal.pending).toBe(true))

    for (const [testId, name, button] of [
      ['footer-start-matching-wrap', 'Start Matching', startMatching()],
      ['footer-import-wrap', 'Import', importButton()],
    ] as const) {
      const wrap = wrapper.get(`[data-testid="${testId}"]`)
      expect(wrap.attributes('tabindex')).toBe('0')
      expect(wrap.attributes('aria-label')).toBe(`${name}, unavailable: ${WAIT}`)
      expect(button?.attributes('aria-describedby')).toBeUndefined()
    }
  })

  it('enables Start Matching and Import again once the reveal is over', async () => {
    const { store, startMatching, importButton } = await footerOnFolder1()
    await store.initFromRootFolder(1)
    await flushPromises()
    await vi.advanceTimersByTimeAsync(REVEAL_MS)
    store.items = { ...store.items }
    expect(store.resultsReveal.pending || store.resultsReveal.revealing).toBe(false)
    expect(startMatching()?.attributes('disabled')).toBeUndefined()
    expect(importButton()?.attributes('disabled')).toBeUndefined()
  })

  it('does not interrupt a Start Matching that is running', async () => {
    const { store, wrapper } = await footerOnFolder1()
    const search = await matchingHeld(store)

    // The server says this browser's scan of the folder runs
    serverPushes(
      runningEvent('job-1', { rootFolderPath: '/srv/1', startedAt: '2026-10-21T10:00:00Z' }),
    )
    await flushPromises()

    expect(store.resultsReveal.pending).toBe(true)
    expect(store.isProcessing).toBe(true)
    const cancel = wrapper.findAll('button').find((button) => button.text().includes('Cancel'))
    expect(cancel?.attributes('disabled')).toBeUndefined()
    search.resolve([] as never)
  })
})
