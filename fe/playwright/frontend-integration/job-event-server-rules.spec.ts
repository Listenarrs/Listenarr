import { expect, test } from '@playwright/test'
import {
  ARCHIVE,
  INCOMING,
  OTHER_TAB,
  SCAN_A,
  SCAN_B,
  STRANGER,
  TAB,
  setUp,
  status,
} from '../support/job-event-server-rules-setup.js'

// The job event server stub is as strict as the backend (UnmatchedScanJobEventHandler, the queue service,
// the dispatcher and the replay buffer): a test that depends on a looser answer would pass here and fail
// against the real server. No browser: the stub is asked directly, as the page's requests reach it.

test.describe('the envelope of a command', () => {
  test('refuses a browser id or a tab id that is empty or not a UUID, naming the field', async () => {
    const { send } = await setUp()
    for (const [field, bad] of [
      ['browserId', ''],
      ['browserId', 'browser-own'],
      ['sessionId', ''],
      ['sessionId', 'tab-own'],
    ] as const) {
      const reply = await send('cancel', { jobExternalId: SCAN_A }, { [field]: bad })
      expect(status(reply), `${field} ${bad}`).toBe(400)
      expect(reply.body.code).toBe('invalid_payload')
      expect(reply.body.fieldErrors).toEqual([{ field, message: 'Must be a UUID.' }])
    }
  })

  test('refuses an empty job id', async () => {
    const { send } = await setUp()

    const reply = await send('cancel', { jobExternalId: '' })

    expect(status(reply)).toBe(400)
    expect(reply.body).toMatchObject({
      code: 'invalid_payload',
      fieldErrors: [{ field: 'jobExternalId' }],
    })
  })

  test('refuses a resend flag that is null: it is true or false', async () => {
    const { send } = await setUp()

    const reply = await send('cancel', { jobExternalId: SCAN_A }, { resend: null })

    expect(status(reply)).toBe(400)
    expect(reply.body).toMatchObject({
      code: 'invalid_payload',
      fieldErrors: [{ field: 'resend' }],
    })
  })

  test('writes the ids of the browser and the tab in lower case, as the server does', async () => {
    const { send, ownScan } = await setUp()
    await ownScan('own')
    const browserId = 'ABCDEFAB-ABCD-4BCD-8BCD-ABCDEFABCDEF'
    const sessionId = 'FEDCBAFE-DCBA-4CBA-8CBA-FEDCBAFEDCBA'

    const answer = await send('acknowledge', { jobExternalId: SCAN_A }, { browserId, sessionId })

    expect(answer.body).toMatchObject({
      acknowledgedBy: { browserId: browserId.toLowerCase(), sessionId: sessionId.toLowerCase() },
    })
  })

  test('refuses a fail reason the page may not send, and takes the one it may', async () => {
    const { send, ownScan } = await setUp()
    await ownScan('own')

    const refused = await send('fail', { jobExternalId: SCAN_A, reason: 'scan-failed' })
    const missing = await send('fail', { jobExternalId: SCAN_A })
    const accepted = await send('fail', { jobExternalId: SCAN_A, reason: 'start-unanswered' })

    for (const reply of [refused, missing]) {
      expect(status(reply)).toBe(400)
      expect(reply.body).toMatchObject({
        code: 'invalid_payload',
        fieldErrors: [{ field: 'reason' }],
      })
    }
    expect(status(accepted)).toBe(200)
    expect(accepted.body.status).toBe('Failed')
  })
})

test.describe('acknowledge', () => {
  test('answers recorded the first time, alreadyRecorded after, from whichever tab', async () => {
    const { send, server } = await setUp()
    await server.addScan(INCOMING, 'held', {
      startedElsewhere: true,
      queuedBehind: { rootFolderPath: '/archive', startedAt: '2026-01-01T00:00:00Z' },
    })
    const id = 'started-elsewhere-held'

    const first = await send('acknowledge', { jobExternalId: id })
    const again = await send('acknowledge', { jobExternalId: id }, { sessionId: OTHER_TAB })

    expect(first.body.acknowledgement).toBe('recorded')
    expect(again.body.acknowledgement).toBe('alreadyRecorded')
    expect(again.body.acknowledgedBy).toMatchObject({ sessionId: TAB })
  })

  test('answers notWaiting for a scan that is over, and not found for an id it never saw', async () => {
    const { send, server } = await setUp()
    const scan = await server.addScan(INCOMING, 'ended', { startedElsewhere: true })
    scan.cancel()
    await expect.poll(() => server.eventCount).toBe(2)

    const over = await send('acknowledge', { jobExternalId: 'started-elsewhere-ended' })
    const unknown = await send('acknowledge', { jobExternalId: SCAN_B })

    expect(status(over)).toBe(200)
    expect(over.body.acknowledgement).toBe('notWaiting')
    expect(status(unknown)).toBe(404)
    expect(unknown.body.code).toBe('job_not_found')
  })
})

test.describe('cancel and fail of an id the server does not know', () => {
  test('are answered 200 with their status, recorded: a start of that id is then refused as ended', async () => {
    const { send } = await setUp()

    const canceled = await send('cancel', { jobExternalId: SCAN_A })
    const failed = await send('fail', { jobExternalId: SCAN_B, reason: 'start-unanswered' })
    const startA = await send('start', { rootFolderId: INCOMING, jobExternalId: SCAN_A })
    const startB = await send('start', {
      rootFolderId: INCOMING,
      jobExternalId: SCAN_B,
    })

    expect(status(canceled)).toBe(200)
    expect(canceled.body).toMatchObject({ jobExternalId: SCAN_A, status: 'Canceled' })
    expect(status(failed)).toBe(200)
    expect(failed.body).toMatchObject({ jobExternalId: SCAN_B, status: 'Failed' })
    expect(status(startA)).toBe(409)
    expect(startA.body).toMatchObject({
      code: 'job_ended',
      details: { jobExternalId: SCAN_A, scanJobExternalId: SCAN_A, status: 'Canceled' },
    })
    expect(startB.body).toMatchObject({
      code: 'job_ended',
      details: { status: 'Failed', errorReason: 'start-unanswered' },
    })
  })
})

test.describe('fail', () => {
  test('is refused to a browser that neither started the scan nor joined it, and changes nothing', async () => {
    const { send, ownScan } = await setUp()
    await ownScan('own')

    const refused = await send(
      'fail',
      { jobExternalId: SCAN_A, reason: 'start-unanswered' },
      STRANGER,
    )
    const status2 = await send('cancel', { jobExternalId: SCAN_B })

    expect(status(refused)).toBe(403)
    expect(refused.body.code).toBe('not_a_participant')
    expect(status2.body.status).toBe('Canceled')
    const stillActive = await send(
      'start',
      { rootFolderId: INCOMING, jobExternalId: SCAN_A },
      { resend: true },
    )
    expect(stillActive.body.outcome).toBe('started')
  })

  test('is accepted from the tab that started the scan and from one that joined it', async () => {
    const { send, server } = await setUp()
    await server.addScan(INCOMING, 'theirs', { startedElsewhere: true })
    await send('start', { rootFolderId: INCOMING, jobExternalId: SCAN_A })

    const joiner = await send(
      'fail',
      { jobExternalId: 'started-elsewhere-theirs', reason: 'start-unanswered' },
      { sessionId: TAB },
    )

    expect(status(joiner)).toBe(200)
    expect(joiner.body.status).toBe('Failed')
  })
})

test.describe('start, by what the server knows of the id and whether it is a resend', () => {
  test('an unknown id starts the scan, whether it is a first send or a resend', async () => {
    const { send, ownScan, server } = await setUp()
    await ownScan('own')
    expect(server.eventCount).toBe(1)

    const again = await send(
      'start',
      { rootFolderId: INCOMING, jobExternalId: SCAN_A },
      { resend: true },
    )
    const afterLostFirst = await setUp()
    await afterLostFirst.server.addScan(INCOMING, 'lost')
    const resent = await afterLostFirst.send(
      'start',
      { rootFolderId: INCOMING, jobExternalId: SCAN_B },
      { resend: true },
    )

    expect(again.body).toMatchObject({ jobExternalId: SCAN_A, outcome: 'started' })
    expect(server.eventCount).toBe(1)
    expect(resent.body).toMatchObject({ jobExternalId: SCAN_B, outcome: 'started' })
  })

  test('the id of an active scan is answered with its state, first send or resend, and starts nothing', async () => {
    const { send, ownScan, server } = await setUp()
    await ownScan('own')

    const first = await send('start', { rootFolderId: INCOMING, jobExternalId: SCAN_A })
    const resent = await send(
      'start',
      { rootFolderId: INCOMING, jobExternalId: SCAN_A },
      { resend: true },
    )

    expect(first.body.outcome).toBe('started')
    expect(resent.body.outcome).toBe('started')
    expect(server.eventCount).toBe(1)
  })

  test('the id a start joined another scan with answers that scan, first send or resend', async () => {
    const { send, server } = await setUp()
    await server.addScan(INCOMING, 'theirs', { startedElsewhere: true })
    const joined = await send('start', { rootFolderId: INCOMING, jobExternalId: SCAN_A })

    const resent = await send(
      'start',
      { rootFolderId: INCOMING, jobExternalId: SCAN_A },
      { resend: true },
    )

    expect(joined.body).toMatchObject({
      jobExternalId: 'started-elsewhere-theirs',
      outcome: 'joined',
    })
    expect(resent.body).toMatchObject({
      jobExternalId: 'started-elsewhere-theirs',
      outcome: 'joined',
    })
  })

  test('the id of a scan that ended and is still held: a first send is an id conflict, a resend is job_ended', async () => {
    const { send, ownScan, server } = await setUp()
    const scan = await ownScan('own')
    scan.finish([])
    await server.idle()

    const first = await send('start', { rootFolderId: INCOMING, jobExternalId: SCAN_A })
    const resent = await send(
      'start',
      { rootFolderId: INCOMING, jobExternalId: SCAN_A },
      { resend: true },
    )

    expect(status(first)).toBe(409)
    expect(first.body.code).toBe('job_id_conflict')
    expect(status(resent)).toBe(409)
    expect(resent.body).toMatchObject({
      code: 'job_ended',
      details: { jobExternalId: SCAN_A, scanJobExternalId: SCAN_A, status: 'Completed' },
    })
  })

  test('the id of a joining start whose scan ended names that scan in job_ended', async () => {
    const { send, server } = await setUp()
    const theirs = await server.addScan(INCOMING, 'theirs', { startedElsewhere: true })
    await send('start', { rootFolderId: INCOMING, jobExternalId: SCAN_A })
    theirs.cancel()
    await server.idle()

    const resent = await send(
      'start',
      { rootFolderId: INCOMING, jobExternalId: SCAN_A },
      { resend: true },
    )

    expect(resent.body).toMatchObject({
      code: 'job_ended',
      details: {
        jobExternalId: SCAN_A,
        scanJobExternalId: 'started-elsewhere-theirs',
        status: 'Canceled',
      },
    })
  })

  test('the id of a scan the server dropped is job_ended on a first send too', async () => {
    const { send, ownScan, server } = await setUp()
    const scan = await ownScan('own')
    scan.finish([])
    scan.replace(SCAN_B)
    await server.idle()

    const first = await send('start', { rootFolderId: INCOMING, jobExternalId: SCAN_A })

    expect(first.body).toMatchObject({
      code: 'job_ended',
      details: { status: 'Replaced', replacedBy: SCAN_B },
    })
  })

  test('the id of a scan of another folder is an id conflict', async () => {
    const { send, ownScan } = await setUp()
    await ownScan('own')

    const reply = await send(
      'start',
      { rootFolderId: ARCHIVE, jobExternalId: SCAN_A },
      { resend: true },
    )

    expect(status(reply)).toBe(409)
    expect(reply.body.code).toBe('job_id_conflict')
  })
})
