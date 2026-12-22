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
import { BOOT, own, other, queued, setUp, refusal } from './support/scanJobsSetup'

describe('the commands of a tab', () => {
  beforeEach(() => sessionStorage.clear())

  describe('fail', () => {
    it('is a refusal, only logged, when the tab is no participant of the scan', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0, {}, { origin: other }))
      t.answers.command.set('fail', () => {
        throw refusal(403, 'not_a_participant')
      })

      await expect(t.jobs.fail('scan-a', 'start-unanswered')).resolves.toBeUndefined()
      expect(t.jobs.jobOf('scan-a')).toMatchObject({ status: 'queued' })
    })

    it('still gives another failure of the command to its caller', async () => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.answers.command.set('fail', () => {
        throw new Error('network down')
      })

      await expect(t.jobs.fail('scan-a', 'start-unanswered')).rejects.toThrow('network down')
    })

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
