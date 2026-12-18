/**
 * The portable DSH profile that lives on the volume, and the plugin inventory
 * checks that gate opening a workspace on a new machine.
 *
 * A profile in DSH is three files in one directory:
 *
 *     <home>/profiles/<name>/
 *       package.json        — `dsh.profile.bundles` (ordered) + `dependencies`
 *       cordis.patch.yml    — profile-local overlay, applied after the bundles
 *       pnpm-workspace.yaml — pnpm settings for this directory
 *
 * `portable` is not one of the shipped template names, so nothing creates it
 * for us: the first workspace opened on a volume scaffolds it here.
 *
 * @module dsh-portable-workspace/lib/profile
 */

import { spawn } from 'node:child_process'
import { existsSync, promises as fsp } from 'node:fs'
import { join, normalize, parse } from 'node:path'

import { PORTABLE_BUNDLES, PROFILE_NAME } from './constants.js'
import { readAsarJson, asarPackagesIn, asarHas } from './asar.js'
import { appendLog, ensureDir, exists, isMissing, listDir, lstatOrUndefined, readJson, readText, removeTree, statOrUndefined, writeJson, writeText } from './fsx.js'

/** Comment header of a freshly scaffolded profile overlay. */
const PATCH_TEMPLATE = [
  '# Profile overlay of the portable instance.',
  '# Workspace-specific roots are layered on top of this file at launch time,',
  '# so keep this list empty unless a setting must apply to every workspace.',
  '[]',
  '',
].join('\n')

/** pnpm settings DSH writes for every profile. */
const PNPM_WORKSPACE = ['packages:', '  - .', '', 'nodeLinker: hoisted', 'autoInstallPeers: false', ''].join('\n')

/** A package name as pnpm accepts it in a dependency key. */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i

/**
 * Build the three profile files when they are missing.
 *
 * Existing files are never rewritten: a user who edited the overlay or pinned a
 * plugin version keeps that edit across machines.
 *
 * @param paths - Result of `workspacePaths(root, id)`; only `profileDir` is used.
 *   Since 0.1.17 the profile belongs to one workspace, so this is no longer a
 *   portable-root layout.
 * @param options - `{ bundles?: string[] }`.
 * @returns `{ dir, created }` where `created` lists the written file names.
 */
export async function ensurePortableProfile(paths, options = {}) {
  const dir = paths.profileDir
  await ensureDir(dir)
  const bundles = Array.isArray(options.bundles) && options.bundles.length > 0 ? options.bundles : PORTABLE_BUNDLES
  const created = []

  const manifestPath = join(dir, 'package.json')
  if (!(await exists(manifestPath))) {
    await writeJson(manifestPath, {
      name: `dsh-profile-${PROFILE_NAME}`,
      private: true,
      dependencies: {},
      dsh: { profile: { bundles } },
    })
    created.push('package.json')
  }

  const patchPath = join(dir, 'cordis.patch.yml')
  if (!(await exists(patchPath))) {
    await writeText(patchPath, PATCH_TEMPLATE)
    created.push('cordis.patch.yml')
  }

  const workspacePath = join(dir, 'pnpm-workspace.yaml')
  if (!(await exists(workspacePath))) {
    await writeText(workspacePath, PNPM_WORKSPACE)
    created.push('pnpm-workspace.yaml')
  }

  // A profile copied from another volume can carry a stale .modules.yaml whose
  // absolute store paths no longer match this drive; heal before the first pnpm run.
  await healStaleStore(dir).catch(() => false)

  return { dir, created }
}

/**
 * Read the declared bundle list and dependencies of a profile.
 *
 * @param dir - Absolute profile directory.
 * @returns `{ bundles, dependencies }`; both empty when the profile is missing.
 */
export async function readProfile(dir) {
  const manifest = await readJson(join(dir, 'package.json')).catch(() => undefined)
  if (manifest == null || typeof manifest !== 'object') return { bundles: [], dependencies: {} }
  const dsh = manifest.dsh != null && typeof manifest.dsh === 'object' ? manifest.dsh : {}
  const profile = dsh.profile != null && typeof dsh.profile === 'object' ? dsh.profile : {}
  const bundles = Array.isArray(profile.bundles) ? profile.bundles.filter((name) => typeof name === 'string') : []
  const dependencies = manifest.dependencies != null && typeof manifest.dependencies === 'object' ? manifest.dependencies : {}
  return { bundles, dependencies }
}

/**
 * Packages already available to a portable instance on this machine.
 *
 * Three places can satisfy a dependency, in DSH's own resolution order:
 *  1. the profile's own `node_modules` (what `dsh plugin add` installed),
 *  2. the packages shipped inside `app.asar` (everything `@deepseek-ai/*`),
 *  3. a `node_modules` directory next to the installation.
 *
 * @param options - `{ profileDir, installation }`.
 * @returns `{ packages: Map<string, string>, sources }` mapping name → where it came from.
 */
export async function installedPackages(options = {}) {
  const packages = new Map()
  const sources = {}

  const profileDir = options.profileDir
  if (typeof profileDir === 'string' && profileDir !== '') {
    const { dependencies } = await readProfile(profileDir)
    for (const name of Object.keys(dependencies)) {
      // A dependency key in package.json is only a declaration. pnpm may have
      // died halfway through materialising the tree, leaving the key present
      // while node_modules/<name> is missing or only half-written. Treating
      // the declaration as proof of installation made the launcher skip the
      // install dialog and boot a broken instance.
      if (PACKAGE_NAME.test(name) && (await packageInstallState(profileDir, name)).ok) {
        packages.set(name, 'profile')
        sources[name] = 'profile'
      }
    }
  }

  const asarPath = options.installation?.asar
  if (typeof asarPath === 'string' && asarPath !== '') {
    const scoped = await asarPackagesIn(asarPath, 'dsh/node_modules/@deepseek-ai')
    for (const name of scoped) {
      const full = `@deepseek-ai/${name}`
      if (!packages.has(full)) {
        packages.set(full, 'installation')
        sources[full] = 'installation'
      }
    }
    const unscoped = await asarPackagesIn(asarPath, 'dsh/node_modules')
    for (const name of unscoped) {
      if (!packages.has(name)) {
        packages.set(name, 'installation')
        sources[name] = 'installation'
      }
    }
  }

  return { packages, sources }
}

/**
 * Version of the DSH runtime this installation carries.
 *
 * @param installation - Result of `resolveInstallation`.
 * @returns the version string, or `undefined`.
 */
export async function dshVersionOf(installation) {
  const asarPath = installation?.asar
  if (typeof asarPath !== 'string' || asarPath === '') return undefined
  const manifest = await readAsarJson(asarPath, 'dsh/package.json')
  return typeof manifest?.version === 'string' ? manifest.version : undefined
}

/**
 * Check the plugin list a workspace declares against what this machine has.
 *
 * @param declared - `[{ name, version?, optional? }]` from the workspace manifest.
 * @param options - `{ profileDir, installation }`.
 * @returns `{ items, missing, optionalMissing, allPresent }`.
 */
export async function checkPlugins(declared, options = {}) {
  const list = Array.isArray(declared) ? declared.filter(isDeclaredPlugin) : []
  if (list.length === 0) return { items: [], missing: [], optionalMissing: [], allPresent: true }
  const { packages } = await installedPackages(options)
  const items = list.map((entry) => {
    const present = packages.has(entry.name)
    return {
      name: entry.name,
      version: typeof entry.version === 'string' ? entry.version : '',
      optional: entry.optional === true,
      present,
      source: packages.get(entry.name) ?? '',
      spec: specOf(entry),
    }
  })
  const missing = items.filter((item) => !item.present && !item.optional)
  const optionalMissing = items.filter((item) => !item.present && item.optional)
  return { items, missing, optionalMissing, allPresent: missing.length === 0 && optionalMissing.length === 0 }
}

/**
 * Normalize a plugin entry coming from a manifest or a browser request.
 *
 * @returns `{ name, version, optional }`, or `undefined` when the name is unusable.
 */
export function normalizePluginEntry(raw) {
  if (raw == null || typeof raw !== 'object') return undefined
  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (name === '' || !PACKAGE_NAME.test(name)) return undefined
  const version = typeof raw.version === 'string' ? raw.version.trim() : ''
  return { name, version, optional: raw.optional === true }
}

/** Installation spec of one declared plugin. */
export function specOf(entry) {
  return typeof entry.version === 'string' && entry.version !== '' ? `${entry.name}@${entry.version}` : entry.name
}

function isDeclaredPlugin(value) {
  return normalizePluginEntry(value) !== undefined
}

/* -------------------------------------------------------------------------- */
/* Installing into the portable profile                                       */
/* -------------------------------------------------------------------------- */

/** Locate the pnpm entry point that ships with the desktop installation. */
export function pnpmEntryOf(installation) {
  return typeof installation?.pnpm === 'string' && installation.pnpm !== '' ? installation.pnpm : undefined
}

/** Parse the storeDir / virtualStoreDir JSON-string values from .modules.yaml. */
function storeFieldsOf(text) {
  const fields = {}
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    for (const key of ['storeDir', 'virtualStoreDir']) {
      if (!trimmed.startsWith(`"${key}"`)) continue
      const colon = trimmed.indexOf(':')
      if (colon < 0) continue
      const raw = trimmed.slice(colon + 1).trim().replace(/,$/, '').trim()
      try {
        const value = JSON.parse(raw)
        if (typeof value === 'string') fields[key] = value
      } catch {
        // ignore a malformed line
      }
    }
  }
  return fields
}

/**
 * Heal a portable profile whose pnpm store metadata points at another drive.
 *
 * pnpm records absolute storeDir / virtualStoreDir in node_modules/.modules.yaml.
 * When the volume is moved (or the old drive letter disappears) those paths no
 * longer match what pnpm computes now, so the next add / update fails with
 * ERR_PNPM_UNEXPECTED_STORE. Plain `pnpm install`, `--store-dir`, or editing the
 * recorded fields does NOT recover; deleting .modules.yaml and letting pnpm
 * rebuild it is the only reliable cure, and it keeps the installed packages.
 *
 * @param profileDir - Absolute portable profile directory.
 * @param options - `{ dryRun?: boolean }`: report the decision without deleting.
 * @returns {Promise<boolean>} true when the metadata is stale (and, unless dryRun, was removed).
 */
export async function healStaleStore(profileDir, options = {}) {
  const modulesFile = join(profileDir, 'node_modules', '.modules.yaml')
  const text = await readText(modulesFile).catch(() => undefined)
  if (typeof text !== 'string' || text === '') return false
  const { storeDir, virtualStoreDir } = storeFieldsOf(text)
  if (typeof storeDir !== 'string' && typeof virtualStoreDir !== 'string') return false
  const norm = (value) => normalize(String(value)).replace(/[\\/]+$/, '').toLowerCase()
  const volumeOf = (value) => parse(String(value)).root.replace(/[\\/]/g, '').toLowerCase()
  const expectedVirtual = norm(join(profileDir, 'node_modules', '.pnpm'))
  const missingVolumeOf = (value) => {
    const root = parse(String(value)).root
    if (root === '') return false
    try {
      return !existsSync(root)
    } catch {
      return true
    }
  }
  let stale = false
  if (typeof virtualStoreDir === 'string' && norm(virtualStoreDir) !== expectedVirtual) stale = true
  // The old drive letter may have disappeared entirely (e.g. a USB volume moved
  // from H: to F:), or now point at a different volume than the profile.
  if (typeof storeDir === 'string' && volumeOf(storeDir) !== volumeOf(profileDir)) stale = true
  if (typeof storeDir === 'string' && missingVolumeOf(storeDir)) stale = true
  if (typeof virtualStoreDir === 'string' && missingVolumeOf(virtualStoreDir)) stale = true
  if (!stale) return false
  if (options.dryRun === true) return true
  try {
    await fsp.unlink(modulesFile)
    return true
  } catch {
    return false
  }
}

/**
 * Snapshot the third-party plugins installed in a (source) portable profile as
 * a workspace plugin declaration. @deepseek-ai/* packages ship with the host
 * and are always present, so they are omitted; local link:/file:/workspace:/
 * portal: dependencies cannot be reinstalled from a registry and are omitted too.
 *
 * @param profileDir - Absolute profile directory, e.g. `workspacePaths(root, id).profileDir`.
 * @returns {Promise<Array<{ name: string, version: string, optional: boolean }>>}
 */
export async function snapshotPlugins(profileDir) {
  const manifest = await readJson(join(profileDir, 'package.json')).catch(() => undefined)
  if (manifest == null || typeof manifest !== 'object') return []
  const dependencies = manifest.dependencies != null && typeof manifest.dependencies === 'object' ? manifest.dependencies : {}
  const result = []
  for (const [name, version] of Object.entries(dependencies)) {
    if (name.startsWith('@deepseek-ai/')) continue
    const v = typeof version === 'string' ? version.trim() : ''
    if (v.startsWith('link:') || v.startsWith('file:') || v.startsWith('workspace:') || v.startsWith('portal:')) continue
    const entry = normalizePluginEntry({ name, version: v, optional: false })
    if (entry !== undefined) result.push(entry)
  }
  return result
}

/**
 * Run one pnpm command inside the portable profile.
 *
 * The command is spawned with the node that ships in the installation, so a
 * machine without node or pnpm on PATH can still install plugins onto the
 * volume.
 *
 * @param installation - Result of `resolveInstallation`.
 * @param profileDir - Absolute portable profile directory.
 * @param args - pnpm arguments, e.g. `['add', 'pkg@1.2.3']`.
 * @param options - `{ logPath?, timeoutMs? }`.
 * @returns `{ code, output }`; `code` is `-1` when pnpm is unavailable.
 */
export async function runPnpm(installation, profileDir, args, options = {}) {
  const entry = pnpmEntryOf(installation)
  const node = typeof installation?.node === 'string' && installation.node !== '' ? installation.node : process.execPath
  if (entry === undefined) {
    return { code: -1, output: '这台电脑上没有找到随 DSH 一起安装的 pnpm，无法自动安装插件。' }
  }
  const argv = [entry, '--dir', profileDir, ...args]
  // A profile moved between drives keeps stale absolute store paths in
  // node_modules/.modules.yaml; pnpm then refuses to link (see healStaleStore).
  // Heal right before every run so a plain add/update rebuilds the metadata.
  await healStaleStore(profileDir).catch(() => false)
  // A cold install of a real DSH plugin pulls a few hundred transitive
  // packages. On a USB volume that can exceed three minutes, so keep the
  // ceiling generous; warm installs (store cached / already installed) return
  // in milliseconds and never come close to it.
  const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : 300_000
  return new Promise((resolve) => {
    let output = ''
    let settled = false
    let child
    const finish = (code) => {
      if (settled) return
      settled = true
      resolve({ code, output })
    }
    try {
      child = spawn(node, argv, {
        cwd: profileDir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, npm_config_yes: 'true' },
      })
    } catch (error) {
      finish(-1)
      output += String(error)
      return
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* already gone */
      }
      finish(-2)
    }, timeoutMs)
    timer.unref?.()
    const collect = (chunk) => {
      const text = String(chunk)
      output += text
      if (typeof options.logPath === 'string') void appendLog(options.logPath, text.replace(/\s+$/, ''))
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)
    child.on('error', (error) => {
      clearTimeout(timer)
      output += String(error)
      finish(-1)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      finish(typeof code === 'number' ? code : -1)
    })
  })
}

/* -------------------------------------------------------------------------- */
/* Profile health and transactional pnpm operations                           */
/* -------------------------------------------------------------------------- */

/**
 * Read one installed package from the profile's own node_modules.
 *
 * A package is usable only when its directory and package.json are both
 * present and parseable. Checking the dependency key in profile/package.json
 * is not enough: pnpm writes that key before it finishes linking the tree.
 */
async function packageInstallState(profileDir, name) {
  const pkgDir = join(profileDir, 'node_modules', ...name.split('/'))
  let stat
  try {
    stat = await statOrUndefined(pkgDir)
  } catch {
    return { ok: false, reason: 'unreadable' }
  }
  if (stat?.isDirectory() !== true) return { ok: false, reason: 'missing' }
  let raw
  try {
    raw = await fsp.readFile(join(pkgDir, 'package.json'), 'utf8')
  } catch (error) {
    return { ok: false, reason: isMissing(error) ? 'missing-manifest' : 'unreadable-manifest' }
  }
  let pkg
  try {
    pkg = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    return { ok: false, reason: 'invalid-manifest' }
  }
  if (pkg == null || typeof pkg !== 'object' || Array.isArray(pkg)) return { ok: false, reason: 'invalid-manifest' }
  return {
    ok: true,
    version: typeof pkg.version === 'string' ? pkg.version : '',
    hasBundle: pkg.dsh?.bundle !== undefined,
  }
}

const TRANSACTION_PREFIX = '.dsh-pnpm-tx-'
const TRANSACTION_JOURNAL = 'journal.json'
const TRANSACTION_BACKUP = 'node_modules.backup'
const TRANSACTION_FILES = 'files'
const PROFILE_LOCK = '.dsh-pnpm.lock'
const REPAIRABLE_CODES = new Set([
  'missing-node-modules',
  'invalid-node-modules',
  'broken-node-modules-link',
  'unreadable-node-modules',
  'missing-dependency',
  'corrupt-dependency',
  'missing-bundle',
  'corrupt-bundle',
  'interrupted-repair',
])
// pnpm may rewrite package.json and its lockfile during `add`. Snapshot them
// beside the old node_modules so a failed install rolls back as one unit.
const GUARDED_PROFILE_FILES = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'pnpmfile.cjs', '.npmrc']

function codedError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Inspect a portable profile without changing any file.
 *
 * `.modules.yaml` absence is deliberately a warning, not an error: DSH can
 * load an intact hoisted tree without it and the next pnpm run rebuilds it.
 * Missing/corrupt packages and interrupted transactions, on the other hand,
 * are real reasons to stop before spawning an instance.
 *
 * @param profileDir - Absolute portable profile directory.
 * @returns a structured health report with `errors`, `warnings`, `repairable`
 *   and per-dependency/bundle details.
 */
export async function inspectProfileHealth(profileDir) {
  const errors = []
  const warnings = []
  const error = (code, message, extra = {}) => errors.push({ severity: 'error', code, message, ...extra })
  const warn = (code, message, extra = {}) => warnings.push({ severity: 'warning', code, message, ...extra })
  const finish = (fields) => {
    const issues = [...errors, ...warnings]
    const ok = errors.length === 0
    const status = errors.length > 0 ? 'broken' : warnings.length > 0 ? 'warning' : 'healthy'
    const repairable = errors.length === 0 || errors.every((item) => REPAIRABLE_CODES.has(item.code))
    return {
      profileDir,
      ok,
      healthy: ok,
      status,
      repairable,
      ...fields,
      errors,
      warnings,
      issues,
      counts: {
        dependencies: fields.dependencies?.length ?? 0,
        missingDependencies: fields.dependencies?.filter((item) => !item.installed).length ?? 0,
        bundles: fields.bundles?.length ?? 0,
        errors: errors.length,
        warnings: warnings.length,
      },
    }
  }
  if (typeof profileDir !== 'string' || profileDir === '') {
    error('profile-dir-missing', '没有可用的便携 profile 目录。')
    return finish({ initialized: false, manifestReadable: false, modules: 'missing', metadata: 'missing', dependencies: [], bundles: [] })
  }

  const manifestPath = join(profileDir, 'package.json')
  let rawManifest
  try {
    rawManifest = await fsp.readFile(manifestPath, 'utf8')
  } catch (readError) {
    if (isMissing(readError)) {
      // A brand-new workspace has not had its profile scaffolded yet. That is
      // a normal state for /state scans, not a broken installation.
      return finish({ initialized: false, manifestReadable: true, modules: 'missing', metadata: 'missing', dependencies: [], bundles: [] })
    }
    error('manifest-unreadable', '无法读取 profile 的 package.json。')
    return finish({ initialized: true, manifestReadable: false, modules: 'missing', metadata: 'missing', dependencies: [], bundles: [] })
  }
  let manifest
  try {
    manifest = JSON.parse(rawManifest.replace(/^\uFEFF/, ''))
  } catch {
    error('manifest-invalid', 'profile 的 package.json 不是有效的 JSON，无法自动修复。')
    return finish({ initialized: true, manifestReadable: false, modules: 'missing', metadata: 'missing', dependencies: [], bundles: [] })
  }
  if (manifest == null || typeof manifest !== 'object' || Array.isArray(manifest)) {
    error('manifest-invalid', 'profile 的 package.json 格式不正确，无法自动修复。')
    return finish({ initialized: true, manifestReadable: false, modules: 'missing', metadata: 'missing', dependencies: [], bundles: [] })
  }

  const rawDependencies = manifest.dependencies
  if (rawDependencies != null && (typeof rawDependencies !== 'object' || Array.isArray(rawDependencies))) {
    error('manifest-invalid', 'profile 的 dependencies 字段格式不正确，无法自动修复。')
  }
  const dependencyEntries = rawDependencies != null && typeof rawDependencies === 'object' && !Array.isArray(rawDependencies)
    ? Object.entries(rawDependencies)
    : []
  const dsh = manifest.dsh != null && typeof manifest.dsh === 'object' ? manifest.dsh : {}
  const profile = dsh.profile != null && typeof dsh.profile === 'object' ? dsh.profile : {}
  if (profile.bundles != null && !Array.isArray(profile.bundles)) {
    error('manifest-bundles-invalid', 'profile 的 dsh.profile.bundles 不是数组，无法自动修复。')
  }
  const enabledBundles = Array.isArray(profile.bundles)
    ? profile.bundles.filter((name) => typeof name === 'string' && name !== '')
    : []

  const nodeModulesPath = join(profileDir, 'node_modules')
  let modules = 'missing'
  try {
    const entry = await lstatOrUndefined(nodeModulesPath)
    if (entry !== undefined) {
      if (entry.isSymbolicLink()) {
        const target = await statOrUndefined(nodeModulesPath)
        modules = target?.isDirectory() === true ? 'junction' : 'broken-link'
      } else if (entry.isDirectory()) {
        modules = 'directory'
      } else {
        modules = 'invalid'
      }
    }
  } catch {
    modules = 'unreadable'
  }
  const modulesUsable = modules === 'directory' || modules === 'junction'
  if (modules === 'missing' && dependencyEntries.length > 0) {
    error('missing-node-modules', `node_modules 不存在，但 package.json 声明了 ${dependencyEntries.length} 个依赖。`)
  } else if (modules === 'broken-link') {
    error('broken-node-modules-link', 'node_modules 链接指向的目标不存在。')
  } else if (modules === 'invalid') {
    error('invalid-node-modules', 'node_modules 不是目录或有效链接。')
  } else if (modules === 'unreadable') {
    error('unreadable-node-modules', '无法访问 node_modules。')
  }

  const dependencies = []
  const states = new Map()
  for (const [name, spec] of dependencyEntries) {
    if (!PACKAGE_NAME.test(name) || typeof spec !== 'string' || spec.trim() === '') {
      error('manifest-invalid', `package.json 中存在无效依赖声明：${name}。`)
      dependencies.push({ name, spec: String(spec ?? ''), installed: false, version: '', healthy: false, reason: 'invalid-declaration' })
      continue
    }
    // package.json exists but node_modules itself is unusable: one top-level
    // error is enough, listing every dependency as independently corrupt would
    // bury the actual cause under noise.
    if (!modulesUsable) {
      dependencies.push({ name, spec, installed: false, version: '', healthy: false, reason: 'modules-unusable' })
      continue
    }
    const state = await packageInstallState(profileDir, name)
    states.set(name, state)
    dependencies.push({ name, spec, installed: state.ok, version: state.version ?? '', healthy: state.ok, reason: state.reason ?? '' })
    if (!state.ok) {
      // The package directory is absent => not installed. The directory is
      // there but its manifest is gone/unreadable => half-written/corrupt.
      const code = state.reason === 'missing' ? 'missing-dependency' : 'corrupt-dependency'
      const detail = state.reason === 'missing' ? '目录不存在' : state.reason === 'missing-manifest' ? '缺少 package.json' : 'package.json 无法读取或已损坏'
      error(code, `依赖 ${name} 未完整安装（${detail}）。`, { name })
    }
  }

  const bundles = []
  for (const name of enabledBundles) {
    const builtin = name.startsWith('@deepseek-ai/')
    if (builtin && !dependencyEntries.some(([dep]) => dep === name)) {
      bundles.push({ name, present: true, version: '', builtin: true })
      continue
    }
    if (!modulesUsable) {
      bundles.push({ name, present: false, version: '', builtin: false })
      continue
    }
    const state = states.get(name) ?? await packageInstallState(profileDir, name)
    bundles.push({ name, present: state.ok, version: state.version ?? '', builtin, hasBundle: state.ok ? state.hasBundle === true : undefined })
    if (!state.ok) {
      if (!states.has(name)) {
        const code = state.reason === 'missing' ? 'missing-bundle' : 'corrupt-bundle'
        error(code, `已启用的插件 ${name} 未完整安装。`, { name })
      }
    } else if (!state.hasBundle && !builtin) {
      error('bundle-manifest-missing', `已启用的 ${name} 没有声明 dsh.bundle。`, { name })
    }
  }

  let metadata = 'missing'
  const metadataPath = join(nodeModulesPath, '.modules.yaml')
  const metadataExists = modulesUsable && (await lstatOrUndefined(metadataPath)) !== undefined
  if (metadataExists) {
    metadata = 'present'
    try {
      if (await healStaleStore(profileDir, { dryRun: true })) {
        metadata = 'stale'
        warn('modules-metadata-stale', 'node_modules/.modules.yaml 记录了旧的磁盘路径；打开时会被清理，pnpm 下次会重建。')
      }
    } catch {
      metadata = 'invalid'
      warn('modules-metadata-invalid', 'node_modules/.modules.yaml 无法解析；下次 pnpm 运行时会重建。')
    }
  } else if (modulesUsable) {
    warn('modules-metadata-missing', 'node_modules/.modules.yaml 缺失（仅提醒）。依赖树本体完整时不影响加载，下次 pnpm 操作会重建。')
  }

  if (modulesUsable) {
    const leftovers = []
    for (const entry of await listDir(nodeModulesPath).catch(() => [])) {
      if (entry.isDirectory && (entry.name.includes('_tmp_') || entry.name.startsWith('.dsh-tmp-'))) leftovers.push(entry.name)
    }
    if (leftovers.length > 0) {
      const sample = leftovers.slice(0, 5).join('、')
      warn('temporary-residue', `node_modules 里留有 ${leftovers.length} 个未完成的临时目录：${sample}${leftovers.length > 5 ? ' 等' : ''}。`, { entries: leftovers.slice(0, 20) })
    }
  }

  let activeTransaction = ''
  for (const entry of await listDir(profileDir).catch(() => [])) {
    if (!entry.isDirectory || !entry.name.startsWith(TRANSACTION_PREFIX)) continue
    let journal
    try {
      journal = await readJson(join(entry.path, TRANSACTION_JOURNAL))
    } catch {
      journal = undefined
    }
    if (journal == null || typeof journal !== 'object') {
      warn('leftover-transaction', '发现一个没有有效日志的 pnpm 事务目录，可在修复时清理。', { transaction: entry.name })
      continue
    }
    const owner = Number(journal.pid)
    if (journal.phase !== 'installed' && Number.isFinite(owner) && owner > 0 && processAlive(owner)) {
      activeTransaction = entry.name
      warn('repair-in-progress', '这个工作区正在执行插件依赖安装或修复，请等待完成。', { transaction: entry.name })
      continue
    }
    if (journal.phase === 'installed') {
      warn('leftover-transaction', '上一次 pnpm 操作已安装成功，仅剩备份目录待清理。', { transaction: entry.name })
      continue
    }
    error('interrupted-repair', '上一次插件安装或修复在完成前中断，可能只留下半套 node_modules。', { transaction: entry.name })
  }
  if (activeTransaction !== '') warn('active-transaction', '另一个 pnpm 操作正在使用这个 profile。', { transaction: activeTransaction })

  return finish({
    initialized: true,
    manifestReadable: true,
    modules,
    metadata,
    dependencies,
    bundles,
    enabledBundles,
  })
}

/** Remove a file, real directory, symlink or Windows junction without following links. */
async function removeEntry(path) {
  const stat = await lstatOrUndefined(path)
  if (stat === undefined) return
  if (stat.isSymbolicLink()) {
    try {
      await fsp.unlink(path)
    } catch (error) {
      if (isMissing(error)) return
      // On Windows a directory junction is removed with rmdir, not unlink.
      await fsp.rmdir(path).catch((removeError) => {
        if (!isMissing(removeError)) throw removeError
      })
    }
    return
  }
  await removeTree(path)
}

async function restoreGuardedProfileFiles(profileDir, txDir, journal) {
  const snapshots = join(txDir, TRANSACTION_FILES)
  for (const name of GUARDED_PROFILE_FILES) {
    const snapshot = join(snapshots, name)
    const target = join(profileDir, name)
    if (await lstatOrUndefined(snapshot) !== undefined) {
      await fsp.copyFile(snapshot, target)
    } else if (journal?.originalFiles?.[name] === false) {
      const entry = await lstatOrUndefined(target)
      if (entry !== undefined) await removeEntry(target)
    }
  }
}

/**
 * Restore the pre-transaction profile after pnpm failed or was interrupted.
 * The old node_modules lives in the same transaction directory (same volume),
 * so restoring is an atomic rename, not a long copy.
 */
async function rollbackTransaction(profileDir, txDir, journal) {
  const live = join(profileDir, 'node_modules')
  const backup = join(txDir, TRANSACTION_BACKUP)
  const backupEntry = await lstatOrUndefined(backup)
  const phase = journal?.phase ?? 'preparing'
  if (backupEntry !== undefined) {
    await removeEntry(live)
    await fsp.rename(backup, live)
  } else if (journal?.hadModules === true && (phase === 'installing' || phase === 'verifying' || phase === 'installed')) {
    throw codedError('restore-failed', '旧依赖备份不存在，为避免破坏现场，已保留当前目录等待人工处理。')
  } else if (journal?.hadModules !== true && phase !== 'preparing') {
    // There was no old tree: pnpm may have created a partial new one.
    await removeEntry(live)
  }
  await restoreGuardedProfileFiles(profileDir, txDir, journal)
  await removeTree(txDir)
}

/** Restore or clean transactions left behind by a killed pnpm process. */
async function recoverTransactions(profileDir) {
  const result = { restored: 0, cleaned: 0, failed: [] }
  for (const entry of await listDir(profileDir).catch(() => [])) {
    if (!entry.isDirectory || !entry.name.startsWith(TRANSACTION_PREFIX)) continue
    let journal
    try {
      journal = await readJson(join(entry.path, TRANSACTION_JOURNAL))
    } catch {
      journal = undefined
    }
    if (journal == null || typeof journal !== 'object') {
      const backup = await lstatOrUndefined(join(entry.path, TRANSACTION_BACKUP))
      if (backup === undefined) {
        // The process crashed before it moved anything; this directory is
        // empty or only contains snapshot staging files.
        await removeTree(entry.path).catch(() => undefined)
        result.cleaned += 1
        continue
      }
      journal = { phase: 'installing', hadModules: true, originalFiles: {} }
    }
    try {
      if (journal.phase === 'installed') {
        const health = await inspectProfileHealth(profileDir)
        if (health.ok) {
          await removeTree(entry.path)
          result.cleaned += 1
          continue
        }
      }
      await rollbackTransaction(profileDir, entry.path, journal)
      result.restored += 1
    } catch (error) {
      result.failed.push({ transaction: entry.name, message: String(error?.message ?? error) })
    }
  }
  return result
}

async function acquireProfileLock(profileDir, action, options = {}) {
  await ensureDir(profileDir)
  const lockPath = join(profileDir, PROFILE_LOCK)
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await fsp.writeFile(lockPath, JSON.stringify({ pid: process.pid, createdAt: Date.now(), action, token }), { encoding: 'utf8', flag: 'wx' })
      return async () => {
        let current
        try {
          current = JSON.parse(await fsp.readFile(lockPath, 'utf8'))
        } catch {
          return
        }
        if (current?.token === token) await fsp.unlink(lockPath).catch(() => undefined)
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      let info
      let stat
      try {
        stat = await fsp.stat(lockPath)
        info = JSON.parse(await fsp.readFile(lockPath, 'utf8'))
      } catch (readError) {
        if (isMissing(readError)) continue
      }
      if (info === undefined && stat !== undefined && Date.now() - stat.mtimeMs < 2000) {
        await sleep(100)
        continue
      }
      const createdAt = Number(info?.createdAt ?? stat?.mtimeMs ?? 0)
      const owner = Number(info?.pid)
      // Never steal an install lock from a live process: doing so would let
      // two pnpm runs mutate the same profile concurrently. Only a vanished
      // owner (or an unreadable non-fresh lock with no owner) is stale.
      const stale = Number.isFinite(owner) && owner > 0
        ? !processAlive(owner)
        : Date.now() - createdAt > 2000
      if (!stale) {
        throw codedError('profile-busy', '另一个任务正在修改这个工作区的插件依赖，请等待它完成后再试。')
      }
      await fsp.unlink(lockPath).catch((removeError) => {
        if (!isMissing(removeError)) throw removeError
      })
    }
  }
  throw codedError('profile-busy', '这个工作区的插件依赖正被另一个任务占用，请稍后重试。')
}

/**
 * Run a mutating pnpm command without ever rewriting a live node_modules tree.
 *
 * The old tree is moved aside by atomic rename, a complete new tree is built
 * in place while the portable instance is stopped, and its manifest/files,
 * physical packages and enabled bundles are all verified before the backup
 * is deleted. Any failure restores the tree and the guarded profile files.
 * An `afterInstall` hook (bundle activation) runs inside the same transaction.
 *
 * @param installation - Result of `resolveInstallation`.
 * @param profileDir - Absolute portable profile directory.
 * @param args - pnpm arguments, usually `['install']` or `['add', spec]`.
 * @param options - `{ logPath?, timeoutMs?, afterInstall? }`.
 */
export async function runPnpmTransaction(installation, profileDir, args, options = {}) {
  if (typeof profileDir !== 'string' || profileDir === '') {
    return { ok: false, code: -1, output: '没有可用的便携 profile 目录。', verified: false, rolledBack: false }
  }
  let release
  try {
    release = await acquireProfileLock(profileDir, args.join(' '), options)
  } catch (error) {
    return { ok: false, code: -1, output: String(error?.message ?? error), verified: false, rolledBack: false, busy: error?.code === 'profile-busy' }
  }
  let txDir
  let journal
  try {
    const recovery = await recoverTransactions(profileDir)
    if (recovery.failed.length > 0) {
      return {
        ok: false,
        code: -1,
        output: `上一次未完成的 pnpm 操作恢复失败：${recovery.failed.map((item) => item.message).join('；')}`,
        verified: false,
        rolledBack: false,
      }
    }
    const before = await inspectProfileHealth(profileDir)
    if (!before.initialized || !before.manifestReadable) {
      return { ok: false, code: -1, output: before.errors.map((item) => item.message).join(' ') || 'profile 尚未初始化。', verified: false, rolledBack: false, health: before }
    }
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    txDir = join(profileDir, `${TRANSACTION_PREFIX}${id}`)
    const snapshots = join(txDir, TRANSACTION_FILES)
    await ensureDir(snapshots)
    journal = {
      version: 1,
      id,
      pid: process.pid,
      createdAt: Date.now(),
      action: args.join(' '),
      phase: 'preparing',
      hadModules: false,
      originalFiles: {},
    }
    for (const name of GUARDED_PROFILE_FILES) {
      const target = join(profileDir, name)
      const stat = await lstatOrUndefined(target)
      journal.originalFiles[name] = stat?.isFile() === true
      if (stat?.isFile() === true) await fsp.copyFile(target, join(snapshots, name))
    }
    const live = join(profileDir, 'node_modules')
    journal.hadModules = await lstatOrUndefined(live) !== undefined
    await writeJson(join(txDir, TRANSACTION_JOURNAL), journal)
    if (journal.hadModules) {
      await fsp.rename(live, join(txDir, TRANSACTION_BACKUP))
    }
    journal.phase = 'installing'
    await writeJson(join(txDir, TRANSACTION_JOURNAL), journal)
    const raw = await runPnpm(installation, profileDir, args, options)
    if (raw.code !== 0) {
      let rolledBack = true
      let rollbackError = ''
      try {
        await rollbackTransaction(profileDir, txDir, journal)
      } catch (error) {
        rolledBack = false
        rollbackError = ` 回滚失败：${String(error?.message ?? error)}`
      }
      const health = await inspectProfileHealth(profileDir).catch(() => undefined)
      return {
        ok: false,
        code: raw.code,
        output: `${raw.output}\n依赖安装失败，${rolledBack ? '已回滚到操作前的依赖树。' : '回滚未完成。'}${rollbackError}`,
        verified: false,
        rolledBack,
        health,
        recovery,
      }
    }
    if (typeof options.afterInstall === 'function') await options.afterInstall({ profileDir, installation })
    journal.phase = 'verifying'
    await writeJson(join(txDir, TRANSACTION_JOURNAL), journal)
    let health = await inspectProfileHealth(profileDir)
    const unexpected = health.errors.filter((item) => item.code !== 'repair-in-progress' && item.code !== 'active-transaction')
    if (unexpected.length > 0) {
      let rolledBack = true
      let rollbackError = ''
      try {
        await rollbackTransaction(profileDir, txDir, journal)
      } catch (error) {
        rolledBack = false
        rollbackError = ` 回滚失败：${String(error?.message ?? error)}`
      }
      return {
        ok: false,
        code: -3,
        output: `${raw.output}\n安装后完整性检查发现异常：${unexpected.map((item) => item.message).join(' ')}\n${rolledBack ? '已回滚到操作前的依赖树。' : '回滚未完成。'}${rollbackError}`,
        verified: false,
        rolledBack,
        health: await inspectProfileHealth(profileDir).catch(() => health),
        recovery,
      }
    }
    journal.phase = 'installed'
    await writeJson(join(txDir, TRANSACTION_JOURNAL), journal)
    await removeTree(txDir).catch(() => undefined)
    health = await inspectProfileHealth(profileDir).catch(() => health)
    return { ok: true, code: 0, output: raw.output, verified: health.errors.length === 0, rolledBack: false, health, recovery }
  } catch (error) {
    let rolledBack = false
    let rollbackError = ''
    if (txDir !== undefined && journal !== undefined) {
      try {
        await rollbackTransaction(profileDir, txDir, journal)
        rolledBack = true
      } catch (rollbackFailure) {
        rollbackError = String(rollbackFailure?.message ?? rollbackFailure)
      }
    }
    return {
      ok: false,
      code: -1,
      output: `pnpm 操作失败：${String(error?.message ?? error)}${rolledBack ? '；已回滚。' : rollbackError !== '' ? `；回滚失败：${rollbackError}` : ''}`,
      verified: false,
      rolledBack,
      health: await inspectProfileHealth(profileDir).catch(() => undefined),
    }
  } finally {
    if (release !== undefined) await release()
  }
}

/**
 * Explicit one-click repair. A healthy tree is left untouched (warnings do not
 * force a reinstall); a broken or interrupted tree is rebuilt transactionally.
 */
export async function repairProfile(installation, profileDir, options = {}) {
  if (typeof profileDir !== 'string' || profileDir === '') {
    return { ok: false, code: -1, output: '没有可用的便携 profile 目录。', verified: false, rolledBack: false }
  }
  const before = await inspectProfileHealth(profileDir)
  if (before.errors.length === 0) {
    return { ok: true, code: 0, unchanged: true, output: '依赖树检查通过，无需修复。', verified: true, rolledBack: false, health: before }
  }
  if (!before.manifestReadable) {
    return { ok: false, code: -1, output: before.errors.map((item) => item.message).join(' '), verified: false, rolledBack: false, health: before }
  }
  const result = await runPnpmTransaction(installation, profileDir, ['install'], options)
  return {...result, beforeHealth: before }
}

/**
 * Install the missing plugins of one workspace into the portable profile.
 *
 * Required and optional entries are installed in one pnpm call so a single
 * resolution pass decides versions consistently; entries already present are
 * skipped, which keeps a re-open on the same machine a no-op.
 *
 * @param declared - `[{ name, version?, optional? }]`.
 * @param options - `{ profileDir, installation, includeOptional?, logPath? }`.
 * @returns `{ installed, skipped, failed, code, output }`.
 */
export async function installPlugins(declared, options = {}) {
  const profileDir = options.profileDir
  if (typeof profileDir !== 'string' || profileDir === '') {
    return { installed: [], skipped: [], failed: [], code: -1, output: '没有可用的便携 profile 目录。' }
  }
  await ensureDir(profileDir)
  const includeOptional = options.includeOptional === true
  const check = await checkPlugins(declared, {
    profileDir,
    installation: options.installation,
  })
  const wanted = check.items.filter((item) => {
    if (item.present) return false
    if (item.optional && !includeOptional) return false
    return true
  })
  const skipped = check.items.filter((item) => item.present || (item.optional && !includeOptional)).map((item) => item.name)
  const specs = wanted.map((item) => item.spec)
  let result = { code: 0, output: '', verified: true, rolledBack: false }
  const names = check.items.map((item) => item.name)
  let activated = []
  if (specs.length > 0) {
    result = await runPnpmTransaction(options.installation, profileDir, ['add', ...specs], {
      ...options,
      // Bundle activation is part of the same transaction: if it throws, the
      // freshly built tree and the manifest snapshots roll back together.
      afterInstall: async ({ profileDir: dir }) => {
        activated = await activateBundles(dir, names)
      },
    })
  }
  const ok = result.code === 0
  if (ok && specs.length === 0) {
    // Activate every declared plugin that is already installed, not only the
    // ones installed in this call: a dependency present on the volume (added
    // on another machine, or before activation existed) still needs its bundle
    // row or the portable instance will never load it.
    activated = await activateBundles(profileDir, names).catch(() => [])
  }
  return {
    installed: ok ? specs : [],
    activated,
    skipped,
    failed: ok ? [] : specs,
    code: result.code,
    output: result.output,
    verified: ok ? result.verified !== false : false,
    rolledBack: result.rolledBack === true,
    ...(result.health !== undefined ? { health: result.health } : {}),
  }
}

/**
 * Activate freshly installed plugins in the profile's `dsh.profile.bundles`.
 *
 * `pnpm add` only records a package in `dependencies`; DSH loads plugins from
 * the ordered `dsh.profile.bundles` list. Without this step a workspace that
 * declares a missing plugin installs it yet still opens without it.
 *
 * Only packages that actually declare `dsh.bundle` are activated: some
 * dependencies are plain libraries and adding them to the bundle list would
 * make the portable instance fail to boot ("declares no dsh.bundle").
 *
 * @param profileDir - Absolute portable profile directory.
 * @param names - Plain package names (no version suffix).
 * @returns the names newly appended to the bundle list.
 */
export async function activateBundles(profileDir, names) {
  const manifestPath = join(profileDir, 'package.json')
  const manifest = await readJson(manifestPath).catch(() => undefined)
  if (manifest == null || typeof manifest !== 'object') return []
  const dsh = manifest.dsh != null && typeof manifest.dsh === 'object' ? manifest.dsh : {}
  const profile = dsh.profile != null && typeof dsh.profile === 'object' ? dsh.profile : {}
  const bundles = Array.isArray(profile.bundles) ? profile.bundles.filter((name) => typeof name === 'string') : []
  const added = []
  for (const name of names) {
    if (typeof name !== 'string' || name === '' || bundles.includes(name)) continue
    const segments = name.split('/')
    const pkg = await readJson(join(profileDir, 'node_modules', ...segments, 'package.json')).catch(() => undefined)
    if (pkg == null || typeof pkg !== 'object' || pkg.dsh?.bundle === undefined) continue
    bundles.push(name)
    added.push(name)
  }
  if (added.length === 0) return []
  manifest.dsh = { ...dsh, profile: { ...profile, bundles } }
  await writeJson(manifestPath, manifest)
  return added
}

/** Record installed plugin names into a workspace manifest field. */
export function pluginsFromDeclaration(declared) {
  return (Array.isArray(declared) ? declared : []).map(normalizePluginEntry).filter(Boolean)
}

/** Whether the portable profile has a `package.json` yet. */
export async function profileExists(dir) {
  return exists(join(dir, 'package.json'))
}

/** Whether the installation archive really holds the CLI entry point. */
export async function installationLooksUsable(installation) {
  const asarPath = installation?.asar
  if (typeof asarPath !== 'string' || asarPath === '') return false
  return asarHas(asarPath, 'dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')
}
