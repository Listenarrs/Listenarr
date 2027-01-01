import { expect, test } from '@playwright/test'
import {
  ARCHIVE,
  INCOMING,
  SCAN_A,
  SCAN_B,
  STRANGER,
  TAB,
  setUp,
  status,
} from '../support/job-event-server-rules-setup.js'
import type { ApiReply } from '../support/api-stubs.js'
import { JobEventServer } from '../support/job-event-server.js'
import { MAX_JOINED_IDS, REPLAY_BUFFER_SIZE } from '../support/job-event-server-model.js'

// The job event server stub is as strict as the backend (UnmatchedScanJobEventHandler, the queue service,
// the dispatcher and the replay buffer): a test that depends on a looser answer would pass here and fail
// against the real server. No browser: the stub is asked directly, as the page's requests reach it.

test.describe('replay', () => {
  const idOf = (server: JobEventServer, count: number) => `${server.bootTimestamp}-${count}`

  test('refuses another boot, malformed ranges and ids that do not exist yet, as invalid_ranges', async () => {
    const t = await setUp()
    await t.server.addScan(INCOMING, 'a', { startedElsewhere: true })
    await t.server.addScan(INCOMING, 'b', { startedElsewhere: true })
    const id = (count: number) => idOf(t.server, count)

    const boot = await t.replay([{ after: `1-0` }])
    const none = await t.replay([])
    const malformed = await t.replay([{ after: 'nonsense' }])
    const backwards = await t.replay([{ after: id(1), until: id(0) }])
    const beyond = await t.replay([{ after: id(9) }])

    expect(status(boot)).toBe(410)
    expect(boot.body.code).toBe('boot_mismatch')
    for (const reply of [none, malformed, backwards, beyond]) {
      expect(status(reply)).toBe(400)
      expect(reply.body.code).toBe('invalid_ranges')
    }
  })

  test('refuses more events than the limit, counted from the ids, and more ranges than the server takes', async () => {
    const t = await setUp()
    t.server.eventReplayLimit = 3
    for (let at = 0; at < 6; at++)
      await t.server.addScan(INCOMING, `s${at}`, { startedElsewhere: true })
    const id = (count: number) => idOf(t.server, count)

    const tooMany = await t.replay([{ after: id(0) }])
    const withinLimit = await t.replay([{ after: id(3) }])
    const manyRanges = await t.replay(
      // Each asks for no event: only their number is too many
      Array.from({ length: 21 }, () => ({ after: id(0), until: id(1) })),
    )

    expect(status(tooMany)).toBe(422)
    expect(tooMany.body.code).toBe('replay_limit_exceeded')
    expect(status(withinLimit)).toBe(200)
    expect(withinLimit.body.events).toHaveLength(2)
    expect(status(manyRanges)).toBe(422)
  })

  // The buffer holds the last REPLAY_BUFFER_SIZE events: a range that starts before them cannot be replayed
  test('refuses a range from before the events the buffer still holds, as events_unavailable', async () => {
    const t = await setUp()
    t.server.eventReplayLimit = REPLAY_BUFFER_SIZE * 2
    const scan = await t.server.addScan(INCOMING, 'held', { startedElsewhere: true })
    for (let sent = 1; sent < REPLAY_BUFFER_SIZE + 10; sent++) scan.run()
    await t.server.idle()

    const tooOld = await t.replay([{ after: idOf(t.server, 3) }])
    const held = await t.replay([{ after: idOf(t.server, 20) }])

    expect(status(tooOld)).toBe(410)
    expect(tooOld.body.code).toBe('events_unavailable')
    expect(status(held)).toBe(200)
    expect((held.body.events as unknown[]).length).toBe(REPLAY_BUFFER_SIZE + 9 - 20)
  })

  test('refuses a range that holds an event the server lost, and replays the ones that do not', async () => {
    const t = await setUp()
    const scan = await t.server.addScan(INCOMING, 'held', { startedElsewhere: true })
    for (let sent = 1; sent < 5; sent++) scan.run()
    await t.server.idle()
    t.server.loseEvents(3, 4)

    const across = await t.replay([{ after: idOf(t.server, 1) }])
    const after = await t.replay([{ after: idOf(t.server, 3) }])

    expect(status(across)).toBe(410)
    expect(across.body.code).toBe('events_unavailable')
    expect(status(after)).toBe(200)
  })
})

test.describe('a list that names an older latest event', () => {
  const list = (server: JobEventServer) =>
    server.query({
      method: 'POST',
      url: '/api/v1/job-events/queries',
      headers: {},
      body: { jobType: 'UnmatchedScan', query: 'list', payload: {} },
    }) as ApiReply & { body: { latestEventId: string | null; jobs: unknown[] } }

  test('names the event it was frozen at while the scans it lists are the current ones', async () => {
    const { server, ownScan } = await setUp()
    await ownScan('first')
    const frozenAt = (await list(server)).body.latestEventId
    server.freezeListedLatestEventId()

    await ownScan('second', SCAN_B, ARCHIVE)
    const frozen = (await list(server)).body

    expect(frozen.latestEventId).toBe(frozenAt)
    expect(frozen.jobs).toHaveLength(2)
  })

  test('names the latest event again once it is let go', async () => {
    const { server, ownScan } = await setUp()
    await ownScan('first')
    server.freezeListedLatestEventId()
    await ownScan('second', SCAN_B, ARCHIVE)

    server.unfreezeListedLatestEventId()

    expect((await list(server)).body.latestEventId).toBe(server.latestEventIdNow)
  })
})

// The id a tab's start joined another scan with is the tab's own: failing it gives up that start, not the
// scan, which others share (rev 26). Asking about it answers that id, naming the scan
test.describe('an id a start joined a scan with', () => {
  const ORIGIN = { browserId: '55555555-5555-4555-8555-555555555555', sessionId: TAB }
  const THEIRS = 'started-elsewhere-theirs'
  const PAGE_REASON = 'start-unanswered'

  async function joined() {
    const t = await setUp()
    const scan = await t.server.addScan(INCOMING, 'theirs', {
      startedElsewhere: true,
      startedBy: ORIGIN,
    })
    await t.send('start', { rootFolderId: INCOMING, jobExternalId: SCAN_A })
    return { ...t, scan }
  }

  const scanStatus = (t: Awaited<ReturnType<typeof joined>>) =>
    (
      (
        t.server.query({
          method: 'POST',
          url: '/api/v1/job-events/queries',
          headers: {},
          body: { jobType: 'UnmatchedScan', query: 'list', payload: {} },
        }) as ApiReply & { body: { jobs: Array<{ jobExternalId: string; status: string }> } }
      ).body.jobs.find((job) => job.jobExternalId === THEIRS) ?? { status: 'gone' }
    ).status

  for (const command of ['cancel', 'acknowledge'] as const)
    test(`answers a ${command} of the joined id with that id, naming the scan`, async () => {
      const t = await joined()

      const answer = await t.send(command, { jobExternalId: SCAN_A })

      expect(answer.body).toMatchObject({ jobExternalId: SCAN_A, scanJobExternalId: THEIRS })
    })

  test('keeps the ids of 100 joiners: the 101st is answered joined and not kept', async () => {
    const t = await setUp()
    await t.server.addScan(INCOMING, 'theirs', { startedElsewhere: true, startedBy: ORIGIN })
    const ids: string[] = []
    for (let joiner = 0; joiner <= MAX_JOINED_IDS; joiner++) {
      ids.push(crypto.randomUUID())
      const answer = await t.send(
        'start',
        { rootFolderId: INCOMING, jobExternalId: ids[joiner] },
        { sessionId: crypto.randomUUID() },
      )
      expect(answer.body).toMatchObject({ outcome: 'joined' })
    }

    const asked = (id: string) => t.ask('results', { jobExternalId: id })

    expect(status(asked(ids[MAX_JOINED_IDS - 1]!))).toBe(200)
    expect(status(asked(ids[MAX_JOINED_IDS]!))).toBe(404)
  })

  test('forgets the ids recorded before a start when it restarts', async () => {
    const t = await setUp()
    await t.send('cancel', { jobExternalId: SCAN_B })
    expect(status(t.ask('results', { jobExternalId: SCAN_B }))).toBe(200)

    await t.server.restart()

    expect(status(t.ask('results', { jobExternalId: SCAN_B }))).toBe(404)
  })

  for (const [who, sender] of [
    ['the tab that joined', {}],
    ['the tab that started the scan', ORIGIN],
  ] as const)
    test(`fail by ${who} ends only that id: recorded Failed naming the scan, the scan running, no event`, async () => {
      const t = await joined()
      const eventsBefore = t.server.eventCount

      const failed = await t.send('fail', { jobExternalId: SCAN_A, reason: PAGE_REASON }, sender)

      expect(status(failed)).toBe(200)
      expect(failed.body).toMatchObject({ jobExternalId: SCAN_A, status: 'Failed' })
      expect(scanStatus(t)).toBe('Processing')
      expect(t.server.eventCount).toBe(eventsBefore)
      const restarted = await t.send(
        'start',
        { rootFolderId: INCOMING, jobExternalId: SCAN_A },
        { resend: true },
      )
      expect(restarted.body).toMatchObject({
        code: 'job_ended',
        details: {
          jobExternalId: SCAN_A,
          scanJobExternalId: THEIRS,
          status: 'Failed',
          errorReason: PAGE_REASON,
        },
      })
    })

  test('fail again answers Failed from the same record', async () => {
    const t = await joined()
    await t.send('fail', { jobExternalId: SCAN_A, reason: PAGE_REASON })

    const again = await t.send('fail', { jobExternalId: SCAN_A, reason: PAGE_REASON })

    expect(status(again)).toBe(200)
    expect(again.body).toMatchObject({ jobExternalId: SCAN_A, status: 'Failed' })
  })

  test('fail by a browser that is neither is refused, and the id stays joined', async () => {
    const t = await joined()

    const refused = await t.send('fail', { jobExternalId: SCAN_A, reason: PAGE_REASON }, STRANGER)

    expect(status(refused)).toBe(403)
    expect(refused.body.code).toBe('not_a_participant')
    const restarted = await t.send('start', { rootFolderId: INCOMING, jobExternalId: SCAN_A })
    expect(restarted.body.outcome).toBe('joined')
  })

  test('cancel under it still cancels the scan', async () => {
    const t = await joined()

    const canceled = await t.send('cancel', { jobExternalId: SCAN_A })

    expect(canceled.body.status).toBe('Canceled')
    expect(scanStatus(t)).toBe('Canceled')
  })

  test('results asked under it answer that id and name the scan, held or dropped', async () => {
    const t = await joined()

    const held = await t.ask('results', { jobExternalId: SCAN_A })
    const own = await t.ask('results', { jobExternalId: THEIRS })
    t.scan.finish([])
    t.scan.replace(SCAN_B)
    await t.server.idle()
    const dropped = await t.ask('results', { jobExternalId: SCAN_A })

    expect(held.body).toMatchObject({ jobExternalId: SCAN_A, scanJobExternalId: THEIRS })
    expect(own.body.jobExternalId).toBe(THEIRS)
    expect(own.body.scanJobExternalId).toBeUndefined()
    expect(dropped.body).toMatchObject({
      jobExternalId: SCAN_A,
      scanJobExternalId: THEIRS,
      status: 'Replaced',
    })
  })

  test('results asked under it once it failed answer its record, naming the scan', async () => {
    const t = await joined()
    await t.send('fail', { jobExternalId: SCAN_A, reason: PAGE_REASON })

    const record = await t.ask('results', { jobExternalId: SCAN_A })

    expect(record.body).toMatchObject({
      jobExternalId: SCAN_A,
      scanJobExternalId: THEIRS,
      status: 'Failed',
      errorReason: PAGE_REASON,
      items: [],
    })
  })
})

test.describe('the events the server sends', () => {
  // A page whose hub takes as long as the test lets it to be told each event
  function gatedPage() {
    const delivered: string[] = []
    let open: () => void = () => undefined
    let gate: Promise<void> = Promise.resolve()
    let active = 0
    let mostAtOnce = 0
    return {
      delivered,
      mostAtOnce: () => mostAtOnce,
      close: () => {
        gate = new Promise<void>((resolve) => (open = resolve))
      },
      open: () => open(),
      pusher: {
        push: async (_name: string, event: unknown) => {
          mostAtOnce = Math.max(mostAtOnce, ++active)
          await gate
          delivered.push((event as { eventId: string }).eventId)
          active--
        },
        drop: async () => undefined,
      },
    }
  }
  const ticks = async () => {
    for (let tick = 0; tick < 10; tick++) await Promise.resolve()
  }

  test('are told one after another, in the order the controls were called', async () => {
    const { server } = await setUp()
    const page = gatedPage()
    server.attach(page.pusher)
    const scan = await server.addScan(INCOMING, 'held', { startedElsewhere: true })
    page.delivered.length = 0
    page.close()

    scan.finish([])
    scan.replace(SCAN_B)
    scan.expire()
    page.open()
    await server.idle()

    expect(page.delivered).toEqual([1, 2, 3].map((count) => `${server.bootTimestamp}-${count}`))
    expect(page.mostAtOnce()).toBe(1)
  })

  test('idle waits for an event a control sent after idle was asked for', async () => {
    const { server } = await setUp()
    const page = gatedPage()
    server.attach(page.pusher)
    const scan = await server.addScan(INCOMING, 'held', { startedElsewhere: true })
    page.delivered.length = 0
    page.close()

    scan.finish([])
    const settled = server.idle().then(() => page.delivered.length)
    scan.replace(SCAN_B)
    page.open()

    expect(await settled).toBe(2)
  })

  test('go on to the other pages when a page cannot be told (its socket is closed)', async () => {
    const { server } = await setUp()
    const closed = {
      push: async () => {
        throw new Error('the socket is closed')
      },
      drop: async () => undefined,
    }
    const open = gatedPage()
    server.attach(closed)
    server.attach(open.pusher)
    const scan = await server.addScan(INCOMING, 'held', { startedElsewhere: true })

    scan.finish([])
    await server.idle()

    expect(open.delivered).toHaveLength(2)
  })

  test('idle waits for a command that is being answered, and for the events it sent', async () => {
    const { server, send } = await setUp()
    const page = gatedPage()
    server.attach(page.pusher)
    await server.addScan(INCOMING, 'held', { startedElsewhere: true })
    page.close()
    let idle = false

    const answered = send('cancel', { jobExternalId: 'started-elsewhere-held' })
    void server.idle().then(() => (idle = true))
    await ticks()
    expect(idle).toBe(false)
    page.open()
    await answered
    await server.idle()

    expect(idle).toBe(true)
  })

  test('idle does not wait for an answer the test holds back on purpose', async () => {
    const { server, send } = await setUp()
    let release!: () => void
    await server.addScan(INCOMING, 'held', {
      startedElsewhere: true,
      holdCancelUntil: new Promise<void>((resolve) => (release = resolve)),
    })

    const answered = send('cancel', { jobExternalId: 'started-elsewhere-held' })
    await server.idle()
    release()

    expect(status(await answered)).toBe(200)
  })
})
