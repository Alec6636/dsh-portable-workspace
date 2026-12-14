#!/usr/bin/env node
/**
 * Probe: are per-plugin state directories that belong to ONE workspace shared
 * between workspaces?
 *
 * `lib/home.js` seeds a workspace home from the volume store and treats
 * `PRIVATE_DIRS` as the only directories that must be *copied* (per-workspace);
 * every other directory is *linked* into the store, i.e. shared by every
 * workspace on the stick. This probe asks the question concretely with the
 * directories a real 0.1.16 volume actually carries (measured on
 * G:/Portable-DSH/support/home): task-board, dsh-usage, llm-deepseek, redteam,
 * plugin-state, portable-workspace, workbuddy-vault, dsh-vscode-mode.
 *
 * Nothing is written outside the given --root.
 *
 * Usage: node scripts/probe-shared-services.mjs --root G:/_pw0117_test/probe-shared
 */

import { existsSync, promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { argv, exit } from 'node:process'

import { ensureWorkspaceHome, sharedStoreOf } from '../lib/home.js'
import { isLink } from '../lib/fsx.js'
import { createWorkspace, ensurePortableRoot, workspacePaths } from '../lib/workspace.js'

function flag(name) {
  const index = argv.indexOf(`--${name}`)
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : undefined
}

const root = flag('root') ?? 'G:/_pw0117_test/probe-shared'

// Directories that hold state belonging to exactly one workspace on a real
// 0.1.16 volume, with a marker file each so sharing is visible.
const SERVICES = [
  'task-board',           // ledger-v2.json, scheduler-v2.json — the shared task list
  'dsh-usage',            // usage-ledger.json, provider-snapshots
  'llm-deepseek',         // files-v3.json
  'redteam',              // config.json, engagements, skills
  'plugin-state',         //
  'portable-workspace',   // roots.json
  'workbuddy-vault',      // cn/, global/ — generated media
  'dsh-vscode-mode',      // cache/, data/, logs/
  'dsh-recall-snapshots', //
  'dsh-agents',           //
]

const store = sharedStoreOf(root)
await fsp.rm(root, { recursive: true, force: true })
await fsp.mkdir(root, { recursive: true })

// A volume store as 0.1.16 leaves it: shared payload plus per-workspace state
// that the old single-home layout kept in one place.
for (const name of SERVICES) {
  const dir = join(store, name)
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(join(dir, 'state.json'), JSON.stringify({ owner: 'shared-store' }))
}
for (const name of ['storages', 'win-bash', 'profiles']) {
  const dir = join(store, name)
  await fsp.mkdir(dir, { recursive: true })
  await fsp.writeFile(join(dir, 'state.json'), JSON.stringify({ owner: 'shared-store' }))
}

await ensurePortableRoot(root)
const a = await createWorkspace(root, { name: 'probe A' })
const b = await createWorkspace(root, { name: 'probe B' })
await ensureWorkspaceHome(root, a.paths)
await ensureWorkspaceHome(root, b.paths)

let shared = 0
let privateOk = 0
console.log(`store  : ${store}`)
console.log(`A home : ${a.paths.homeDir}`)
console.log(`B home : ${b.paths.homeDir}`)
console.log('')

for (const name of [...SERVICES, 'storages', 'win-bash', 'profiles']) {
  const inA = join(a.paths.homeDir, name)
  const linked = await isLink(inA)
  // The real question is not "is it a link" but "do two workspaces resolve to
  // the same bytes", so compare the marker file each workspace reads.
  const ownerA = await fsp.readFile(join(inA, 'state.json'), 'utf8').catch(() => '')
  const ownerB = await fsp.readFile(join(b.paths.homeDir, name, 'state.json'), 'utf8').catch(() => '')

  // Write through A only, then read through B: a shared directory leaks it.
  await fsp.writeFile(join(inA, 'state.json'), JSON.stringify({ owner: 'A' })).catch(() => undefined)
  const seenByB = await fsp.readFile(join(b.paths.homeDir, name, 'state.json'), 'utf8').catch(() => '')
  const leaks = seenByB.includes('"A"')
  if (leaks) shared += 1
  else privateOk += 1

  console.log(
    `${leaks ? 'SHARED  ' : 'private '} ${name.padEnd(22)} link=${String(linked).padEnd(5)} ` +
    `A写B可见=${leaks} seededA=${ownerA.includes('shared-store')} seededB=${ownerB.includes('shared-store')}`,
  )
}

console.log('')
console.log(`结论：${shared} 个目录在 A/B 之间共享，${privateOk} 个目录真正隔离`)
if (shared > 0) {
  console.log('→ 这些目录承载的是「某个工作区自己的状态」，被 junction 后两个工作区共用同一份。')
  console.log('→ 修法：把它们并入 lib/home.js 的 PRIVATE_DIRS（复制而非链接）。')
}
exit(0)
