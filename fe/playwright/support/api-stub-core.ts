import { expect, type Page, type Request } from '@playwright/test'

export type ApiReply = {
  statusCode?: number
  body?: unknown
  delay?: number
  // The answer is held until this settles: a test checks what the page shows meanwhile
  heldUntil?: Promise<unknown>
}

export type RecordedRequest = {
  method: string
  url: string
  /** The parsed JSON body, or the raw text when the body is not JSON. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any
  headers: Record<string, string>
  /** The browser's request (not enumerable: a spec comparing a recorded request does not see it); a request a rule test builds has none. */
  readonly source?: Request
}

export type RecordedCall = {
  request: RecordedRequest
  /** The stubbed reply; absent for a spy, which lets an earlier stub answer. */
  response?: { statusCode: number; body: unknown }
}

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export type ReplySource = ApiReply | ((request: RecordedRequest) => ApiReply)
/** A reply, or `null` when the request is not this stub's: the stub registered before it answers. */
export type OwnReplySource = (
  request: RecordedRequest,
) => ApiReply | null | Promise<ApiReply | null>
export type PendingCall = RecordedCall & { settled: boolean }

export const anyApiRoute = /\/api\/v1\//

export const waitTimeout = 10_000

function recordRequest(request: Request): RecordedRequest {
  let body: unknown = request.postData()
  try {
    body = request.postDataJSON()
  } catch {
    // Keep the raw text.
  }
  const recorded = {
    method: request.method(),
    url: request.url(),
    body: body ?? null,
    headers: request.headers(),
  }
  Object.defineProperty(recorded, 'source', { value: request, enumerable: false })
  return recorded as RecordedRequest
}

/**
 * Every API route the frontend integration specs stub. A spec asks for the responses it needs through the
 * helpers below and reads what the application sent with `wait(alias)` and `calls(alias)`.
 *
 * As in the browser, the stub registered last answers first. A spy records the request and leaves
 * the answer to the stub registered before it.
 */
export class ApiStubsCore {
  protected readonly recorded = new Map<string, PendingCall[]>()
  private readonly consumed = new Map<string, number>()

  constructor(protected readonly page: Page) {}

  /** Every request an alias has received so far, including the ones still waiting for their reply. */
  calls(alias: string): RecordedCall[] {
    return this.recorded.get(alias) ?? []
  }

  /**
   * The next request of an alias that no earlier `wait` returned, once it has been answered.
   * Requests are handed out in the order they arrived, whether they arrived before or after the call.
   */
  async wait(alias: string, timeout = waitTimeout): Promise<RecordedCall> {
    if (!this.recorded.has(alias)) throw new Error(`No API stub is registered as '${alias}'.`)
    const index = this.consumed.get(alias) ?? 0
    this.consumed.set(alias, index + 1)
    await expect
      .poll(() => this.recorded.get(alias)![index]?.settled ?? false, {
        message: `request ${index + 1} to the '${alias}' API stub`,
        timeout,
      })
      .toBe(true)
    return this.recorded.get(alias)![index]!
  }

  protected async register(
    method: Method | RegExp | undefined,
    url: string | RegExp,
    alias: string | undefined,
    reply?: ReplySource | OwnReplySource,
  ) {
    let calls = alias ? this.recorded.get(alias) : undefined
    if (alias && !calls) {
      calls = []
      this.recorded.set(alias, calls)
    }
    const aliasCalls = calls ?? []
    // On the browser context: every page of a test (several tabs) talks to the same stubbed server
    await this.page.context().route(url, async (route) => {
      const request = route.request()
      const matches =
        method === undefined ||
        (typeof method === 'string' ? request.method() === method : method.test(request.method()))
      if (!matches) return route.fallback()

      const recorded = recordRequest(request)
      const ownReply = typeof reply === 'function' ? await reply(recorded) : reply
      if (ownReply === null) return route.fallback()
      const call: PendingCall = { request: recorded, settled: false }
      aliasCalls.push(call)
      if (ownReply === undefined) {
        call.settled = true
        return route.fallback()
      }

      const { statusCode = 200, body, delay, heldUntil } = ownReply
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      if (heldUntil) await heldUntil
      call.response = { statusCode, body }
      try {
        if (body === undefined) await route.fulfill({ status: statusCode })
        else await route.fulfill({ status: statusCode, json: body })
      } catch {
        // The page left or cancelled the request while the reply was delayed.
      } finally {
        call.settled = true
      }
    })
  }

  protected stubJson(
    method: Method,
    route: string,
    body: unknown,
    alias: string,
    statusCode = 200,
  ) {
    return this.register(method, route, alias, { statusCode, body })
  }

  /** A request of the page recorded under an alias, with the reply the server gave. */
  protected record(alias: string, request: RecordedRequest, reply: ApiReply) {
    this.declare(alias)
    this.recorded.get(alias)!.push({
      request,
      response: { statusCode: reply.statusCode ?? 200, body: reply.body },
      settled: true,
    })
  }

  protected declare(alias: string) {
    if (!this.recorded.has(alias)) this.recorded.set(alias, [])
  }
}
