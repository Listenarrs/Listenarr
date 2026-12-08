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
import { describe, it, expect, vi, afterEach } from 'vitest'

const catalogResponse = {
  series: { asin: 'B0CB7XHPTH', name: 'Alchemy' },
  books: [],
  totalBooks: 0,
}

async function callGetSeriesCatalog(...args: [string, string?, boolean?, string?]) {
  vi.resetModules()
  const fetchMock = vi.fn(() =>
    Promise.resolve(
      new Response(JSON.stringify(catalogResponse), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
  vi.stubGlobal('fetch', fetchMock)

  const actual = await vi.importActual<typeof import('@/services/api')>('@/services/api')
  await actual.apiService.getSeriesCatalog(...args)

  const calls = fetchMock.mock.calls as unknown as Array<[RequestInfo, RequestInit]>
  const catalogCall = calls.find(([requestInfo]) =>
    String(requestInfo).includes('/metadata/series/books'),
  )
  expect(catalogCall).toBeDefined()
  return { url: String(catalogCall![0]), options: catalogCall![1] }
}

describe('ApiService getSeriesCatalog', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('sends the series ASIN as a query param when given', async () => {
    const { url } = await callGetSeriesCatalog('Alchemy', 'us', false, 'B0CB7XHPTH')

    expect(url).toContain('/metadata/series/books?name=Alchemy&region=us&asin=B0CB7XHPTH')
  })

  it('sends no ASIN query param when none is given', async () => {
    const { url } = await callGetSeriesCatalog('Alchemy', 'us', false)

    expect(url).toContain('/metadata/series/books?name=Alchemy&region=us')
    expect(url).not.toContain('asin=')
  })

  it('sends the series ASIN in the refresh body when given', async () => {
    const { url, options } = await callGetSeriesCatalog('Alchemy', 'us', true, 'B0CB7XHPTH')

    expect(url).toContain('/metadata/series/books/refresh')
    expect(options.method).toBe('POST')
    expect(JSON.parse(String(options.body))).toEqual({
      name: 'Alchemy',
      region: 'us',
      limit: 250,
      asin: 'B0CB7XHPTH',
    })
  })
})
