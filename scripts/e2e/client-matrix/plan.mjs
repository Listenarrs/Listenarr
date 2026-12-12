import { delugeImage, qbitImage } from '../../lib/e2e-client-images.mjs'

export const clientImages = Object.freeze({
  qbittorrent: qbitImage,
  transmission:
    'lscr.io/linuxserver/transmission@sha256:dcb8d17da64dbcdcb3662a3dbaa491d864d0f3eb6f8c0701244a25a61abf0da9',
  deluge: delugeImage,
  sabnzbd:
    'lscr.io/linuxserver/sabnzbd@sha256:3ac1c9ea03bafa2588dd8acdcb809857bae305e71d2d90e11d689c78076a9c01',
  nzbget:
    'lscr.io/linuxserver/nzbget@sha256:c2c2d92d62e6c1c2ed054fc0bbfc9ca3629b38ba7d10714af0031a46ea92e18d',
})
export const fixtureImage =
  'python@sha256:191083cdf6c7bda8c76158983163ead5d5cf7b77cf3033e805bb0f5296f51b4b'
export const phases = ['none', 'before', 'after']
const volumes = ['same', 'cross']

function select(value, allowed, name) {
  if (value === 'all') return allowed
  if (!allowed.includes(value)) throw new Error(`Invalid --${name}: ${value}`)
  return [value]
}

export function planMatrix({
  client = 'all',
  phase = 'none',
  volume = 'all',
  hosted = false,
  cleanup = 'none',
  action = 'hardlink/copy',
  seedLimit = false,
} = {}) {
  if (!['none', 'remove', 'remove_and_delete'].includes(cleanup))
    throw new Error(`Invalid --cleanup: ${cleanup}`)
  if (!['hardlink/copy', 'move'].includes(action)) throw new Error(`Invalid --action: ${action}`)
  if (hosted && phase !== 'none') throw new Error('Hosted scenarios require --phase none')
  if (cleanup !== 'none' && !hosted) throw new Error('Cleanup scenarios require --hosted')
  if (action === 'move' && (!hosted || client !== 'nzbget' || cleanup === 'none'))
    throw new Error('Move scenarios require hosted NZBGet cleanup')
  if (
    seedLimit &&
    (!hosted || cleanup === 'none' || !['qbittorrent', 'transmission'].includes(client))
  )
    throw new Error('Seed-limit scenarios require hosted qBittorrent or Transmission cleanup')
  const selectedClients = select(client, Object.keys(clientImages), 'client')
  const selectedPhases = select(phase, phases, 'phase')
  const selectedVolumes = select(volume, volumes, 'volume')
  return selectedClients.flatMap((client) =>
    selectedVolumes.flatMap((volume) => selectedPhases.map((phase) => ({ client, volume, phase }))),
  )
}
