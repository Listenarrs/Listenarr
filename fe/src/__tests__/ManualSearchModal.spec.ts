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
import { nextTick } from 'vue'
import { describe, it, expect, vi, afterEach } from 'vitest'
import ManualSearchModal from '@/components/domain/search/ManualSearchModal.vue'
import * as apiModule from '@/services/api'

const { apiService } = apiModule

if (!(apiService as unknown as Record<string, unknown>).sendToDownloadClient) {
  apiService.sendToDownloadClient = async () => ({ downloadId: 'fixture', message: 'Downloaded' })
}
if (!(apiService as unknown as Record<string, unknown>).getEnabledIndexers) {
  ;(apiService as unknown as { getEnabledIndexers: () => Promise<unknown[]> }).getEnabledIndexers =
    async () => []
}
if (!(apiService as unknown as Record<string, unknown>).searchByApi) {
  ;(apiService as unknown as { searchByApi: () => Promise<unknown[]> }).searchByApi = async () => []
}
if (!(apiService as unknown as Record<string, unknown>).getDefaultQualityProfile) {
  ;(
    apiService as unknown as {
      getDefaultQualityProfile: () => Promise<{ id: number }>
    }
  ).getDefaultQualityProfile = async () => ({ id: 1 })
}
if (!(apiService as unknown as Record<string, unknown>).scoreSearchResults) {
  ;(
    apiService as unknown as {
      scoreSearchResults: () => Promise<unknown[]>
    }
  ).scoreSearchResults = async () => []
}

type ManualSearchResult = {
  id: string
  title?: string
  downloadType?: string
  resultUrl?: string
  source?: string
  nzbUrl?: string
  sourceLink?: string
  productUrl?: string
  publishedDate?: string
  size?: number
  quality?: string
  format?: string
  language?: string
}

type QualityScore = {
  searchResult: ManualSearchResult
  totalScore: number
  scoreBreakdown: Record<string, unknown>
  rejectionReasons: string[]
  isRejected: boolean
  smartScore?: number
  smartScoreBreakdown?: Record<string, unknown>
}

type QualityScoresMap =
  | Map<string, QualityScore>
  | { value?: Map<string, QualityScore>; set?: (k: string, v: QualityScore) => void }

describe('ManualSearchModal.vue', () => {
  const stubs = {
    PhMagnifyingGlass: true,
    PhX: true,
    PhSpinner: true,
    PhArrowClockwise: true,
    PhArrowUp: true,
    PhArrowDown: true,
    PhXCircle: true,
    PhDownloadSimple: true,
    PhArrowsDownUp: true,
    // Ensure ScorePopover renders its default slot in tests so the inner badge is present
    ScorePopover: { template: '<div><slot /></div>' },
    Modal: { template: '<div><slot name="header" /><slot /></div>' },
    ModalHeader: { template: '<div><slot /></div>' },
    ModalBody: { template: '<div><slot /></div>' },
  }

  // Helper to set `results` on the component instance in a way that works
  // whether the component exposes a ref (`.value`) or an unwrapped array.
  const setResultsOnVm = (vm: unknown, r: unknown) => {
    if (vm && vm.results && typeof vm.results === 'object' && 'value' in vm.results) {
      vm.results.value = r
    } else if (vm) {
      vm.results = r
    }
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it.each(['search', 'download'] as const)(
    'logs only safe diagnostics when the manual %s API returns credential-bearing content',
    async (operation) => {
      const secret = 'synthetic-reverse-proxy-credential'
      const { apiService: actualApi } =
        await vi.importActual<typeof import('@/services/api')>('@/services/api')
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(secret, { status: 502 })),
      )
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})

      if (operation === 'search') {
        vi.spyOn(apiService, 'getEnabledIndexers').mockImplementation(() =>
          actualApi.getEnabledIndexers(),
        )
      } else {
        vi.spyOn(apiService, 'sendToDownloadClient').mockImplementation((...args) =>
          actualApi.sendToDownloadClient(...args),
        )
      }

      const wrapper = mount(ManualSearchModal, {
        props: {
          isOpen: false,
          audiobook: operation === 'search' ? { id: 99, title: 'Fixture', authors: [] } : null,
        },
        global: { stubs },
      })
      try {
        await wrapper.setProps({ isOpen: true })
        if (operation === 'download') {
          setResultsOnVm(wrapper.vm, [
            {
              id: 'fixture',
              title: 'Fixture',
              downloadReference: 'fixture',
              downloadType: 'Torrent',
            },
          ])
          await nextTick()
          await wrapper.find('button.btn-download').trigger('click')
        }

        const message = operation === 'search' ? 'Manual search failed:' : 'Download failed:'
        await vi.waitFor(() => {
          expect(consoleError.mock.calls).toContainEqual([
            `[ERROR] ${message}`,
            { category: 'Error', statusCode: 502 },
          ])
        })
        expect(JSON.stringify([consoleError.mock.calls, consoleWarn.mock.calls])).not.toContain(
          secret,
        )
      } finally {
        wrapper.unmount()
      }
    },
  )

  it.each([
    [
      409,
      JSON.stringify({ message: 'The download client already holds this release.' }),
      'The download client already holds this release.',
    ],
    [
      409,
      JSON.stringify({ message: 'A download for this audiobook is already active' }),
      'A download for this audiobook is already active',
    ],
    [
      410,
      JSON.stringify({ message: 'Unable to use download reference' }),
      'The download reference is invalid or expired. Run the search again.',
    ],
    [
      409,
      JSON.stringify({
        message: 'The download client already holds this release. synthetic-proxy-credential',
      }),
      'API error: 409',
    ],
    [409, 'synthetic-proxy-credential', 'API error: 409'],
    [
      502,
      JSON.stringify({ message: 'The download client already holds this release.' }),
      'API error: 502',
    ],
  ])('returns only approved download errors for HTTP %i', async (status, body, expected) => {
    const { apiService: actualApi } =
      await vi.importActual<typeof import('@/services/api')>('@/services/api')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body, { status })),
    )
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await expect(
      actualApi.sendToDownloadClient({
        id: 'fixture',
        title: 'Fixture',
        downloadReference: 'fixture',
      } as Parameters<typeof actualApi.sendToDownloadClient>[0]),
    ).rejects.toMatchObject({ message: expected, status })
    expect(JSON.stringify(consoleWarn.mock.calls)).not.toContain('synthetic-proxy-credential')
  })

  it('uses details page for Usenet title links instead of direct NZB', async () => {
    const wrapper = mount(ManualSearchModal, {
      props: { isOpen: true, audiobook: null },
      global: { stubs },
    })
    const vm = wrapper.vm as unknown as {
      results: ManualSearchResult[]
      qualityScores?: QualityScoresMap
    }

    setResultsOnVm(vm, [
      {
        id: 'https://indexer/info/123',
        title: 'Test Usenet',
        downloadType: 'Usenet',
        resultUrl: '',
        sourceLink: 'https://indexer/info/123',
        nzbUrl: 'https://indexer/download/123.nzb',
        source: 'altHUB',
        size: 123,
      },
    ])

    await nextTick()

    const anchor = wrapper.find('a.title-text')
    expect(anchor.exists()).toBe(true)
    expect(anchor.attributes('href')).toBe('https://indexer/info/123')
  })

  it('uses canonical result URL for DDL title links and hides invalid age', async () => {
    const wrapper = mount(ManualSearchModal, {
      props: { isOpen: true, audiobook: null },
      global: { stubs },
    })
    const vm = wrapper.vm as unknown as {
      results: ManualSearchResult[]
      qualityScores?: QualityScoresMap
    }

    setResultsOnVm(vm, [
      {
        id: '7a5b7a7d-3300-4dc2-97a8-1c1f5ac1e2b7',
        title: "Alice's Adventures in Wonderland",
        downloadType: 'DDL',
        resultUrl: 'https://archive.org/details/alices_adventures_1003',
        source: 'ia (Internet Archive)',
        publishedDate: '',
        size: 73_000_000,
      },
    ])

    await nextTick()

    const anchor = wrapper.find('a.title-text')
    expect(anchor.exists()).toBe(true)
    expect(anchor.attributes('href')).toBe('https://archive.org/details/alices_adventures_1003')
    expect(wrapper.find('tbody .col-age').text()).toBe('-')
    expect(wrapper.text()).not.toContain('NaN years')
  })

  it('normalizes ISO language codes before rendering badges', async () => {
    const wrapper = mount(ManualSearchModal, {
      props: { isOpen: true, audiobook: null },
      global: { stubs },
    })
    const vm = wrapper.vm as unknown as {
      results: ManualSearchResult[]
      qualityScores?: QualityScoresMap
    }

    setResultsOnVm(vm, [
      {
        id: 'lang-deu',
        title: 'German Language Test',
        language: 'deu',
        downloadType: 'DDL',
        resultUrl: 'https://archive.org/details/german-test',
        source: 'ia',
        size: 0,
      },
    ])

    await nextTick()

    const langBadge = wrapper.find('.language-badge')
    expect(langBadge.exists()).toBe(true)
    expect(langBadge.text()).toBe('German')
  })

  it('does not show language badge when language is Unknown', async () => {
    const wrapper = mount(ManualSearchModal, {
      props: { isOpen: true, audiobook: null },
      global: { stubs },
    })
    const vm = wrapper.vm as unknown as {
      results: ManualSearchResult[]
      qualityScores?: QualityScoresMap
    }

    setResultsOnVm(vm, [
      {
        id: 'u2',
        title: 'Lang Test',
        language: 'Unknown',
        downloadType: 'Usenet',
        resultUrl: 'https://indexer/info/2',
        source: 'alt',
        size: 0,
      },
    ])

    await nextTick()

    const langBadge = wrapper.find('.language-badge')
    expect(langBadge.exists()).toBe(false)
  })

  it('does not show duplicate format fallback when format equals quality', async () => {
    const wrapper = mount(ManualSearchModal, {
      props: { isOpen: true, audiobook: null },
      global: { stubs },
    })
    const vm = wrapper.vm as unknown as {
      results: ManualSearchResult[]
      qualityScores?: QualityScoresMap
    }

    setResultsOnVm(vm, [
      {
        id: 'q1',
        title: 'Format Fallback Test',
        quality: 'FLAC',
        format: 'FLAC',
        downloadType: 'Torrent',
        resultUrl: 'https://indexer/info/4',
        source: 'test',
        size: 0,
      },
    ])

    await nextTick()

    const badge = wrapper.find('.col-quality .quality-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toContain('FLAC')
    // Should not contain duplicate 'FLAC' after the dot
    expect(badge.text()).not.toContain('FLAC · FLAC')
  })

  it('shows rejection reason instead of score for rejected results', async () => {
    const wrapper = mount(ManualSearchModal, {
      props: { isOpen: true, audiobook: null },
      global: { stubs },
    })
    const vm = wrapper.vm as unknown as {
      results: ManualSearchResult[]
      qualityScores?: QualityScoresMap
    }

    const fake = {
      id: 'r3',
      title: 'Rejected Test',
      downloadType: 'Torrent',
      resultUrl: 'https://indexer/info/3',
      source: 'test',
      size: 0,
    }

    setResultsOnVm(vm, [fake])

    const scoreObj: QualityScore = {
      searchResult: fake,
      totalScore: -1,
      scoreBreakdown: {},
      rejectionReasons: ['No seeds'],
      isRejected: true,
    }

    // Try to set via .value (ref) when available
    if (
      vm.qualityScores &&
      (
        vm.qualityScores as unknown as {
          value?: Map<string, QualityScore>
          set?: (k: string, v: QualityScore) => void
        }
      ).value &&
      typeof (
        vm.qualityScores as unknown as {
          value?: Map<string, QualityScore>
          set?: (k: string, v: QualityScore) => void
        }
      ).value!.set === 'function'
    ) {
      ;(
        vm.qualityScores as unknown as {
          value?: Map<string, QualityScore>
          set?: (k: string, v: QualityScore) => void
        }
      ).value!.set('r3', scoreObj)
    }

    // Also set directly on the unwrapped proxy for compatibility with test runner behavior
    if (
      vm.qualityScores &&
      typeof (
        vm.qualityScores as unknown as {
          value?: Map<string, QualityScore>
          set?: (k: string, v: QualityScore) => void
        }
      ).set === 'function'
    ) {
      ;(
        vm.qualityScores as unknown as {
          value?: Map<string, QualityScore>
          set?: (k: string, v: QualityScore) => void
        }
      ).set!('r3', scoreObj)
    }

    await nextTick()

    const badge = wrapper.find('.col-score .score-badge.rejected')
    expect(badge.exists()).toBe(true)
    // Badge should read 'Rejected'
    expect(badge.text()).toContain('Rejected')
    // The title/hover should contain the rejection reason
    expect(badge.attributes('title')).toContain('No seeds')
  })

  it('shows Smart total as the score badge when smartScore is present', async () => {
    const wrapper = mount(ManualSearchModal, {
      props: { isOpen: true, audiobook: null },
      global: { stubs },
    })
    const vm = wrapper.vm as unknown as {
      results: ManualSearchResult[]
      qualityScores?: QualityScoresMap
    }

    setResultsOnVm(vm, [
      {
        id: 'r1',
        title: 'Smart Score Test',
        downloadType: 'Torrent',
        resultUrl: 'https://indexer/info/1',
        source: 'test',
        size: 0,
      },
    ])

    // Provide a quality score with a smartScore. Ensure both ref.value and unwrapped Map get the entry
    const scoreObj: QualityScore = {
      searchResult: vm.results[0],
      totalScore: 47,
      scoreBreakdown: { Quality: 65 },
      rejectionReasons: [],
      isRejected: false,
      smartScore: 12345,
      smartScoreBreakdown: { Quality: 65000 },
    }

    // Try to set via .value (ref) when available
    if (
      vm.qualityScores &&
      (
        vm.qualityScores as unknown as {
          value?: Map<string, QualityScore>
          set?: (k: string, v: QualityScore) => void
        }
      ).value &&
      typeof (
        vm.qualityScores as unknown as {
          value?: Map<string, QualityScore>
          set?: (k: string, v: QualityScore) => void
        }
      ).value!.set === 'function'
    ) {
      ;(
        vm.qualityScores as unknown as {
          value?: Map<string, QualityScore>
          set?: (k: string, v: QualityScore) => void
        }
      ).value!.set('r1', scoreObj)
    }

    // Also set directly on the unwrapped proxy for compatibility with test runner behavior
    if (
      vm.qualityScores &&
      typeof (
        vm.qualityScores as unknown as {
          value?: Map<string, QualityScore>
          set?: (k: string, v: QualityScore) => void
        }
      ).set === 'function'
    ) {
      ;(
        vm.qualityScores as unknown as {
          value?: Map<string, QualityScore>
          set?: (k: string, v: QualityScore) => void
        }
      ).set!('r1', scoreObj)
    }

    // As a last-resort replace the Map entirely
    // Provide smartScoreBreakdown so the visible total is computed from component averages
    scoreObj.smartScore = 1234.5
    scoreObj.smartScoreBreakdown = { Quality: 90000, Format: 8500, Seed: 2000 }
    vm.qualityScores = new Map([['r1', scoreObj]])

    await nextTick()

    const badge = wrapper.find('.col-score .score-badge')
    expect(badge.exists()).toBe(true)
    // Normalized components: Quality=90, Format=85, Seed=20 -> avg ~65
    expect(badge.text()).toContain('65')
  })

  it('loads and attaches score data after search completes', async () => {
    vi.spyOn(apiService, 'getEnabledIndexers').mockResolvedValue([
      { id: 1, name: 'Test', implementation: 'Test', additionalSettings: null } as never,
    ])
    vi.spyOn(apiService, 'searchByApi').mockResolvedValue([
      {
        guid: 'score-result-1',
        title: 'Scored Result',
        size: 1024,
        publishDate: new Date().toISOString(),
        indexer: 'TestIndexer',
        indexerId: 1,
      } as never,
    ])
    vi.spyOn(apiService, 'getDefaultQualityProfile').mockResolvedValue({ id: 77 } as never)
    vi.spyOn(apiService, 'scoreSearchResults').mockImplementation(
      async (_profileId, searchResults) =>
        [
          {
            searchResult: searchResults[0],
            totalScore: 88,
            scoreBreakdown: { Quality: 88 },
            rejectionReasons: [],
            isRejected: false,
          },
        ] as never,
    )

    const wrapper = mount(ManualSearchModal, {
      props: {
        isOpen: false,
        audiobook: { id: 99, title: 'Target Book', authors: ['Author Name'] },
      },
      global: { stubs },
    })

    await wrapper.setProps({ isOpen: true })

    const start = Date.now()
    while (Date.now() - start < 3000) {
      await nextTick()
      const badge = wrapper.find('.col-score .score-badge')
      if (badge.exists() && badge.text().includes('88')) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }

    expect(apiService.getDefaultQualityProfile).toHaveBeenCalledTimes(1)
    expect(apiService.scoreSearchResults).toHaveBeenCalledTimes(1)

    const badge = wrapper.find('.col-score .score-badge')
    expect(badge.exists()).toBe(true)
    expect(badge.text()).toContain('88')
  })

  it('sends back whether a format was guessed when it asks for scores', async () => {
    vi.spyOn(apiService, 'getEnabledIndexers').mockResolvedValue([
      { id: 1, name: 'Test', implementation: 'MyAnonamouse', additionalSettings: null } as never,
    ])
    const dto = {
      size: 1024,
      publishDate: new Date().toISOString(),
      indexerId: 1,
      filetype: 'OPUS',
    }
    vi.spyOn(apiService, 'searchByApi').mockResolvedValue([
      { ...dto, guid: 'guessed', title: 'Guessed', formatOrigin: 'ReleaseNameDerived' } as never,
      { ...dto, guid: 'declared', title: 'Declared', formatOrigin: 'ProviderSupplied' } as never,
    ])
    vi.spyOn(apiService, 'getDefaultQualityProfile').mockResolvedValue({ id: 77 } as never)
    const score = vi.spyOn(apiService, 'scoreSearchResults').mockResolvedValue([])
    score.mockClear()

    const wrapper = mount(ManualSearchModal, {
      props: {
        isOpen: false,
        audiobook: { id: 99, title: 'Target Book', authors: ['Author Name'] },
      },
      global: { stubs },
    })
    await wrapper.setProps({ isOpen: true })
    await vi.waitFor(() => expect(score).toHaveBeenCalledTimes(1))

    const sent = Object.fromEntries(score.mock.calls[0]![1].map((r) => [r.id, r.formatOrigin]))
    expect(sent).toEqual({ guessed: 'ReleaseNameDerived', declared: 'ProviderSupplied' })
  })
})
