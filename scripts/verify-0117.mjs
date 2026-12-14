#!/usr/bin/env node
/**
 * End-to-end acceptance run for 0.1.17.
 *
 * Three claims are under test, and each one is about what ends up on the volume
 * rather than about how the code describes itself:
 *
 *   1. **per-workspace home** — two workspaces on one volume own two different
 *      `DSH_HOME` directories, so credentials, storages, sessions and the
 *      profile overlay of one never leak into the other;
 *   2. **shared payload** — the multi-gigabyte plugin tree is reached by
 *      junction, so a second workspace costs a link, not 1.2 GB;
 *   3. **the model choice survives a restart** — the launch overlay must not
 *      pin `agent-default-model`, because `--patch` is composed LAST and would
 *      overwrite whatever model the user picked in the GUI.
 *
 * Claim 3 is proved twice: structurally (the generated overlay must not contain
 * the row at all) and dynamically (compose the real layer stack with
 * `portable --dump-config` and read the winning row back).
 *
 * A fourth stage audits the whole test root for cross-directory hard links,
 * which is how 0.1.16 shared account files between two homes and is exactly the
 * "nothing leaks between workspaces" guarantee this release has to make.
 *
 * Usage:
 *   node scripts/verify-0117.mjs --root G:/_pw0117_test/v2
 *   node scripts/verify-0117.mjs --root ... --legacy G:/Portable-DSH
 *   node scripts/verify-0117.mjs --root ... --install "D:/Programs/DeepSeek Harness/resources"
 *
 * Exit code 0 only when every check passes; 1 otherwise. The failing list is
 * printed, so this doubles as a CI gate.
 *
 * @module dsh-portable-workspace/scripts/verify-0117
 */

import { spawn } from 'node:child_process'
import { existsSync, promises as fsp } from 'node:fs'
import { dirname, join, resolve as resolvePath, sep } from 'node:path'
import { argv, exit } from 'node:process'

import { ensurePortableProfile } from '../lib/profile.js'
import { buildLaunchPlan, resolveInstallation } from '../lib/launcher.js'
import { ensureWorkspaceHome, readHomeMarker, sharedStoreOf } from '../lib/home.js'
import {
  createWorkspace,
  ensurePortableRoot,
  layoutOf,
  listWorkspaces,
  readWorkspace,
  workspacePaths,
  writeLaunchPatch,
} from '../lib/workspace.js'
import { isLink, linkDir, readLink } from '../lib/fsx.js'

/* -------------------------------------------------------------------------- */
/* Harness                                                                    */
/* -------------------------------------------------------------------------- */

const checks = []
let currentStage = 'setup'

function check(name, ok, detail = '') {
  const passed = ok === true
  checks.push({ stage: currentStage, name, passed, detail })
  console.log(`  [${passed ? 'PASS' : 'FAIL'}] ${name}${detail === '' ? '' : ` — ${detail}`}`)
  return passed
}

function info(name, detail) {
  checks.push({ stage: currentStage, name, passed: true, detail, informational: true })
  console.log(`  [info] ${name}${detail === '' ? '' : ` — ${detail}`}`)
}

function stage(title) {
  currentStage = title
  console.log(`\n=== ${title} ===`)
}

function flagValue(name) {
  const index = argv.indexOf(name)
  return index === -1 ? undefined : argv[index + 1]
}

const rootArg = flagValue('--root')
if (rootArg === undefined) {
  console.error('usage: node scripts/verify-0117.mjs --root <path> [--legacy <root>] [--install <resources>] [--fresh]')
  exit(2)
}
const ROOT = resolvePath(rootArg)
const LEGACY = flagValue('--legacy') === undefined ? undefined : resolvePath(flagValue('--legacy'))
const INSTALL = flagValue('--install')
const FRESH = argv.includes('--fresh')

/* -------------------------------------------------------------------------- */
/* Model layer                                                                */
/* -------------------------------------------------------------------------- */

const CLI_ENTRY = 'dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'

/**
 * Compose the profile exactly as a launch would, then read back the winning
 * `agent-default-model` row.
 *
 * `--dump-config` is the launcher's own composition path (bundle layers, then
 * the profile overlay, then `--patch`), so this is the same answer a real boot
 * would use — and it is offline, unlike driving the GUI.
 *
 * @param homeDir - `DSH_HOME` of the instance; its profile is under `profiles/portable`.
 * @param patchPath - Workspace launch overlay, or undefined to omit `--patch`.
 */
async function composedModel(homeDir, patchPath) {
  const installation = await installationOf()
  if (installation === undefined) return { ok: false, error: 'not-found' }
  // Same flags a real launch uses: `--preserve-symlinks` is what keeps the
  // junctioned plugin tree resolving through the workspace profile.
  const args = ['--expose-internals', '--preserve-symlinks', installation.cli, 'portable']
  if (patchPath !== undefined) args.push('--patch', patchPath)
  args.push('--dump-config')
  const result = await run(installation.command, args, {
    DSH_HOME: homeDir,
    ELECTRON_RUN_AS_NODE: '1',
  }, 180_000)
  if (result.code !== 0) {
    return { ok: false, error: `${result.err || result.out}`.trim().split(/\r?\n/).slice(-3).join(' ') }
  }
  // The dump is YAML, but the one node we need is a five-line block, so a
  // targeted scan is safer than adding a YAML dependency to the plugin.
  const lines = result.out.split(/\r?\n/)
  const start = lines.findIndex((line) => /^- id: agent-default-model\s*$/.test(line))
  if (start === -1) return { ok: true, row: undefined, out: result.out }
  const row = {}
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index]
    if (/^- id:/.test(line)) break
    const match = line.match(/^\s+(provider|model):\s*(.+?)\s*$/)
    if (match !== null) row[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
  return { ok: true, row, out: result.out }
}

let installationCache
async function installationOf() {
  if (installationCache !== undefined) return installationCache
  // Under Electron the plugin gets `process.resourcesPath` for free; a plain
  // `node` run does not, so fall back to the default install locations before
  // giving up and asking for --install.
  const candidates = []
  if (INSTALL !== undefined) candidates.push(INSTALL)
  for (const guess of [
    join(process.env.ProgramFiles ?? 'C:/Program Files', 'DeepSeek Harness', 'resources'),
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness', 'resources'),
    'D:/Programs/DeepSeek Harness/resources',
  ]) {
    if (guess !== '' && !candidates.includes(guess)) candidates.push(guess)
  }
  for (const candidate of candidates) {
    const asar = join(candidate, 'app.asar')
    if (!existsSync(asar)) continue
    const found = await resolveInstallation(candidate)
    if (found === undefined) continue
    installationCache = {
      resources: found.resources,
      cli: found.cli,
      command: found.harness ?? process.execPath,
    }
    return installationCache
  }
  installationCache = undefined
  return undefined
}

/** Run a command and collect its output. */
function run(command, args, extraEnv, timeoutMs = 60_000) {
  return new Promise((settle) => {
    let out = ''
    let err = ''
    let child
    try {
      child = spawn(command, args, {
        env: { ...process.env, ...extraEnv },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      settle({ code: -1, out: '', err: String(error) })
      return
    }
    child.stdout.on('data', (chunk) => { out += chunk })
    child.stderr.on('data', (chunk) => { err += chunk })
    child.on('error', (error) => settle({ code: -1, out, err: `${err}${error}` }))
    child.on('close', (code) => settle({ code, out, err }))
    setTimeout(() => { try { child.kill() } catch { /* already gone */ } }, timeoutMs)
  })
}

/* -------------------------------------------------------------------------- */
/* Disk helpers                                                               */
/* -------------------------------------------------------------------------- */

/** Byte total of a tree, counting each inode once and never following a link. */
async function treeBytes(path) {
  let total = 0
  const seen = new Set()
  const walk = async (current) => {
    let entries
    try {
      entries = await fsp.readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(current, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        await walk(full)
        continue
      }
      try {
        // bigint for the same reason as `inodeOf`: NTFS inode numbers above
        // 2^53 collide as Numbers, which would silently dedupe distinct files
        // and under-report the tree size.
        const stats = await fsp.lstat(full, { bigint: true })
        const key = `${stats.dev}:${stats.ino}`
        if (seen.has(key)) continue
        seen.add(key)
        total += Number(stats.size)
      } catch { /* vanished mid-walk */ }
    }
  }
  await walk(path)
  return total
}

function isInside(parent, child) {
  const norm = (value) => resolvePath(value).replace(/[\\/]+$/, '').toLowerCase()
  const left = norm(parent)
  const right = norm(child)
  return right === left || right.startsWith(`${left}${sep}`) || right.startsWith(`${left}/`)
}

/**
 * Identity of one file, as `dev:ino`.
 *
 * `bigint: true` is not optional here: Windows NTFS inode numbers exceed 2^53,
 * so the default Number form of `stats.ino` rounds distinct files onto the same
 * value and makes two independent files look hard-linked. Both halves are read
 * as bigint so the pair stays exact.
 */
const inodeOf = async (path) => {
  try {
    const stats = await fsp.stat(path, { bigint: true })
    return `${stats.dev}:${stats.ino}`
  } catch {
    return 'missing'
  }
}

/**
 * Find every file under `root` on more than one directory entry, and resolve
 * where those entries are.
 *
 * This is the audit that matters: 0.1.16 shared account files between homes by
 * hard-linking them, so the two "independent" workspaces were in fact one file.
 * A junction is visible as a link and skipped; a hard link is invisible without
 * counting `nlink`, which is why this reads the count and then asks `fsutil`.
 */
async function hardLinksUnder(root) {
  const suspects = []
  const walk = async (current) => {
    let entries
    try {
      entries = await fsp.readdir(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(current, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') continue
        await walk(full)
        continue
      }
      try {
        const stats = await fsp.lstat(full)
        if (stats.nlink > 1) suspects.push({ path: full, nlink: stats.nlink, size: stats.size })
      } catch { /* vanished */ }
    }
  }
  await walk(root)
  return suspects
}

/** Sibling directory entries of one file, via `fsutil hardlink list`. */
async function hardLinkSiblings(filePath) {
  const dir = dirname(filePath)
  const name = filePath.slice(dir.length + 1)
  const result = await run('cmd.exe', ['/c', `fsutil hardlink list "${name}"`], { MSYS_NO_PATHCONV: '1' }, 20_000)
    .catch(() => ({ code: -1, out: '', err: '' }))
  const text = `${result.out}${result.err}`
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('\\') || /^[A-Za-z]:\\/.test(line))
}

/* -------------------------------------------------------------------------- */
/* Stage 1 — fresh root, two workspaces                                       */
/* -------------------------------------------------------------------------- */

if (FRESH) {
  await fsp.rm(ROOT, { recursive: true, force: true }).catch(() => undefined)
}

stage('stage 1 — fresh portable root, workspaces A and B')
await ensurePortableRoot(ROOT)
const layout = layoutOf(ROOT)

// The volume-level home was the 0.1.16 bug: every workspace pointed at it.
check(
  'layoutOf 不再提供卷级 homeDir',
  layout.homeDir === undefined,
  layout.homeDir === undefined ? 'undefined（正确）' : String(layout.homeDir),
)
check(
  'layoutOf 不再提供卷级 profileDir',
  layout.profileDir === undefined,
  layout.profileDir === undefined ? 'undefined（正确）' : String(layout.profileDir),
)
check('卷级共享仓库路径仍可解析', typeof sharedStoreOf(ROOT) === 'string', sharedStoreOf(ROOT))

const a = await createWorkspace(ROOT, { name: 'A 隔离验证' })
// ensureWorkspaceHome is what /open and /create call; until index.js is wired a
// unit-level call is the only way to exercise it.
const homeA = await ensureWorkspaceHome(ROOT, a.paths)
const b = await createWorkspace(ROOT, { name: 'B 隔离验证' })
const homeB = await ensureWorkspaceHome(ROOT, b.paths)

check('两个工作区各自建出目录', a.paths.dir !== b.paths.dir, `${a.manifest.id} / ${b.manifest.id}`)
check('A 的 home 位于工作区目录内', isInside(a.paths.dir, a.paths.homeDir), a.paths.homeDir)
check('B 的 home 位于工作区目录内', isInside(b.paths.dir, b.paths.homeDir), b.paths.homeDir)
check(
  'A 与 B 的 home 是两个不同目录',
  a.paths.homeDir.toLowerCase() !== b.paths.homeDir.toLowerCase(),
  `${a.paths.homeDir} vs ${b.paths.homeDir}`,
)
check(
  'A 与 B 的 profile 目录互不相同',
  a.paths.profileDir.toLowerCase() !== b.paths.profileDir.toLowerCase(),
  `${a.paths.profileDir} vs ${b.paths.profileDir}`,
)
check(
  '工作区 home 不再落在卷级 support/home',
  a.paths.homeDir.toLowerCase() !== sharedStoreOf(ROOT).toLowerCase(),
  `store=${sharedStoreOf(ROOT)}`,
)
check('A 的 home 标记已写入', (await readHomeMarker(a.paths)) !== undefined, JSON.stringify(homeA.sharedMode))
check('B 的 home 标记已写入', (await readHomeMarker(b.paths)) !== undefined, JSON.stringify(homeB.sharedMode))
check('A 与 B 的共享模式一致', homeA.sharedMode === homeB.sharedMode, homeA.sharedMode)

/* -------------------------------------------------------------------------- */
/* Stage 2 — isolation                                                        */
/* -------------------------------------------------------------------------- */

stage('stage 2 — per-workspace isolation of identity state')

const credA = 'workspace: A\n  account/alpha: token-a\n'
const credB = 'workspace: B\n  account/beta: token-b\n'
await fsp.writeFile(join(a.paths.homeDir, '.credentials.yaml'), credA)
await fsp.writeFile(join(b.paths.homeDir, '.credentials.yaml'), credB)
await fsp.mkdir(join(a.paths.homeDir, 'storages'), { recursive: true })
await fsp.mkdir(join(b.paths.homeDir, 'storages'), { recursive: true })
await fsp.writeFile(join(a.paths.homeDir, 'storages', 'meow-memory.db'), 'owner=A')
await fsp.writeFile(join(b.paths.homeDir, 'storages', 'meow-memory.db'), 'owner=B')
// The launch overlay — not the home — is what routes real sessions/storages
// per workspace, so both layers are asserted.
await fsp.mkdir(a.paths.sessionsDir, { recursive: true })
await fsp.mkdir(b.paths.sessionsDir, { recursive: true })
await fsp.writeFile(join(a.paths.sessionsDir, 's-a.jsonl'), '{"session":"A"}')
await fsp.writeFile(join(b.paths.sessionsDir, 's-b.jsonl'), '{"session":"B"}')

const readBackA = await fsp.readFile(join(a.paths.homeDir, '.credentials.yaml'), 'utf8').catch(() => '')
const readBackB = await fsp.readFile(join(b.paths.homeDir, '.credentials.yaml'), 'utf8').catch(() => '')
check('A 的凭据未被 B 覆盖', readBackA === credA, JSON.stringify(readBackA.slice(0, 32)))
check('B 的凭据未被 A 覆盖', readBackB === credB, JSON.stringify(readBackB.slice(0, 32)))

const memA = await fsp.readFile(join(a.paths.homeDir, 'storages', 'meow-memory.db'), 'utf8').catch(() => '')
const memB = await fsp.readFile(join(b.paths.homeDir, 'storages', 'meow-memory.db'), 'utf8').catch(() => '')
check('home/storages 各自独立', memA === 'owner=A' && memB === 'owner=B', `${memA} / ${memB}`)
check(
  'sessions 目录各自独立',
  existsSync(join(a.paths.sessionsDir, 's-a.jsonl')) && !existsSync(join(a.paths.sessionsDir, 's-b.jsonl')),
  a.paths.sessionsDir,
)

for (const [label, pathA, pathB] of [
  ['凭据文件', join(a.paths.homeDir, '.credentials.yaml'), join(b.paths.homeDir, '.credentials.yaml')],
  ['home 目录', a.paths.homeDir, b.paths.homeDir],
  ['storages', join(a.paths.homeDir, 'storages'), join(b.paths.homeDir, 'storages')],
  ['sessions', a.paths.sessionsDir, b.paths.sessionsDir],
  ['profile', a.paths.profileDir, b.paths.profileDir],
]) {
  const idA = await inodeOf(pathA)
  const idB = await inodeOf(pathB)
  check(`${label}：A 与 B 不是同一 inode`, idA !== 'missing' && idB !== 'missing' && idA !== idB, `${idA} vs ${idB}`)
}

const legacyHomeDir = sharedStoreOf(ROOT)
const legacyCred = await fsp.readFile(join(legacyHomeDir, '.credentials.yaml'), 'utf8').catch(() => '')
check(
  '卷级 store 没有收到 A/B 的凭据',
  !/workspace: (A|B)/.test(legacyCred),
  legacyHomeDir,
)

// A workspace's own files must not be reachable from the other workspace.
check(
  'B 的 home 里看不到 A 的 sessions',
  !existsSync(join(b.paths.homeDir, 'sessions', 's-a.jsonl')),
  '',
)

/* -------------------------------------------------------------------------- */
/* Stage 3 — shared payload                                                   */
/* -------------------------------------------------------------------------- */

stage('stage 3 — plugin payload shared, not duplicated')

const store = sharedStoreOf(ROOT)
check('卷级共享仓库存在', existsSync(store), store)

const payloadOf = (root) => join(sharedStoreOf(root), 'profiles', 'portable', 'node_modules')
const hasPayload = existsSync(payloadOf(ROOT))
if (hasPayload) {
  const nmA = join(a.paths.profileDir, 'node_modules')
  const nmB = join(b.paths.profileDir, 'node_modules')
  check('A 的 node_modules 是链接', await isLink(nmA), (await readLink(nmA).catch(() => '')) ?? '')
  check('B 的 node_modules 是链接', await isLink(nmB), (await readLink(nmB).catch(() => '')) ?? '')
  const targetA = (await readLink(nmA).catch(() => '')) ?? ''
  const targetB = (await readLink(nmB).catch(() => '')) ?? ''
  check(
    'A 与 B 指向同一份插件实体',
    targetA !== '' && targetA.toLowerCase() === targetB.toLowerCase(),
    `${targetA} | ${targetB}`,
  )
} else {
  // A brand-new volume has no installed payload yet, so there is nothing to
  // link and nothing to copy: the correct outcome is an empty profile that the
  // plugin installer fills once. Asserting a link here would fail on a root that
  // has never run an install, which is a test bug, not a product bug.
  info('全新卷尚无插件实体，跳过链接断言', payloadOf(ROOT))
  const nmA = join(a.paths.profileDir, 'node_modules')
  check(
    '全新卷不会伪造空的 node_modules 实体',
    !existsSync(nmA) || (await isLink(nmA)),
    nmA,
  )
}

// The decisive number: what a second workspace actually added to the volume.
const bytesA = await treeBytes(a.paths.dir)
const bytesB = await treeBytes(b.paths.dir)
info('A 工作区体积', `${(bytesA / 1024 / 1024).toFixed(2)} MB`)
info('B 工作区体积', `${(bytesB / 1024 / 1024).toFixed(2)} MB`)
check(
  'copy 模式的下限：第二工作区没有整份复制插件',
  homeA.sharedMode !== 'link' || bytesB < 50 * 1024 * 1024,
  `sharedMode=${homeA.sharedMode} B=${(bytesB / 1024 / 1024).toFixed(2)}MB`,
)

/* -------------------------------------------------------------------------- */
/* Stage 4 — the model choice survives a restart                              */
/* -------------------------------------------------------------------------- */

stage('stage 4 — chosen model survives a restart')

const patchA = await writeLaunchPatch(a.paths)
const overlayText = await fsp.readFile(patchA, 'utf8').catch(() => '')
check(
  '启停叠加层不再钉住默认模型（根本修复）',
  !/agent-default-model/.test(overlayText),
  /agent-default-model/.test(overlayText) ? 'overlay 仍含 agent-default-model' : 'overlay 干净',
)
check(
  '叠加层仍把 sessions 指进本工作区',
  overlayText.includes('session-persistence-jsonl') && overlayText.includes('sessions'),
  '',
)
check(
  '叠加层仍把 storages 指进本工作区',
  overlayText.includes('storage-json') && overlayText.includes('storages'),
  '',
)

const installation = await installationOf()
if (installation === undefined) {
  check('能找到本机 DSH 安装（动态层叠验证的前提）', false, 'resolveInstallation 返回 undefined，可用 --install 指定')
} else {
  // A scratch home cloned from a real used profile: `--dump-config` can only
  // resolve `agent-default-model` when the bundle layers are actually installed,
  // and a fresh test root has no plugin payload at all. node_modules is
  // junctioned, so this costs a link rather than a 1.1 GB copy.
  const SOURCE = LEGACY === undefined ? undefined : join(LEGACY, 'support', 'home', 'profiles', 'portable')
  const probeHome = join(ROOT, '_model-probe', 'home')
  const probeProfile = join(probeHome, 'profiles', 'portable')
  if (SOURCE !== undefined && existsSync(join(SOURCE, 'package.json'))) {
    await fsp.rm(join(ROOT, '_model-probe'), { recursive: true, force: true }).catch(() => undefined)
    await fsp.mkdir(probeProfile, { recursive: true })
    await fsp.copyFile(join(SOURCE, 'package.json'), join(probeProfile, 'package.json'))
    const modules = join(SOURCE, 'node_modules')
    if (existsSync(modules)) {
      // `cmd.exe /c mklink` cannot be driven from a straight spawn (its quoting
      // mangles the paths), so use the product's own link helper: same code
      // path the launcher relies on, and it reports failures instead of lying.
      const linked = await linkDir(modules, join(probeProfile, 'node_modules'))
        .then(() => ({ ok: true }))
        .catch((error) => ({ ok: false, error: String(error?.message ?? error) }))
      check('模型验证用 profile 已链接真实插件实体', linked.ok && (await isLink(join(probeProfile, 'node_modules'))), linked.error ?? '')
    }
    const CHOSEN = 'deepseek-pro-verify'
    const pin = `- id: agent-default-model\n  config:\n    provider: deepseek-account\n    model: ${CHOSEN}\n`
    await fsp.writeFile(join(probeProfile, 'cordis.patch.yml'), pin)

    // (a) the user's choice in the profile layer wins on its own…
    const alone = await composedModel(probeHome, undefined)
    check('profile 层的模型选择生效', alone.ok && alone.row?.model === CHOSEN, JSON.stringify(alone.row ?? alone.error))

    // (b) …and a launch overlay that pins the model would erase it. This is the
    // 0.1.16 mechanism, reproduced deliberately so the fix has a witness.
    const pinOverlay = join(ROOT, '_model-probe', 'overlay-pinned.yml')
    await fsp.writeFile(pinOverlay, '- id: agent-default-model\n  config:\n    provider: deepseek-account\n    model: deepseek-flash\n')
    const overridden = await composedModel(probeHome, pinOverlay)
    check(
      '（对照）钉模型的叠加层确实会覆盖用户选择',
      overridden.ok && overridden.row?.model === 'deepseek-flash',
      `overlay 生效模型=${overridden.row?.model ?? overridden.error}`,
    )

    // (c) the overlay this release actually generates must leave it alone.
    const restartOverlay = await writeLaunchPatch(a.paths)
    const afterRestart = await composedModel(probeHome, restartOverlay)
    check(
      '用本版本生成的叠加层重启后，模型仍是用户所选',
      afterRestart.ok && afterRestart.row?.model === CHOSEN,
      `重启后模型=${afterRestart.row?.model ?? afterRestart.error}`,
    )
  } else {
    info('跳过动态层叠验证：--legacy 未指向带插件实体的旧卷', String(SOURCE))
  }

  const plan = buildLaunchPlan({
    paths: a.paths,
    installation: { ...installation, harness: installation.command, electron: false },
    patchPath: patchA,
    port: 0,
  })
  check('启动计划带 --patch 指向本工作区叠加层', plan.args.includes('--patch') && plan.args.includes(patchA), '')
  check('启动计划把 DSH_HOME 指向本工作区 home', plan.env.DSH_HOME.toLowerCase() === a.paths.homeDir.toLowerCase(), plan.env.DSH_HOME)
  check('启动计划把 DSH_PROFILE 固定为 portable', plan.env.DSH_PROFILE === 'portable', plan.env.DSH_PROFILE)
  check('启动计划的 cwd 在本工作区工程目录', plan.cwd.toLowerCase() === a.paths.projectDir.toLowerCase(), plan.cwd)
}

/* -------------------------------------------------------------------------- */
/* Stage 4b — the profile overlay must survive the next open                  */
/* -------------------------------------------------------------------------- */

// Stage 4 proves the *generated launch overlay* stopped pinning the model. That
// is necessary but not sufficient: the model the user picks in the GUI is
// written by `agent-default-model.saveSelection()` into the profile's own
// `cordis.patch.yml`, and `ensureWorkspaceHome` runs on **every** open. Anything
// that rewrites that file while "seeding" therefore has to leave a user-chosen
// entry alone — otherwise the choice dies on the next launch, which is the same
// user-visible bug by a different route.
stage('stage 4b — a user-chosen model in the profile survives a restart')

{
  const persistRoot = join(ROOT, '_profile-persist')
  await fsp.rm(persistRoot, { recursive: true, force: true }).catch(() => undefined)
  await ensurePortableRoot(persistRoot)
  const fresh = await createWorkspace(persistRoot, { name: 'persist-probe' })
  await ensureWorkspaceHome(persistRoot, fresh.paths)
  const persistPatch = join(fresh.paths.profileDir, 'cordis.patch.yml')

  // The exact shape `saveSelection()` writes, plus a neighbouring entry and a
  // comment so a careless rewrite shows up as collateral damage.
  const CHOSEN_MODEL = 'deepseek-pro-persist'
  const chosen = [
    '# my own note',
    '- id: web',
    '  config:',
    '    searchProvider: ddg',
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    '    provider: deepseek-account',
    `    model: ${CHOSEN_MODEL}`,
    '- id: jobs',
    '  config:',
    '    x: 1',
    '',
  ].join('\n')
  await fsp.writeFile(persistPatch, chosen)

  // One more open == one more launch of the product.
  await ensureWorkspaceHome(persistRoot, fresh.paths)
  const after = await fsp.readFile(persistPatch, 'utf8').catch(() => '')
  check(
    '重启不会删掉用户在 GUI 里选的模型（profile 层）',
    after.includes(CHOSEN_MODEL),
    after === '' ? '(文件消失)' : after.split(/\r?\n/).filter((line) => line.trim() !== '').slice(0, 4).join(' | '),
  )
  check('重启不会顺手删掉同一文件里的其它条目', after.includes('- id: web') && after.includes('- id: jobs'), '')
  check('重启不会丢掉文件里的注释', after.includes('# my own note'), '')
}

/* -------------------------------------------------------------------------- */
/* Stage 4c — an upgraded volume's old pin is dropped by the seed copy        */
/* -------------------------------------------------------------------------- */

// Stage 4b protects a workspace's own overlay. This stage protects the *other*
// half of the same entry point: a volume created by 0.1.16 carries the pinned
// `agent-default-model` row in the SHARED profile still on the volume, and the
// first open of a workspace copies that whole `profiles` tree in one go. The
// strip therefore cannot live inside the per-file copy loop (the file is
// already there by then and the loop body is skipped) — a combination that
// silently left the pin in place, i.e. every new session still snapped back to
// `deepseek-flash` right after the fix that was supposed to stop it.
stage('stage 4c — 升级卷上旧 profile 里的 pin 会被剥离，其它条目保留')

{
  const upgradeRoot = join(ROOT, '_profile-upgrade')
  await fsp.rm(upgradeRoot, { recursive: true, force: true }).catch(() => undefined)
  await ensurePortableRoot(upgradeRoot)
  const upgradeLayout = layoutOf(upgradeRoot)
  const sharedProfile = join(upgradeLayout.sharedHome, 'profiles', 'portable')
  await fsp.mkdir(sharedProfile, { recursive: true })
  // The real 0.1.16 overlay carries a `name:` line too, so the block that has
  // to be removed is five lines, not four. The neighbouring `- id:` entries are
  // kept byte-for-byte; the size check below catches a strip that eats or
  // reflows an adjacent line.
  const PINNED_BLOCK = [
    '- id: agent-default-model',
    '  name: "@deepseek-ai/dsh-agent-default-model"',
    '  config:',
    '    provider: deepseek-account',
    '    model: deepseek-flash',
  ].join('\n')
  const sharedPatchPath = join(sharedProfile, 'cordis.patch.yml')
  const sharedText = [
    '# Profile overlay of the portable instance.',
    '- id: web',
    '  config:',
    '    searchProvider: ddg',
    PINNED_BLOCK,
    '- id: jobs',
    '',
  ].join('\n')
  await fsp.writeFile(sharedPatchPath, sharedText)
  const beforeBytes = (await fsp.stat(sharedPatchPath)).size

  const upgraded = await createWorkspace(upgradeRoot, { name: 'upgraded' })
  await ensureWorkspaceHome(upgradeRoot, upgraded.paths)
  const seeded = await fsp.readFile(join(upgraded.paths.profileDir, 'cordis.patch.yml'), 'utf8').catch(() => '')

  check('升级卷上 0.1.16 写进共享 profile 的模型 pin 被剥掉', !seeded.includes('deepseek-flash'), seeded.includes('deepseek-flash') ? 'deepseek-flash 仍在' : '')
  check('剥离 pin 不伤及同一文件的其它条目', seeded.includes('- id: web') && seeded.includes('searchProvider: ddg') && seeded.includes('- id: jobs'), '')
  // The strip runs on the WORKSPACE copy, never on the shared store: the store
  // must stay untouched so the volume is still a rollback point. So the sizes
  // to compare are the store file (unchanged) and the seeded copy (5 lines
  // shorter).
  const storeBytes = (await fsp.stat(sharedPatchPath)).size
  const seededBytes = Buffer.byteLength(seeded, 'utf8')
  const expectedBytes = Buffer.byteLength(sharedText, 'utf8') - PINNED_BLOCK.length - 1
  check(
    '剥离只删掉那 5 行，文件其余字节不变',
    storeBytes === beforeBytes && seededBytes === expectedBytes,
    `store=${storeBytes}(未改) seeded=${seededBytes} expected=${expectedBytes}`,
  )
  check(
    '剥离后没有留下空行或孤儿 name 行',
    !seeded.includes('name: "@deepseek-ai/dsh-agent-default-model"') && !/\n\n\n/.test(seeded) && !/^- id: \n/m.test(seeded),
    '',
  )
}

/* -------------------------------------------------------------------------- */
/* Stage 4d — a restored backup keeps the model it was taken with             */
/* -------------------------------------------------------------------------- */

// Restoring a backup re-seeds with `force: true`. If the strip were keyed on
// "did this call seed", that restore would wipe the model the user had chosen
// *before* taking the backup — a data loss dressed up as a fix. The gate is
// therefore "was there already a profile overlay here", not "did we seed".
stage('stage 4d — 备份还原后的 force 重播种不会删掉备份里的模型选择')

{
  const restoreRoot = join(ROOT, '_profile-restore')
  await fsp.rm(restoreRoot, { recursive: true, force: true }).catch(() => undefined)
  await ensurePortableRoot(restoreRoot)
  const restored = await createWorkspace(restoreRoot, { name: 'restored' })
  await ensureWorkspaceHome(restoreRoot, restored.paths)
  const restoredPatch = join(restored.paths.profileDir, 'cordis.patch.yml')
  const RESTORED_MODEL = 'deepseek-pro-restored'
  await fsp.writeFile(
    restoredPatch,
    [
      '# user note taken with the backup',
      '- id: agent-default-model',
      '  config:',
      '    provider: deepseek-account',
      `    model: ${RESTORED_MODEL}`,
      '',
    ].join('\n'),
  )

  // `restoreWorkspace` ends with exactly this call.
  await ensureWorkspaceHome(restoreRoot, restored.paths, { force: true })
  const afterRestore = await fsp.readFile(restoredPatch, 'utf8').catch(() => '')

  // The detail is the *failure* reason, so it must stay empty when the check
  // passes — `check()` prints it either way, and a PASS line reading "模型条目
  // 被删" is exactly the kind of contradiction that makes a green gate
  // untrustworthy.
  check(
    '还原后 force 重播种保留备份里的模型选择',
    afterRestore.includes(RESTORED_MODEL),
    afterRestore.includes(RESTORED_MODEL) ? '' : afterRestore === '' ? '(文件消失)' : '模型条目被删',
  )
  check('还原后 force 重播种保留文件的注释', afterRestore.includes('# user note taken with the backup'), '')
}

/* -------------------------------------------------------------------------- */
/* Stage 5 — hard links across the whole test root                            */
/* -------------------------------------------------------------------------- */

stage('stage 5 — no cross-directory hard links in the test root')
const suspects = await hardLinksUnder(ROOT)
info('nlink>1 的文件数', String(suspects.length))
let crossLinks = 0
for (const suspect of suspects) {
  const siblings = await hardLinkSiblings(suspect.path)
  const outside = siblings.filter((line) => {
    const normalized = line.replace(/\\/g, '/').toLowerCase()
    const rootNorm = ROOT.replace(/\\/g, '/').toLowerCase()
    return !normalized.includes(rootNorm) && !normalized.startsWith(rootNorm)
  })
  if (outside.length > 0) {
    crossLinks += 1
    console.log(`    ! ${suspect.path} → ${outside.join(', ')}`)
  }
}
check('测试根内没有跨目录硬链接', crossLinks === 0, `${crossLinks} 个文件被硬链接到测试根之外`)

/* -------------------------------------------------------------------------- */
/* Stage 6 — legacy volume upgrade path                                       */
/* -------------------------------------------------------------------------- */

if (LEGACY !== undefined) {
  stage('stage 6 — legacy volume upgrade path (on a copy, never the real volume)')

  check('旧卷存在', existsSync(LEGACY), LEGACY)
  const legacyHome = join(LEGACY, 'support', 'home')
  check('旧卷带 support/home 状态', existsSync(legacyHome), legacyHome)
  check(
    '旧卷的 home 路径就是新版本的共享仓库（不搬家）',
    legacyHome.toLowerCase() === sharedStoreOf(LEGACY).toLowerCase(),
    sharedStoreOf(LEGACY),
  )

  // The real volume may hold a live install a user is signed in to, so the
  // upgrade is rehearsed on a copy: the non-payload state is copied for real
  // (it is small and it is what the upgrade must carry over), and the 1.1 GB
  // package tree is junctioned because its bytes are not what this stage tests.
  const COPY = join(ROOT, '_legacy-copy')
  await fsp.rm(COPY, { recursive: true, force: true }).catch(() => undefined)
  await fsp.mkdir(join(COPY, 'support', 'home', 'profiles', 'portable'), { recursive: true })
  await fsp.mkdir(join(COPY, 'Portable-Workspaces'), { recursive: true })
  await fsp.mkdir(join(COPY, 'Projects'), { recursive: true })

  // Root marker of a 0.1.16 volume: `ensurePortableRoot` must adopt it instead
  // of re-identifying the stick (a new rootId would orphan every workspace).
  const legacyMarker = {
    kind: 'dsh-portable-root',
    format: 1,
    rootId: 'legacy-root-id-verify',
    createdAt: 1_700_000_000_000,
    name: 'legacy copy',
  }
  await fsp.writeFile(join(COPY, '.dsh-portable.json'), JSON.stringify(legacyMarker, null, 2))

  // Private state that MUST survive the upgrade.
  const legacyCredText = 'account:\n  legacy-user/alpha:\n    token: legacy-token\n'
  await fsp.writeFile(join(COPY, 'support', 'home', '.credentials.yaml'), legacyCredText)
  await fsp.writeFile(join(COPY, 'support', 'home', '.anonymous-user-id'), 'legacy-anon-id')
  await fsp.mkdir(join(COPY, 'support', 'home', 'storages'), { recursive: true })
  await fsp.writeFile(join(COPY, 'support', 'home', 'storages', 'meow-memory.db'), 'legacy-memory')
  await fsp.mkdir(join(COPY, 'support', 'home', 'profiles', 'portable'), { recursive: true })
  const legacyProfileDir = join(LEGACY, 'support', 'home', 'profiles', 'portable')
  for (const name of ['package.json', 'pnpm-workspace.yaml', 'cordis.patch.yml']) {
    const from = join(legacyProfileDir, name)
    if (existsSync(from)) await fsp.copyFile(from, join(COPY, 'support', 'home', 'profiles', 'portable', name))
  }
  // Payload + caches: junctioned in the copy so the upgrade links into them the
  // same way it would on the real stick.
  for (const name of ['node_modules']) {
    const target = join(legacyProfileDir, name)
    if (existsSync(target)) {
      await linkDir(target, join(COPY, 'support', 'home', 'profiles', 'portable', name)).catch(() => undefined)
    }
  }
  for (const name of ['attachments', 'cache']) {
    const target = join(legacyHome, name)
    if (existsSync(target)) {
      await linkDir(target, join(COPY, 'support', 'home', name)).catch(() => undefined)
    }
  }
  // A workspace created by 0.1.16: it has a manifest but no per-workspace home.
  const oldId = 'ws-legacy0001'
  const oldDir = join(COPY, 'Portable-Workspaces', oldId)
  await fsp.mkdir(join(oldDir, 'sessions'), { recursive: true })
  await fsp.mkdir(join(COPY, 'Projects', oldId), { recursive: true })
  await fsp.writeFile(join(oldDir, 'workspace.json'), JSON.stringify({
    format: 1,
    id: oldId,
    name: '旧卷工作区',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    rootId: 'legacy-root-id-verify',
    password: null,
    passwordHint: '',
    recovery: null,
    plugins: [],
    notes: '',
  }, null, 2))

  const adopted = await ensurePortableRoot(COPY)
  check('旧卷根标记被沿用（不重新生成 rootId）', adopted.marker.rootId === 'legacy-root-id-verify', adopted.marker.rootId)
  check('旧卷被识别为已存在根', adopted.created === false, `created=${adopted.created}`)

  const listed = await listWorkspaces(COPY)
  check('旧卷工作区能被列出', listed.length === 1, listed.map((entry) => entry.manifest.id).join(','))

  const before = await treeBytes(join(COPY, 'support', 'home'))
  const oldPaths = workspacePaths(COPY, oldId)
  check('旧卷工作区的 home 现在指向自己的目录', isInside(oldPaths.dir, oldPaths.homeDir), oldPaths.homeDir)
  check('旧卷工作区升级前没有 home', !existsSync(join(oldPaths.dir, '.dsh-portable-home.json')), '')

  const upgraded = await ensureWorkspaceHome(COPY, oldPaths)
  const markerUp = await readHomeMarker(oldPaths)
  check('升级写入 home 标记', markerUp !== undefined, JSON.stringify(markerUp?.sharedMode))
  check('升级把凭据播种进新 home', await fsp.readFile(join(oldPaths.homeDir, '.credentials.yaml'), 'utf8')
    .then((text) => text === legacyCredText).catch(() => false), oldPaths.homeDir)
  check('升级把 storages 播种进新 home', await fsp.readFile(join(oldPaths.homeDir, 'storages', 'meow-memory.db'), 'utf8')
    .then((text) => text === 'legacy-memory').catch(() => false), '')
  check('旧 home 未被删除（回滚仍可用）', existsSync(join(COPY, 'support', 'home', 'profiles', 'portable', 'cordis.patch.yml')), '')
  check('升级后凭据与旧 home 是两份独立文件', await inodeOf(join(oldPaths.homeDir, '.credentials.yaml')) !== await inodeOf(join(COPY, 'support', 'home', '.credentials.yaml')), '硬链接会共享 inode')

  const nmUpgraded = join(oldPaths.profileDir, 'node_modules')
  check(
    '升级工作区的插件是链接而非复制',
    upgraded.sharedMode !== 'link' || (await isLink(nmUpgraded)),
    (await readLink(nmUpgraded).catch(() => '')) ?? '',
  )
  const bytesUpgraded = await treeBytes(oldPaths.dir)
  check('升级工作区没有复制整份插件', bytesUpgraded < 200 * 1024 * 1024, `${(bytesUpgraded / 1024 / 1024).toFixed(2)} MB`)
  const after = await treeBytes(join(COPY, 'support', 'home'))
  info('旧 store 体积', `${(before / 1048576).toFixed(2)} → ${(after / 1048576).toFixed(2)} MB`)

  const twice = await ensureWorkspaceHome(COPY, oldPaths)
  check('重复 ensure 是幂等的', twice.seeded === true, `seeded=${twice.seeded}`)
  check(
    '幂等重跑没有覆盖用户已改的凭据',
    await fsp.readFile(join(oldPaths.homeDir, '.credentials.yaml'), 'utf8').then((text) => text === legacyCredText).catch(() => false),
    '',
  )
}

/* -------------------------------------------------------------------------- */
/* Report                                                                     */
/* -------------------------------------------------------------------------- */

const failed = checks.filter((entry) => entry.passed === false)
const graded = checks.filter((entry) => entry.informational !== true)
console.log(`\n=== 汇总：${graded.length - failed.length}/${graded.length} 通过（${checks.length - graded.length} 条仅供参考）===`)
if (failed.length > 0) {
  console.log('失败项：')
  for (const entry of failed) console.log(`  - [${entry.stage}] ${entry.name}${entry.detail === '' ? '' : ` — ${entry.detail}`}`)
}
console.log(`\n测试根保留供审计：${ROOT}`)
exit(failed.length === 0 ? 0 : 1)
