import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'

export const delugeImage =
  'lscr.io/linuxserver/deluge@sha256:52314116ba684ae5cdcbd380758be2a5f7cc866b4235f44ba7af8ff7c35c42b7'
export const qbitImage =
  'ghcr.io/linuxserver/qbittorrent@sha256:e887804fa9de4c60f5f0fb1f3a7e4febe40a8f69fe736f70c4e8589b1f868dab'

const exec = promisify(execFile)
const docker = (args) => exec('docker', args, { timeout: 120_000, maxBuffer: 4 * 1024 * 1024 })
const retryDelays = [5_000, 10_000, 20_000, 40_000]
const errorDetail = (error) => `${error?.stderr ?? ''}\n${error?.stdout ?? ''}`

/** Pull an exact image only when absent. Retry registry throttling, not permanent Docker errors. */
export async function ensureClientImage(image, { run = docker, sleep = delay, warn = console.warn } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      await run(['image', 'inspect', image])
      return
    } catch (error) {
      if (!/no such image|no such object/i.test(errorDetail(error))) throw error
    }

    try {
      await run(['pull', image])
      return
    } catch (error) {
      if (attempt >= retryDelays.length || !/toomanyrequests|too many requests|\b429\b/i.test(errorDetail(error))) {
        throw error
      }
      const wait = retryDelays[attempt]
      warn(`Registry rate limit pulling ${image}; retrying in ${wait / 1000}s (${attempt + 1}/${retryDelays.length}).`)
      await sleep(wait)
    }
  }
}

/** Prepare sidecars sequentially before the browser workers start and share the daemon cache. */
export async function prepareClientImages(options) {
  for (const image of [delugeImage, qbitImage]) await ensureClientImage(image, options)
}
