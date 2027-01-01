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
import {
  BOOT,
  event,
  incoming,
  listAnswer,
  listed,
  queued,
  refusal,
  setUp,
  startAnswer,
} from './support/scanJobsSetup'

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

  // The next user's tab must not receive what the previous user's requests were still waiting for
  describe('an answer or a lookup overtaken by the sign-out', () => {
    const later = () => new Promise((resolve) => setTimeout(resolve, 0))

    it('writes no scan from the answer of a start', async () => {
      const t = setUp()
      let answer: () => void = () => undefined
      t.answers.command.set(
        'start',
        () => new Promise((resolve) => (answer = () => resolve(startAnswer()))),
      )

      const started = t.jobs.start(incoming.id)
      await later()
      t.jobs.reset()
      answer()
      await started

      expect(t.jobs.jobs).toHaveLength(0)
    })

    it('shows no end of a start the server answered job_ended after the sign-out', async () => {
      const t = setUp()
      let answer: () => void = () => undefined
      t.answers.command.set(
        'start',
        () =>
          new Promise((_resolve, reject) => {
            answer = () =>
              reject(
                refusal(409, 'job_ended', {
                  jobExternalId: 'new-job-1',
                  status: 'Completed',
                }),
              )
          }),
      )

      const started = t.jobs.start(incoming.id)
      await later()
      t.jobs.reset()
      answer()
      await started.catch(() => undefined)

      expect(t.jobs.jobs).toHaveLength(0)
    })

    it.each([
      ['cancel', (t: ReturnType<typeof setUp>) => t.jobs.cancel('scan-a')],
      ['acknowledge', (t: ReturnType<typeof setUp>) => t.jobs.acknowledge('scan-a')],
      ['fail', (t: ReturnType<typeof setUp>) => t.jobs.fail('scan-a', 'start-unanswered')],
    ])("leaves the next user's scan alone when the answer of a %s comes", async (command, run) => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      let answer: () => void = () => undefined
      t.answers.command.set(
        command,
        () =>
          new Promise(
            (resolve) =>
              (answer = () =>
                resolve({ jobExternalId: 'scan-a', status: 'Canceled', eventId: `${BOOT}-9` })),
          ),
      )

      const asked = run(t)
      await later()
      t.jobs.reset()
      // The next user has a scan with the same id (the server's scans are the same ids for a while)
      t.jobs.applyEvent(queued(0))
      answer()
      await asked

      expect(t.jobs.jobOf('scan-a')).toMatchObject({ status: 'queued' })
    })

    it('does not count a scan as not its own when the folder it waited for was removed with the sign-out', async () => {
      const t = setUp()
      let reloaded: () => void = () => undefined
      t.onReloadFolders(() => new Promise<void>((resolve) => (reloaded = resolve)))
      t.jobs.applyEvent(queued(5, { rootFolderPath: '/music' }, { jobExternalId: 'scan-m' }))
      await later()

      t.jobs.reset()
      reloaded()
      await later()
      t.folders.push({ id: 3, name: 'Music', path: '/music' })
      t.answers.query.set('list', () =>
        listAnswer([listed('scan-m', { rootFolderPath: '/music' })]),
      )
      t.jobs.applyEvent(event(6, { status: 'Processing' }, { jobExternalId: 'scan-m' }))
      await later()

      expect(t.jobs.jobOf('scan-m')).toBeDefined()
    })

    it('asks no resync for a scan it could not learn about after the sign-out', async () => {
      const t = setUp()
      let fails: () => void = () => undefined
      t.answers.query.set(
        'list',
        () => new Promise((_resolve, reject) => (fails = () => reject(new Error('network down')))),
      )
      t.jobs.applyEvent(event(5, { status: 'Processing' }, { jobExternalId: 'scan-x' }))
      await later()

      t.jobs.reset()
      fails()
      await later()

      expect(t.resyncRequests).toEqual([])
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
