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
import type { FolderRef } from '@/stores/libraryImportScanJobs'
import { BOOT, event, listAnswer, listed, own, queued, setUp } from './support/scanJobsSetup'

// The folders a tab knows come from the root folders store; another browser may add one and scan it, and
// the tab must learn it, not drop what happens there

const music: FolderRef = { id: 3, name: 'Music', path: '/music' }
const musicQueued = (count = 0) =>
  queued(count, { rootFolderPath: '/music' }, { jobExternalId: 'scan-m' })

const musicEvent = (count: number, payload: Record<string, unknown>) =>
  event(count, { rootFolderPath: '/music', ...payload }, { jobExternalId: 'scan-m' })

describe('the scans of a tab, with folders added elsewhere', () => {
  beforeEach(() => sessionStorage.clear())

  describe('an event of a folder the tab does not have', () => {
    it('reloads the folders, then makes the scan once the folder is there', async () => {
      const t = setUp()
      t.onReloadFolders(async () => {
        t.folders.push(music)
      })

      t.jobs.applyEvent(musicQueued())
      await vi.waitFor(() => expect(t.jobs.jobOf('scan-m')).toBeDefined())

      expect(t.jobs.jobOf('scan-m')).toMatchObject({ rootFolderId: 3, status: 'queued' })
      expect(t.reloads.count).toBe(1)
    })

    it('drops the event, and asks the server for nothing, when the folder is still not there (removed)', async () => {
      const t = setUp()

      t.jobs.applyEvent(musicQueued())
      await vi.waitFor(() => expect(t.reloads.count).toBe(1))
      await new Promise((resolve) => setTimeout(resolve, 10))

      expect(t.jobs.jobOf('scan-m')).toBeUndefined()
      expect(t.queries).toHaveLength(0)
      expect(t.resyncRequests).toHaveLength(0)
    })

    it('learns a scan of a removed folder once per resync, not at every event of it', async () => {
      const t = setUp()

      t.jobs.applyEvent(musicQueued(0))
      await vi.waitFor(() => expect(t.reloads.count).toBe(1))
      await new Promise((resolve) => setTimeout(resolve, 0))
      t.jobs.applyEvent(musicEvent(1, { status: 'Processing' }))
      t.jobs.applyEvent(musicEvent(2, { status: 'Completed' }))
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(t.reloads.count).toBe(1)
    })

    // The later events of a scan carry no folder: it is the list that does not hold the scan then
    it('asks the list once, not at every event of the scan, when the folder is not in them', async () => {
      const t = setUp()
      t.answers.query.set('list', () => listAnswer([]))

      t.jobs.applyEvent(event(1, { status: 'Processing' }, { jobExternalId: 'scan-m' }))
      await new Promise((resolve) => setTimeout(resolve, 0))
      t.jobs.applyEvent(event(2, { status: 'Completed' }, { jobExternalId: 'scan-m' }))
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(t.queries.map((query) => query.query)).toEqual(['list'])
    })

    it('learns it again after a resync: the folder may be back', async () => {
      const t = setUp()
      t.answers.query.set('list', () => listAnswer([]))
      t.jobs.applyEvent(musicQueued(0))
      await vi.waitFor(() => expect(t.reloads.count).toBe(1))
      await new Promise((resolve) => setTimeout(resolve, 0))

      await t.jobs.resync(() => true)
      t.jobs.applyEvent(musicEvent(1, { status: 'Processing' }))
      await vi.waitFor(() => expect(t.reloads.count).toBe(2))
    })

    it('asks for a resync when the folders cannot be reloaded', async () => {
      const t = setUp()
      t.onReloadFolders(async () => {
        throw new Error('folders down')
      })

      t.jobs.applyEvent(musicQueued())

      await vi.waitFor(() => expect(t.resyncRequests).toHaveLength(1))
      expect(t.jobs.jobOf('scan-m')).toBeUndefined()
    })

    it('reloads the folders once for the events of the same scan that follow', async () => {
      const t = setUp()
      let release!: () => void
      t.onReloadFolders(
        () =>
          new Promise<void>((resolve) => {
            release = () => {
              t.folders.push(music)
              resolve()
            }
          }),
      )

      t.jobs.applyEvent(musicQueued(0))
      t.jobs.applyEvent(event(1, { status: 'Processing' }, { jobExternalId: 'scan-m' }))
      release()
      await vi.waitFor(() => expect(t.jobs.jobOf('scan-m')?.status).toBe('running'))

      expect(t.reloads.count).toBe(1)
    })
  })

  describe('an event that holds too little to make its scan', () => {
    const listWith = (t: ReturnType<typeof setUp>) =>
      t.answers.query.set('list', () =>
        listAnswer([listed('scan-a', { eventId: `${BOOT}-4`, status: 'Processing' })], `${BOOT}-4`),
      )

    it('asks the list once for the events of the same scan that come while it asks', async () => {
      const t = setUp()
      listWith(t)

      t.jobs.applyEvent(event(5, { status: 'Processing' }))
      t.jobs.applyEvent(event(6, { status: 'Completed', count: 2 }))
      await vi.waitFor(() => expect(t.jobs.jobOf('scan-a')?.status).toBe('done'))

      expect(t.queries.map((query) => query.query)).toEqual(['list'])
      expect(t.jobs.jobOf('scan-a')!.eventId).toBe(`${BOOT}-6`)
    })

    it('asks for a resync, not an unhandled rejection, when the list fails', async () => {
      const t = setUp()
      t.answers.query.set('list', () => {
        throw new Error('list down')
      })

      t.jobs.applyEvent(event(5, { status: 'Processing' }))

      await vi.waitFor(() => expect(t.resyncRequests).toHaveLength(1))
      expect(t.jobs.jobOf('scan-a')).toBeUndefined()
    })

    it('asks the list again for a later event once a failed ask is over', async () => {
      const t = setUp()
      let fail = true
      t.answers.query.set('list', () => {
        if (fail) throw new Error('list down')
        return listAnswer([listed('scan-a', { status: 'Processing' })])
      })
      t.jobs.applyEvent(event(5, { status: 'Processing' }))
      await vi.waitFor(() => expect(t.resyncRequests).toHaveLength(1))

      fail = false
      t.jobs.applyEvent(event(6, { status: 'Processing' }))

      await vi.waitFor(() => expect(t.jobs.jobOf('scan-a')).toBeDefined())
    })
  })

  describe('a resync', () => {
    it('reloads the folders, and keeps the scans of a folder added elsewhere', async () => {
      const t = setUp()
      t.onReloadFolders(async () => {
        t.folders.push(music)
      })
      t.answers.query.set('list', () =>
        listAnswer([listed('scan-m', { rootFolderPath: '/music' }), listed('scan-a')]),
      )

      await t.jobs.resync(() => true)

      expect(t.jobs.jobs.map((job) => [job.jobExternalId, job.rootFolderId]).sort()).toEqual([
        ['scan-a', 1],
        ['scan-m', 3],
      ])
    })

    it('fails when the folders cannot be reloaded, with the scans it had untouched', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.onReloadFolders(async () => {
        throw new Error('folders down')
      })
      t.answers.query.set('list', () =>
        listAnswer([listed('scan-m', { rootFolderPath: '/music' })]),
      )

      await expect(t.jobs.resync(() => true)).rejects.toThrow('folders down')

      expect(t.jobs.jobs.map((job) => job.jobExternalId)).toEqual(['scan-a'])
    })

    it('leaves out a scan whose folder is still unknown once reloaded (removed since), and goes on', async () => {
      const t = setUp()
      t.answers.query.set('list', () =>
        listAnswer([listed('scan-m', { rootFolderPath: '/music' }), listed('scan-a')]),
      )

      await expect(t.jobs.resync(() => true)).resolves.toBeDefined()

      expect(t.jobs.jobs.map((job) => job.jobExternalId)).toEqual(['scan-a'])
      expect(t.reloads.count).toBe(1)
    })

    it('does not reload the folders when every scan it lists has its folder', async () => {
      const t = setUp()
      t.answers.query.set('list', () => listAnswer([listed('scan-a')]))

      await t.jobs.resync(() => true)

      expect(t.reloads.count).toBe(0)
    })
  })

  describe('a command whose answer comes after a resync replaced the scans', () => {
    const resyncWith = async (t: ReturnType<typeof setUp>, status: string) => {
      t.answers.query.set('list', () =>
        listAnswer([listed('scan-a', { status, eventId: `${BOOT}-1` })], `${BOOT}-1`),
      )
      await t.jobs.resync(() => true)
    }
    const answerOf = (extra: Record<string, unknown>) => ({
      jobExternalId: 'scan-a',
      eventId: `${BOOT}-2`,
      origin: own,
      joinedBy: [],
      acknowledgedBy: null,
      lastChangeBy: own,
      ...extra,
    })

    it('ends the cancel on the scan the tab has now', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.jobs.applyEvent(event(1, { status: 'Processing' }))
      let answer!: (value: unknown) => void
      t.answers.command.set('cancel', () => new Promise((resolve) => (answer = resolve)))

      const canceling = t.jobs.cancel('scan-a')
      await resyncWith(t, 'Processing')
      answer(answerOf({ status: 'Canceled' }))
      await canceling

      expect(t.jobs.jobOf('scan-a')).toMatchObject({ status: 'canceled', canceling: false })
    })

    it('ends the canceling flag on the scan the tab has now when the cancel is refused', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.jobs.applyEvent(event(1, { status: 'Processing' }))
      let refuse!: (reason: Error) => void
      t.answers.command.set('cancel', () => new Promise((_resolve, reject) => (refuse = reject)))

      const canceling = t.jobs.cancel('scan-a')
      await resyncWith(t, 'Processing')
      expect(t.jobs.jobOf('scan-a')!.canceling).toBe(true)
      refuse(new Error('network down'))

      await expect(canceling).rejects.toThrow('network down')
      expect(t.jobs.jobOf('scan-a')!.canceling).toBe(false)
    })

    it('records the acknowledgement on the scan the tab has now', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      let answer!: (value: unknown) => void
      t.answers.command.set('acknowledge', () => new Promise((resolve) => (answer = resolve)))

      const acknowledging = t.jobs.acknowledge('scan-a')
      await resyncWith(t, 'Queued')
      answer(answerOf({ status: 'Queued', acknowledgement: 'recorded', acknowledgedBy: own }))
      await acknowledging

      expect(t.jobs.jobOf('scan-a')!.acknowledgedBy).toEqual(own)
    })

    it('fails the scan the tab has now', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      let answer!: (value: unknown) => void
      t.answers.command.set('fail', () => new Promise((resolve) => (answer = resolve)))

      const failing = t.jobs.fail('scan-a', 'start-unanswered')
      await resyncWith(t, 'Queued')
      answer(answerOf({ status: 'Failed' }))
      await failing

      expect(t.jobs.jobOf('scan-a')).toMatchObject({
        status: 'failed',
        errorReason: 'start-unanswered',
      })
    })
  })
})
