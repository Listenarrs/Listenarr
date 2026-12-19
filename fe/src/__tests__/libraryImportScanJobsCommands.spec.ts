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
import { ScanStartRefused } from '@/stores/libraryImportScanJobs'
import {
  BOOT,
  own,
  ownOtherTab,
  other,
  event,
  queued,
  setUp,
  startAnswer,
  refusal,
} from './support/scanJobsSetup'

describe('the commands of a tab', () => {
  beforeEach(() => sessionStorage.clear())

  describe('start', () => {
    it('sends the folder and a new scan id, and has the scan running from the answer', async () => {
      const t = setUp()
      t.answers.command.set('start', () => startAnswer())

      const started = await t.jobs.start(1)

      expect(t.commands).toEqual([
        { command: 'start', payload: { rootFolderId: 1, jobExternalId: 'new-job-1' } },
      ])
      expect(started).toMatchObject({ outcome: 'started', job: { jobExternalId: 'new-job-1' } })
      expect(t.jobs.jobOf('new-job-1')).toMatchObject({
        status: 'running',
        rootFolderId: 1,
        origin: own,
        eventId: `${BOOT}-7`,
        lastChangeOwn: true,
      })
    })

    it('sends the scan id the page made when it is given one, to know the scan while it starts', async () => {
      const t = setUp()
      t.answers.command.set('start', () => startAnswer({ jobExternalId: 'made-by-page' }))

      await t.jobs.start(1, 'made-by-page')

      expect(t.commands).toEqual([
        { command: 'start', payload: { rootFolderId: 1, jobExternalId: 'made-by-page' } },
      ])
    })

    it('waits behind the job ahead of it when the server queued the scan', async () => {
      const t = setUp()
      t.answers.command.set('start', () =>
        startAnswer({
          outcome: 'queued',
          blockedBy: { rootFolderPath: '/archive', startedAt: '2026-12-14T09:59:00Z' },
        }),
      )

      await t.jobs.start(1)

      expect(t.jobs.jobOf('new-job-1')).toMatchObject({
        status: 'queued',
        blockedBy: { rootFolderPath: '/archive', startedAt: '2026-12-14T09:59:00Z' },
      })
    })

    it('follows the scan of its folder that its start joined, which has another id', async () => {
      const t = setUp()
      t.answers.command.set('start', () =>
        startAnswer({
          jobExternalId: 'their-scan',
          outcome: 'joined',
          origin: other,
          joinedBy: [own],
        }),
      )

      const joined = await t.jobs.start(1)

      expect(joined).toMatchObject({ outcome: 'joined', job: { jobExternalId: 'their-scan' } })
      expect(t.jobs.jobOf('new-job-1')).toBeUndefined()
      expect(t.jobs.jobOf('their-scan')).toMatchObject({ origin: other, joinedBy: [own] })
    })

    it('adds this browser to the scan it joined that the tab already knew from the server', async () => {
      const t = setUp()
      t.jobs.applyEvent(
        queued(3, { status: 'Processing' }, { jobExternalId: 'their-scan', origin: other }),
      )
      t.answers.command.set('start', () =>
        startAnswer({
          jobExternalId: 'their-scan',
          outcome: 'joined',
          eventId: `${BOOT}-4`,
          origin: other,
          joinedBy: [own],
        }),
      )

      await t.jobs.start(1)

      expect(t.jobs.jobOf('their-scan')).toMatchObject({ joinedBy: [own], eventId: `${BOOT}-4` })
    })

    it('lists the scan it learnt last first, when two started at the same moment', () => {
      const t = setUp()

      t.jobs.applyEvent(queued(0, {}, { jobExternalId: 'first' }))
      t.jobs.applyEvent(queued(1, {}, { jobExternalId: 'second' }))

      expect(t.jobs.jobs.map((job) => job.jobExternalId)).toEqual(['second', 'first'])
    })

    it('keeps the newer state an event gave the scan before the answer came', async () => {
      const t = setUp()
      t.answers.command.set('start', () => {
        // The server's events beat the answer to the page
        t.jobs.applyEvent(queued(8, {}, { jobExternalId: 'new-job-1', origin: own }))
        t.jobs.applyEvent(
          event(9, { status: 'Completed', count: 4 }, { jobExternalId: 'new-job-1' }),
        )
        return startAnswer({ eventId: `${BOOT}-7` })
      })

      await t.jobs.start(1)

      expect(t.jobs.jobOf('new-job-1')).toMatchObject({ status: 'done', eventId: `${BOOT}-9` })
    })

    it.each([
      [404, 'root_folder_not_found'],
      [409, 'root_folder_scan_unavailable'],
      [409, 'job_id_conflict'],
      [409, 'job_ended'],
    ])(
      'is refused with the code of the server (%s %s), and makes no scan',
      async (status, code) => {
        const t = setUp()
        t.answers.command.set('start', () => {
          throw refusal(status, code)
        })

        await expect(t.jobs.start(1)).rejects.toBeInstanceOf(ScanStartRefused)
        await expect(t.jobs.start(1)).rejects.toMatchObject({ code })
        expect(t.jobs.jobs).toHaveLength(0)
      },
    )

    it('does not ask the server for a folder the page does not have', async () => {
      const t = setUp()

      await expect(t.jobs.start(99)).rejects.toMatchObject({ code: 'root_folder_not_found' })
      expect(t.commands).toHaveLength(0)
    })

    it('does not make a scan out of a failure that is no refusal', async () => {
      const t = setUp()
      t.answers.command.set('start', () => {
        throw new Error('network down')
      })

      await expect(t.jobs.start(1)).rejects.toThrow('network down')
      expect(t.jobs.jobs).toHaveLength(0)
    })
  })

  describe('cancel', () => {
    async function runningScan() {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.jobs.applyEvent(event(1, { status: 'Processing' }))
      return t
    }

    it('says it is canceling at once, and the server answer ends it', async () => {
      const t = await runningScan()
      let seenWhileSending = false
      t.answers.command.set('cancel', () => {
        seenWhileSending = t.jobs.jobOf('scan-a')!.canceling
        return {
          jobExternalId: 'scan-a',
          status: 'Canceled',
          eventId: `${BOOT}-2`,
          origin: own,
          joinedBy: [],
          acknowledgedBy: null,
          lastChangeBy: own,
        }
      })

      await t.jobs.cancel('scan-a')

      expect(seenWhileSending).toBe(true)
      expect(t.commands).toEqual([{ command: 'cancel', payload: { jobExternalId: 'scan-a' } }])
      expect(t.jobs.jobOf('scan-a')).toMatchObject({ status: 'canceled', canceling: false })
    })

    it('is no longer canceling when the cancel could not be sent, and says why', async () => {
      const t = await runningScan()
      t.answers.command.set('cancel', () => {
        throw new Error('network down')
      })

      await expect(t.jobs.cancel('scan-a')).rejects.toThrow('network down')
      expect(t.jobs.jobOf('scan-a')).toMatchObject({ status: 'running', canceling: false })
    })

    it('leaves a scan the server answers is already over as the server says', async () => {
      const t = await runningScan()
      t.answers.command.set('cancel', () => ({
        jobExternalId: 'scan-a',
        status: 'Completed',
        eventId: `${BOOT}-2`,
        origin: own,
        joinedBy: [],
        acknowledgedBy: null,
        lastChangeBy: null,
      }))

      await t.jobs.cancel('scan-a')

      expect(t.jobs.jobOf('scan-a')).toMatchObject({ status: 'done', canceling: false })
    })
  })

  describe('queue my scan', () => {
    it('sends the answer, and records who answered', async () => {
      const t = setUp()
      t.jobs.applyEvent(
        queued(0, { blockedBy: { rootFolderPath: '/archive', startedAt: '2026-12-14T09:59:00Z' } }),
      )
      t.answers.command.set('acknowledge', () => ({
        jobExternalId: 'scan-a',
        status: 'Queued',
        acknowledgement: 'recorded',
        eventId: `${BOOT}-1`,
        origin: own,
        joinedBy: [],
        acknowledgedBy: own,
        lastChangeBy: own,
      }))

      await t.jobs.acknowledge('scan-a')

      expect(t.commands).toEqual([{ command: 'acknowledge', payload: { jobExternalId: 'scan-a' } }])
      expect(t.jobs.jobOf('scan-a')).toMatchObject({ acknowledgedBy: own, status: 'queued' })
    })
  })

  describe('what a scan waited behind, once the user answered', () => {
    const behind = { rootFolderPath: '/archive', startedAt: '2026-12-14T09:59:00Z' }

    it('is kept from the answer to Queue my scan, for the Jobs page to say what it waited for', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0, { blockedBy: behind }))
      t.answers.command.set('acknowledge', () => ({
        jobExternalId: 'scan-a',
        status: 'Queued',
        eventId: `${BOOT}-1`,
        origin: own,
        joinedBy: [],
        acknowledgedBy: own,
        lastChangeBy: own,
      }))

      await t.jobs.acknowledge('scan-a')

      expect(t.jobs.jobOf('scan-a')!.waitedBehind).toBe('/archive')
    })

    it('is kept from the event that says another tab answered', () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0, { blockedBy: behind }))

      t.jobs.applyEvent(
        event(1, { status: 'Queued', blockedBy: behind, acknowledgedBy: ownOtherTab }),
      )

      expect(t.jobs.jobOf('scan-a')!.waitedBehind).toBe('/archive')
    })

    it('is not set while nobody answered and the scan stays queued', () => {
      const t = setUp()

      t.jobs.applyEvent(queued(0, { blockedBy: behind }))

      expect(t.jobs.jobOf('scan-a')!.waitedBehind).toBeNull()
    })
  })

  describe('fail', () => {
    it('reports a scan the page gave up on, with its reason, and has it failed', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.answers.command.set('fail', () => ({
        jobExternalId: 'scan-a',
        status: 'Failed',
        eventId: `${BOOT}-1`,
        origin: own,
        joinedBy: [],
        acknowledgedBy: null,
        lastChangeBy: own,
      }))

      await t.jobs.fail('scan-a', 'start-unanswered')

      expect(t.commands).toEqual([
        { command: 'fail', payload: { jobExternalId: 'scan-a', reason: 'start-unanswered' } },
      ])
      expect(t.jobs.jobOf('scan-a')).toMatchObject({
        status: 'failed',
        errorReason: 'start-unanswered',
      })
    })
  })
})
