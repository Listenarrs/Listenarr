import { describe, expect, it, vi } from 'vitest'

describe('SignalR credential-safe diagnostics', () => {
  it('delivers indexer payloads without logging them, even for malformed frames', async () => {
    class TestSocket {
      static OPEN = 1
      readyState = TestSocket.OPEN
      close() {}
      send() {}
    }

    vi.stubGlobal('WebSocket', TestSocket)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    let disconnect: (() => void) | undefined
    try {
      const { signalRService } =
        await vi.importActual<typeof import('@/services/signalr')>('@/services/signalr')
      disconnect = () => signalRService.disconnect()
      const receive = vi.fn()
      const unsubscribe = signalRService.onIndexersUpdated(receive)
      const service = signalRService as unknown as { handleMessage: (data: string) => void }
      const secret = 'synthetic-signed-indexer-key'
      const payload = {
        created: 1,
        indexers: [{ id: 1, name: 'Test', baseUrl: 'https://example.com/' + secret }],
      }
      service.handleMessage(
        JSON.stringify({ type: 1, target: 'IndexersUpdated', arguments: [payload] }) + '\x1e',
      )
      service.handleMessage('invalid JSON ' + secret)
      expect(receive).toHaveBeenCalledWith(payload)
      expect(error).toHaveBeenCalledWith('[SignalR] Error parsing message')
      expect(
        JSON.stringify([...log.mock.calls, ...info.mock.calls, ...error.mock.calls]),
      ).not.toContain(secret)
      unsubscribe()
    } finally {
      disconnect?.()
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })
})
