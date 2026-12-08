import { execFileSync } from 'node:child_process'

// FileSystemCaseSensitivityMode values from listenarr.domain. The probe runs
// against each actual test root inside the container, not the host OS or a
// child directory (which can have different case semantics).
const modes = { sensitive: 1, insensitive: 2 }

export const caseProbeScript = String.raw`set -eu
root=$1
[ -d "$root" ] && [ ! -L "$root" ] || exit 1
original=
owned_alternate=
cleanup() {
  status=$?
  trap - EXIT
  if [ -n "$owned_alternate" ]; then rm -- "$owned_alternate" || status=1; fi
  if [ -n "$original" ]; then rm -- "$original" || status=1; fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
original=$(mktemp "$root/.listenarr-case-probe-a-XXXXXXXXXXXX")
alternate=$(printf '%s\n' "$original" | sed 's|/\.listenarr-case-probe-a-|/.listenarr-case-probe-A-|')
[ "$alternate" != "$original" ]
original_id=$(stat -Lc '%d:%i' -- "$original")
if [ -e "$alternate" ] || [ -L "$alternate" ]; then
  [ ! -L "$alternate" ] && [ "$(stat -Lc '%d:%i' -- "$alternate")" = "$original_id" ] || exit 1
  printf 'insensitive\n'
else
  # Prove a distinct spelling can be created, rather than treating a failed
  # lookup (which could be a permission or I/O error) as evidence.
  (set -C; : > "$alternate")
  owned_alternate=$alternate
  alternate_id=$(stat -Lc '%d:%i' -- "$alternate")
  [ "$alternate_id" != "$original_id" ] || exit 1
  printf 'sensitive\n'
fi`

export function probeFixtureCaseSensitivity(container, root, execute = execFileSync) {
  if (!/^\/e2e\/[A-Za-z0-9_-]+$/.test(root)) {
    throw new Error(`Case probe must target a seeded /e2e root: ${root}`)
  }
  try {
    const result = execute('docker', [
      'exec', '--user', `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
      container, 'sh', '-c', caseProbeScript, 'listenarr-case-probe', root,
    ], { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 }).trim()
    if (!Object.hasOwn(modes, result)) throw new Error(`Unexpected probe result: ${JSON.stringify(result)}`)
    return modes[result]
  } catch (error) {
    throw new Error(`Could not establish filesystem case sensitivity for E2E root '${root}' in '${container}': ${error.message}`, { cause: error })
  }
}

// Preserve explicit caller choices, including Auto (0) for a test that is
// intentionally exercising the application's own detection behavior.
export function fixtureRootRequest(container, rootFolder, probe = probeFixtureCaseSensitivity) {
  return {
    isDefault: false,
    ...rootFolder,
    caseSensitivityMode: rootFolder.caseSensitivityMode ?? probe(container, rootFolder.path),
  }
}
