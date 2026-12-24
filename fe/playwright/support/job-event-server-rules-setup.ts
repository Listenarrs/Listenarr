import { expect } from '@playwright/test'
import { JobEventServer } from './job-event-server.js'
import type { ApiReply } from './api-stubs.js'

// What the specs of the job event server stub's rules share: the ids they send with and the server they ask

export const BROWSER = '11111111-1111-4111-8111-111111111111'
export const TAB = '22222222-2222-4222-8222-222222222222'
export const OTHER_TAB = '33333333-3333-4333-8333-333333333333'
export const STRANGER = { browserId: '44444444-4444-4444-8444-444444444444', sessionId: TAB }
export const SCAN_A = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a'
export const SCAN_B = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b'
export const INCOMING = 1
export const ARCHIVE = 2

export type Sender = { browserId?: string; sessionId?: string; resend?: boolean | null }

export async function setUp() {
  const server = new JobEventServer(() => undefined)
  server.paths.set(INCOMING, '/incoming')
  server.paths.set(ARCHIVE, '/archive')
  const send = async (
    command: string,
    payload: Record<string, unknown>,
    sender: Sender = {},
  ): Promise<ApiReply & { body: Record<string, unknown> }> =>
    (await server.command({
      method: 'POST',
      url: '/api/v1/job-events/commands',
      headers: {},
      body: {
        browserId: sender.browserId ?? BROWSER,
        sessionId: sender.sessionId ?? TAB,
        jobType: 'UnmatchedScan',
        command,
        payload,
        resend: sender.resend === undefined ? false : sender.resend,
      },
    })) as ApiReply & { body: Record<string, unknown> }
  const replay = (ranges: unknown) =>
    server.query({
      method: 'POST',
      url: '/api/v1/job-events/queries',
      headers: {},
      body: { jobType: 'UnmatchedScan', query: 'replay', payload: { ranges } },
    }) as ApiReply & { body: Record<string, unknown> }
  // A scan of the page's own, started by its tab
  const ownScan = async (name: string, id = SCAN_A, folder = INCOMING) => {
    const scan = await server.addScan(folder, name)
    const started = await send('start', { rootFolderId: folder, jobExternalId: id })
    expect(started.statusCode ?? 200).toBe(200)
    return scan
  }
  const ask = (query: string, payload: Record<string, unknown>) =>
    server.query({
      method: 'POST',
      url: '/api/v1/job-events/queries',
      headers: {},
      body: { jobType: 'UnmatchedScan', query, payload },
    }) as ApiReply & { body: Record<string, unknown> }
  return { server, send, replay, ownScan, ask }
}

export const status = (reply: ApiReply) => reply.statusCode ?? 200
