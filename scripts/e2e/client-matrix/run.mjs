// Opt-in real-client regression suite. Build once from the current checkout,
// then use a fresh isolated app/database/filesystem for every selected case.
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { ensureImages, removeImages, start, waitForExit } from '../../lib/listenarr-stack.mjs'
import { planMatrix } from './plan.mjs'

const { values } = parseArgs({
  options: {
    client: { type: 'string', default: 'all' },
    phase: { type: 'string', default: 'none' },
    volume: { type: 'string', default: 'all' },
    hosted: { type: 'boolean', default: false },
    cleanup: { type: 'string', default: 'none' },
    action: { type: 'string', default: 'hardlink/copy' },
    'seed-limit': { type: 'boolean', default: false },
    help: { type: 'boolean' },
  },
})
if (values.help) {
  console.log(
    'npm run test:e2e-client-matrix -- [--client all|qbittorrent|transmission|deluge|sabnzbd|nzbget] [--phase all|none|before|after] [--volume all|same|cross] [--hosted] [--cleanup none|remove|remove_and_delete] [--action hardlink/copy|move] [--seed-limit]',
  )
  process.exit(0)
}
const cases = planMatrix({ ...values, seedLimit: values['seed-limit'] })
const tag = randomUUID()
const appImage = `listenarr-client-matrix:${tag}`
const hostImage = `listenarr-client-matrix-host:${tag}`
const scenario = fileURLToPath(new URL('./scenario.mjs', import.meta.url))
const failures = []
let completed = 0
try {
  await ensureImages({ appImage, hostImage })
  for (const { client, volume, phase } of cases) {
    const label = `${client} / ${volume} / ${phase} / ${values.hosted ? 'hosted' : 'manual'} / ${values.cleanup} / ${values.action}`
    console.log(`Running ${label}`)
    const child = start(process.execPath, [scenario, client], {
      env: {
        ...process.env,
        MATRIX_APP_IMAGE: appImage,
        MATRIX_IMAGE: hostImage,
        MATRIX_CROSS_VOLUME: volume === 'cross' ? '1' : '0',
        MATRIX_CRASH_PHASE: phase,
        MATRIX_HOSTED: values.hosted ? '1' : '0',
        MATRIX_CLEANUP: values.cleanup,
        MATRIX_ACTION: values.action,
        MATRIX_SEED_LIMIT: values['seed-limit'] ? '1' : '0',
      },
    })
    try {
      await waitForExit(child, label)
      completed++
    } catch (error) {
      failures.push(label)
      console.error(error.message)
    }
  }
} finally {
  await removeImages(appImage, hostImage).catch((error) => console.error(error.message))
}
console.log(`Real-client matrix: ${completed} passed; ${failures.length} failed`)
if (failures.length) {
  console.error(failures.join('\n'))
  process.exitCode = 1
}
