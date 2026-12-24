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
import {
  BOOT,
  event,
  listAnswer,
  listed,
  queued,
  setUp,
  startAnswer,
} from './support/scanJobsSetup'

const NEWER_BOOT = BOOT + 60_000

// A scan the tab held as active that a restarted server no longer lists is lost with its memory: the tab
// says it failed, with its own reason (the server has nothing to say about a scan it never knew)
describe('the scans of a tab when the server restarted', () => {
  beforeEach(() => sessionStorage.clear())

  it.each([
    ['running', () => event(1, { status: 'Processing' })],
    ['queued', () => queued(0)],
  ])(
    'ends a %s scan the new boot does not list as failed, and tells it as an end',
    async (_state, last) => {
      const t = setUp()
      t.jobs.applyEvent(queued(0))
      t.jobs.applyEvent(last())
      t.changes.length = 0
      t.answers.query.set('list', () => listAnswer([], `${NEWER_BOOT}-0`, NEWER_BOOT))

      await t.jobs.resync(() => true)

      expect(t.jobs.jobOf('scan-a')).toMatchObject({
        status: 'failed',
        errorReason: 'server-restarted',
        canceling: false,
      })
      expect(t.jobs.jobOf('scan-a')!.finishedAt).not.toBeNull()
      expect(t.changes).toHaveLength(1)
      expect(t.changes[0]).toMatchObject({
        before: { status: expect.stringMatching(/queued|running/) },
        job: { status: 'failed', foundAtOpen: false },
      })
    },
  )

  it('leaves a scan the new boot lists as the list says', async () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0))
    t.answers.query.set('list', () =>
      listAnswer([listed('scan-a', { status: 'Processing' })], `${NEWER_BOOT}-0`, NEWER_BOOT),
    )

    await t.jobs.resync(() => true)

    expect(t.jobs.jobOf('scan-a')!.status).toBe('running')
  })

  it("fails a scan known only from its start's answer too, by the boot of the last fetch", async () => {
    const t = setUp()
    t.answers.query.set('list', () => listAnswer([]))
    await t.jobs.resync(() => true)
    t.answers.command.set('start', () => startAnswer({ eventId: null }))
    await t.jobs.start(1)
    t.answers.query.set('list', () => listAnswer([], `${NEWER_BOOT}-0`, NEWER_BOOT))

    await t.jobs.resync(() => true)

    expect(t.jobs.jobOf('new-job-1')).toMatchObject({
      status: 'failed',
      errorReason: 'server-restarted',
    })
  })

  it('keeps the scan it failed over the next resyncs, and over a reload', async () => {
    const first = setUp()
    first.jobs.applyEvent(queued(0))
    first.answers.query.set('list', () => listAnswer([], `${NEWER_BOOT}-0`, NEWER_BOOT))
    await first.jobs.resync(() => true)

    await first.jobs.resync(() => true)
    expect(first.jobs.jobOf('scan-a')).toMatchObject({
      status: 'failed',
      errorReason: 'server-restarted',
    })

    const reloaded = setUp()
    reloaded.answers.query.set('list', () => listAnswer([], `${NEWER_BOOT}-0`, NEWER_BOOT))
    await reloaded.jobs.resync(() => true)
    expect(reloaded.jobs.jobOf('scan-a')).toMatchObject({
      status: 'failed',
      errorReason: 'server-restarted',
    })
  })

  it("does not take the boot of the previous user's last fetch for the next user's", async () => {
    const t = setUp()
    t.answers.query.set('list', () => listAnswer([]))
    await t.jobs.resync(() => true)
    t.jobs.reset()
    t.answers.command.set('start', () => startAnswer({ eventId: null }))
    await t.jobs.start(1)
    t.answers.query.set('list', () => listAnswer([], `${NEWER_BOOT}-0`, NEWER_BOOT))

    await t.jobs.resync(() => true)

    expect(t.jobs.jobOf('new-job-1')?.status).not.toBe('failed')
  })

  it('never fails a scan on a resync of the same boot', async () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0))
    t.answers.query.set('list', () => listAnswer([]))

    await t.jobs.resync(() => true)

    expect(t.jobs.jobOf('scan-a')?.status).not.toBe('failed')
  })

  it('does not call a finished scan failed: its results went with the restart', async () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0))
    t.jobs.applyEvent(event(1, { status: 'Completed', count: 2 }))
    t.answers.query.set('list', () => listAnswer([], `${NEWER_BOOT}-0`, NEWER_BOOT))

    await t.jobs.resync(() => true)

    expect(t.jobs.jobOf('scan-a')!.status).toBe('expired')
  })
})
