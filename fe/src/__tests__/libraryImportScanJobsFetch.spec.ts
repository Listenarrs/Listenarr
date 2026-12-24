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
import { BOOT, other, event, queued, setUp, listed, listAnswer } from './support/scanJobsSetup'

describe('the scans of a tab, fetched from scratch', () => {
  beforeEach(() => sessionStorage.clear())

  it('replaces what it has with the server list, and reports where the server events stand', async () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0, {}, { jobExternalId: 'gone' }))
    t.answers.query.set('list', () => listAnswer([listed('scan-a')]))

    const answer = await t.jobs.resync(() => true)

    expect(answer).toEqual({
      latestEventId: `${BOOT}-9`,
      bootTimestamp: BOOT,
      eventReplayLimit: 300,
    })
    expect(t.jobs.jobs.map((job) => job.jobExternalId)).toEqual(['scan-a'])
    expect(t.jobs.jobOf('scan-a')).toMatchObject({
      status: 'done',
      rootFolderId: 1,
      itemCount: 2,
      origin: other,
      eventId: `${BOOT}-4`,
    })
  })

  it('does not apply an event the list already holds, and applies a newer one', async () => {
    const t = setUp()
    t.answers.query.set('list', () => listAnswer([listed('scan-a', { status: 'Processing' })]))
    await t.jobs.resync(() => true)

    t.jobs.applyEvent(event(3, { status: 'Failed', error: 'x' }))
    expect(t.jobs.jobOf('scan-a')!.status).toBe('running')

    t.jobs.applyEvent(event(6, { status: 'Completed', count: 1 }))
    expect(t.jobs.jobOf('scan-a')!.status).toBe('done')
  })

  // The end of a scan the tab knew, found by the fetch (the events were missed), is news to the page that
  // started it: it reads the results then. A scan the tab never knew stays no news.
  it('tells the end of a scan it knew as a change, not as one found at open', async () => {
    const t = setUp()
    t.answers.query.set('list', () => listAnswer([listed('scan-a', { status: 'Processing' })]))
    await t.jobs.resync(() => true)
    t.changes.length = 0
    t.answers.query.set('list', () =>
      listAnswer([listed('scan-a'), listed('scan-new', { status: 'Completed' })]),
    )

    await t.jobs.resync(() => true)

    const end = t.changes.find(({ job }) => job.jobExternalId === 'scan-a')
    expect(end).toMatchObject({
      before: { status: 'running' },
      job: { status: 'done', foundAtOpen: false },
    })
    expect(t.changes.some(({ job }) => job.jobExternalId === 'scan-new')).toBe(false)
  })

  it('keeps the cancel this tab has on its way over a resync', async () => {
    const t = setUp()
    t.answers.query.set('list', () => listAnswer([listed('scan-a', { status: 'Processing' })]))
    await t.jobs.resync(() => true)
    t.jobs.jobOf('scan-a')!.canceling = true

    await t.jobs.resync(() => true)

    expect(t.jobs.jobOf('scan-a')!.canceling).toBe(true)
  })

  it('keeps in its history the scans it saw end, after the server dropped them, and across a reload', async () => {
    const first = setUp()
    first.jobs.applyEvent(queued(0))
    first.jobs.applyEvent(event(1, { status: 'Completed', count: 3 }))
    first.answers.query.set('list', () => listAnswer([]))

    await first.jobs.resync(() => true)
    expect(first.jobs.jobs.map((job) => job.jobExternalId)).toEqual(['scan-a'])

    // The same tab, reloaded: its session storage is still there
    const reloaded = setUp()
    reloaded.answers.query.set('list', () => listAnswer([]))
    await reloaded.jobs.resync(() => true)
    // The server dropped it (a restart, an expiry): its results are gone, and the history says so
    expect(reloaded.jobs.jobOf('scan-a')).toMatchObject({ status: 'expired', itemCount: 3 })
  })

  it('keeps a failed or canceled scan it saw end as it ended, though the server dropped it', async () => {
    const first = setUp()
    first.jobs.applyEvent(queued(0, {}, { jobExternalId: 'failed-one' }))
    first.jobs.applyEvent(
      event(
        1,
        { status: 'Failed', error: 'x', errorReason: 'scan-failed' },
        { jobExternalId: 'failed-one' },
      ),
    )
    first.jobs.applyEvent(queued(2, {}, { jobExternalId: 'canceled-one' }))
    first.jobs.applyEvent(
      event(3, { status: 'Canceled', canceled: true }, { jobExternalId: 'canceled-one' }),
    )
    first.answers.query.set('list', () => listAnswer([]))

    await first.jobs.resync(() => true)

    expect(first.jobs.jobOf('failed-one')!.status).toBe('failed')
    expect(first.jobs.jobOf('canceled-one')!.status).toBe('canceled')
  })

  it('keeps the ten newest scans it saw end, no more', async () => {
    const t = setUp()
    for (let index = 0; index < 12; index++) {
      const id = `ended-${index}`
      t.jobs.applyEvent(
        queued(
          index * 2,
          { startedAt: `2026-12-14T10:${String(index).padStart(2, '0')}:00Z` },
          { jobExternalId: id },
        ),
      )
      t.jobs.applyEvent(
        event(index * 2 + 1, { status: 'Completed', count: 1 }, { jobExternalId: id }),
      )
    }
    t.answers.query.set('list', () => listAnswer([]))

    await t.jobs.resync(() => true)

    expect(t.jobs.jobs.map((job) => job.jobExternalId)).toEqual(
      Array.from({ length: 10 }, (_, index) => `ended-${11 - index}`),
    )
  })

  it('does not keep the scans of a tab the server still lists, nor one it never saw end', async () => {
    const t = setUp()
    t.jobs.applyEvent(queued(0))
    t.answers.query.set('list', () => listAnswer([]))

    await t.jobs.resync(() => true)

    // It was running when the tab saw it, and the server no longer has it: nothing to show
    expect(t.jobs.jobs).toHaveLength(0)
  })
})
