import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'

const exec = promisify(execFile)

// Shared real-client fixtures: private synthetic audio and a loopback-only web seed.
export async function docker(...args: string[]) {
  return exec('docker', args, { timeout: 120_000 })
}

// A private, trackerless torrent whose only source is the isolated test host.
export function torrent(payload: Buffer, name: string, webSeedUrl: string) {
  const pieces: Buffer[] = []
  for (let offset = 0; offset < payload.length; offset += 16384)
    pieces.push(
      createHash('sha1')
        .update(payload.subarray(offset, offset + 16384))
        .digest(),
    )
  const text = (value: string | Buffer) => {
    const bytes = Buffer.from(value)
    return Buffer.concat([Buffer.from(`${bytes.length}:`), bytes])
  }
  return Buffer.concat([
    Buffer.from(`d4:infod6:lengthi${payload.length}e4:name`),
    text(name),
    Buffer.from('12:piece lengthi16384e6:pieces'),
    text(Buffer.concat(pieces)),
    Buffer.from('7:privatei1ee8:url-list'),
    text(webSeedUrl),
    Buffer.from('e'),
  ])
}

export function audio() {
  const bytes = Buffer.alloc(262144)
  bytes.write('RIFF', 0)
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVEfmt ', 8)
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(8000, 24)
  bytes.writeUInt32LE(16000, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36)
  bytes.writeUInt32LE(bytes.length - 44, 40)
  return bytes
}
