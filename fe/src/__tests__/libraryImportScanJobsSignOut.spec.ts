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
import { beforeEach, describe, expect, it } from 'vitest'
import { SEEN_ENDED_STORAGE_KEY } from '@/stores/libraryImportScanJobs'
import { listAnswer, listed, queued, setUp } from './support/scanJobsSetup'

// What a tab keeps of the scans is the signed-in user's: it is gone at sign-out, and a fetch that a
// sign-out overtook writes nothing

const endedScan = (extra: Record<string, unknown> = {}) => ({
  jobExternalId: 'seen-a',
  rootFolderId: 1,
  rootFolderPath: '/incoming',
  status: 'done',
  startedAt: '2026-12-14T09:00:00Z',
  finishedAt: '2026-12-14T09:05:00Z',
  itemCount: 2,
  joinedBy: [],
  ...extra,
})

describe('the scans of a tab, at sign-out', () => {
  beforeEach(() => sessionStorage.clear())

  describe('a fetch overtaken by the sign-out', () => {
    it('writes nothing when the answer comes after it', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0, {}, { jobExternalId: 'kept' }))
      let current = true
      t.answers.query.set('list', () => {
        current = false
        return listAnswer([listed('scan-a')])
      })
      t.changes.length = 0

      await t.jobs.resync(() => current)

      expect(t.jobs.jobs.map((job) => job.jobExternalId)).toEqual(['kept'])
      expect(t.changes).toHaveLength(0)
    })

    it('writes nothing when the sign-out comes while the folders are reloaded', async () => {
      const t = setUp()
      let current = true
      t.onReloadFolders(async () => {
        current = false
      })
      t.answers.query.set('list', () =>
        listAnswer([listed('scan-a'), listed('scan-m', { rootFolderPath: '/music' })]),
      )

      await t.jobs.resync(() => current)

      expect(t.jobs.jobs).toHaveLength(0)
    })
  })

  describe('forgetting', () => {
    it('empties the scans and what the tab kept of the scans it saw end', () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.jobs.applyEvent(queued(1, { status: 'Completed', count: 1 }))
      expect(sessionStorage.getItem(SEEN_ENDED_STORAGE_KEY)).not.toBeNull()

      t.jobs.reset()

      expect(t.jobs.jobs).toHaveLength(0)
      expect(sessionStorage.getItem(SEEN_ENDED_STORAGE_KEY)).toBeNull()
    })

    it('forgets the scans it was learning, so none of them is made after it', async () => {
      const t = setUp()
      let release: () => void = () => undefined
      t.answers.query.set(
        'list',
        () => new Promise((resolve) => (release = () => resolve(listAnswer([listed('scan-x')])))),
      )
      t.jobs.applyEvent(queued(5, { startedAt: undefined }, { jobExternalId: 'scan-x' }))
      await new Promise((resolve) => setTimeout(resolve, 0))

      t.jobs.reset()
      release()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(t.jobs.jobs).toHaveLength(0)
    })
  })

  describe('the scans seen ending, read from the tab storage', () => {
    const readJobs = (saved: unknown) => {
      sessionStorage.setItem(SEEN_ENDED_STORAGE_KEY, JSON.stringify(saved))
      return setUp().jobs.jobs.map((job) => job.jobExternalId)
    }

    it('keeps the entries that are scans which ended', () => {
      const kept = readJobs([endedScan(), endedScan({ jobExternalId: 'seen-b', status: 'failed' })])

      expect(kept.sort()).toEqual(['seen-a', 'seen-b'])
    })

    it.each([
      ['null', null],
      ['a number', 42],
      ['a text', 'scan'],
      ['no id', endedScan({ jobExternalId: undefined })],
      ['an empty id', endedScan({ jobExternalId: '' })],
      ['a folder that is no number', endedScan({ rootFolderId: 'one' })],
      ['no folder path', endedScan({ rootFolderPath: undefined })],
      ['a status that is none', endedScan({ status: 'whatever' })],
      ['a scan that has not ended', endedScan({ status: 'running' })],
      ['a start that is no date', endedScan({ startedAt: 'yesterday-ish' })],
      ['a start that is no text', endedScan({ startedAt: 5 })],
    ])('drops an entry with %s', (_what, entry) => {
      expect(readJobs([endedScan({ jobExternalId: 'good' }), entry])).toEqual(['good'])
    })

    it('reads nothing from a value that is no list', () => {
      expect(readJobs({ jobExternalId: 'seen-a' })).toEqual([])
    })

    it('gives a scan whose joiners are no list none', () => {
      sessionStorage.setItem(SEEN_ENDED_STORAGE_KEY, JSON.stringify([endedScan({ joinedBy: 'x' })]))
      const { jobs } = setUp()

      expect(jobs.jobs[0]!.joinedBy).toEqual([])
    })
  })

  it('makes a tab that starts after the sign-out find none of the scans of the one before', () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0))
    t.jobs.applyEvent(queued(1, { status: 'Completed', count: 1 }))
    t.jobs.reset()

    const next = setUp()

    expect(next.jobs.jobs).toHaveLength(0)
  })
})
