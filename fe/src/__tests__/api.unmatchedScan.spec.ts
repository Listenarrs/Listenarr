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

// The requests of the unmatched scan jobs: the page names a job by the id it made
describe('ApiService unmatched scan jobs', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  async function callApi(
    answer: object,
    call: (api: typeof import('@/services/api').apiService) => Promise<unknown>,
  ) {
    vi.resetModules()
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(answer), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    const actual = await vi.importActual<typeof import('@/services/api')>('@/services/api')
    const result = await call(actual.apiService)
    const [requestInfo, options] = fetchMock.mock.calls[0] as unknown as [RequestInfo, RequestInit]
    return { result, url: String(requestInfo), options }
  }

  // The page gave up on a start the server never answered: the job must end failed, not canceled
  it('tells the server a start went unanswered, with the reason as a code', async () => {
    const { url, options, result } = await callApi(
      { jobExternalId: 'job-1', status: 'Failed' },
      (api) => api.failUnmatchedScan('job-1', 'start-unanswered'),
    )

    expect(url).toContain('/rootfolders/unmatched-jobs/job-1/fail')
    expect(options.method).toBe('POST')
    expect(JSON.parse(String(options.body))).toEqual({ reason: 'start-unanswered' })
    expect(result).toEqual({ jobExternalId: 'job-1', status: 'Failed' })
  })

  it('lists the jobs the server holds, whichever browser started them', async () => {
    const jobs = [
      {
        jobExternalId: 'job-9',
        rootFolderPath: '/srv/1',
        status: 'Processing',
        enqueuedAt: '2026-10-21T10:00:00Z',
      },
    ]
    const { url, result } = await callApi(jobs, (api) => api.getUnmatchedJobs())

    expect(url).toMatch(/\/rootfolders\/unmatched-jobs$/)
    expect(result).toEqual(jobs)
  })

  it('gives how the start went, as the server says it', async () => {
    const answer = {
      jobExternalId: 'job-1',
      outcome: 'queued',
      blockedBy: { rootFolderPath: '/srv/other', startedAt: '2026-10-21T10:30:00Z' },
    }
    const { url, options, result } = await callApi(answer, (api) =>
      api.scanUnmatchedFiles(4, 'job-1'),
    )

    expect(url).toContain('/rootfolders/4/scan-unmatched')
    expect(JSON.parse(String(options.body))).toEqual({ jobExternalId: 'job-1' })
    expect(result).toEqual(answer)
  })
})
