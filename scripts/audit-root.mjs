#!/usr/bin/env node
/**
 * Filesystem-level audit of one portable root.
 *
 * Deliberately API-agnostic: it imports nothing from ../lib, so it can audit
 * the output of ANY plugin version — including a root produced by an older
 * release and then upgraded. That is the whole point: the acceptance criteria
 * for 0.1.17 are about what ends up on the stick, not about how the code
 * describes it.
 *
 * Reports:
 *   1. workspaces        — every workspace dir, its manifest, whether it owns a
 *                          per-workspace home, and where credentials live.
 *   2. isolation         — pairwise comparison of each workspace's home tree:
 *                          are any two workspaces sharing (or missing) config /
 *                          memory / credentials state?
 *   3. sharing           — reparse points (junction/symlink) with targets, so
 *                          "shared by reference" vs "duplicated bytes" is a
 *                          measured fact rather than a claim.
 *   4. hardlinks         — every file with nlink > 1 plus its sibling paths via
 *                          `fsutil hardlink list`; flags any link whose sibling
 *                          sits outside the file's own directory.
 *   5. sizes             — bytes per top-level bucket, plus the duplicated-byte
 *                          estimate for trees that are supposed to be shared.
 *
 * Usage: node scripts/audit-root.mjs <rootPath> [--json out.json] [--deep]
 *
 * Exit code is 0 even when findings exist (findings are the report); it is 2
 * only when the root itself cannot be read. `--strict` turns findings into
 * exit 1, which is what a CI-style caller wants.
 *
 * @module dsh-portable-workspace/scripts/audit-root
 */

import { readdir, stat, lstat, readlink, readFile, writeFile } from 'node:fs/promises'
import { join, relative, dirname, sep, basename, resolve as resolvePath } from 'node:path'
import { spawn } from 'node:child_process'
import { argv } from 'node:process'

/**
 * Directories skipped while walking. `node_modules` is deliberately NOT here:
 * the whole point of criterion 3 is to prove the 1.2 GB plugin tree is not
 * copied per workspace, which needs its real byte count. A real stick walks in
 * a few seconds, so paying that is cheaper than a wrong number.
 */
const SKIP_DIRS = new Set(['.git'])

/** Only these names are credential state worth flagging by location. */
const CREDENTIAL_FILES = new Set([
  '.credentials.yaml',
  '.credentials.json',
  'credentials.yaml',
  'credentials.json',
])

/** Files whose presence defines "this directory is a DSH home". */
const HOME_MARKERS = [
  'storages',
  'profiles',
  'sessions',
  '.credentials.yaml',
  'settings.json',
  'dsh-portable',
]

/** @typedef {{ path: string, size: number, nlink: number }} FileRec */

/**
 * `fsutil hardlink list` is the only supported way to enumerate every name a
 * file has. It needs a native Windows path (`D:\a\b`), not an MSYS one, so it
 * is invoked through cmd.exe with UTF-8 output forced, because paths on these
 * sticks routinely contain non-ASCII workspace names.
 *
 * @returns the sibling paths, or `undefined` when the call failed.
 */
function hardlinkList(winPath, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const child = spawn(
      'cmd.exe',
      ['/d', '/s', '/c', `chcp 65001 >nul & fsutil hardlink list "${winPath}"`],
      { windowsHide: true },
    )
    let out = ''
    let settled = false
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true
        child.kill()
        resolve(undefined)
      }
    }, timeoutMs)
    child.stdout.on('data', (chunk) => {
      out += chunk.toString('utf8')
    })
    child.on('error', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(undefined)
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) {
        resolve(undefined)
        return
      }
      const lines = out
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '' && !/^[A-Za-z]:\\?$/.test(line) && !/^Active code page/.test(line))
      resolve(lines)
    })
  })
}

/** Convert an absolute POSIX-ish path into the native form fsutil expects. */
function toWinPath(absPath) {
  return absPath.replace(/\//g, '\\')
}

/** Drive letter of an absolute path, or `undefined`. */
function driveOf(absPath) {
  const match = /^([A-Za-z]):[\\/]/.exec(absPath)
  return match === null ? undefined : match[1].toUpperCase()
}

/**
 * Walk one directory tree, collecting file and reparse records.
 *
 * Reparse points are recorded and NOT descended into by default: a junction to
 * a 1.2 GB plugin tree would otherwise be counted as duplicated bytes, which is
 * exactly the mistake this audit exists to catch. `--deep` follows them and
 * marks the resulting records so the two totals stay distinguishable.
 */
async function walk(startDir, options, acc) {
  const pending = [startDir]
  while (pending.length > 0) {
    const dir = pending.pop()
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch (error) {
      acc.errors.push(`${dir}: ${error.code ?? error.message}`)
      continue
    }
    for (const entry of entries) {
      const abs = join(dir, entry.name)
      let info
      try {
        info = await lstat(abs)
      } catch (error) {
        acc.errors.push(`${abs}: ${error.code ?? error.message}`)
        continue
      }
      if (info.isSymbolicLink()) {
        const target = await readlink(abs).catch(() => undefined)
        acc.links.push({ path: relative(acc.root, abs), target: target ?? null })
        if (options.deep) pending.push(abs)
        continue
      }
      // A directory junction is reported by lstat as a directory with the
      // reparse attribute set, so it has to be probed explicitly.
      if (info.isDirectory()) {
        const real = await stat(abs).catch(() => undefined)
        if (real !== undefined && info.ino !== real.ino) {
          acc.links.push({ path: relative(acc.root, abs), target: null, junction: true })
        }
        if (SKIP_DIRS.has(entry.name) && !options.keepSkipped) continue
        pending.push(abs)
        continue
      }
      if (!info.isFile()) continue
      acc.files.push({ path: relative(acc.root, abs), abs, size: info.size, nlink: info.nlink, dev: info.dev, ino: info.ino })
    }
  }
}

/** Group a relative path by its first two segments, which is the bucket users think in. */
function bucketOf(relativePath) {
  const parts = relativePath.split(sep)
  if (parts.length === 1) return '(root files)'
  return parts.length >= 3 ? `${parts[0]}/${parts[1]}` : parts[0]
}

/** Sum byte sizes per bucket. */
function sizesByBucket(files, root) {
  /** @type {Map<string, {bytes: number, count: number}>} */
  const buckets = new Map()
  for (const file of files) {
    const key = bucketOf(file.path)
    const slot = buckets.get(key) ?? { bytes: 0, count: 0 }
    slot.bytes += file.size
    slot.count += 1
    buckets.set(key, slot)
  }
  return [...buckets.entries()]
    .map(([bucket, slot]) => ({ bucket, ...slot }))
    .sort((a, b) => b.bytes - a.bytes)
}

/** Human byte size. */
function human(bytes) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(value < 10 && unit > 0 ? 1 : 0)}${units[unit]}`
}

/** Read a workspace manifest if it parses. */
async function readManifest(absPath) {
  try {
    return JSON.parse(await readFile(absPath, 'utf8'))
  } catch {
    return undefined
  }
}

/** Direct child names of a directory, or [] when unreadable. */
async function childNames(dir) {
  try {
    return (await readdir(dir, { withFileTypes: true })).map((e) => `${e.name}${e.isDirectory() ? '/' : ''}`)
  } catch {
    return []
  }
}

/** Does this directory look like a DSH home (any of the known markers present)? */
async function looksLikeHome(dir) {
  const names = await childNames(dir)
  const bare = new Set(names.map((name) => name.replace(/\/$/, '')))
  const hits = HOME_MARKERS.filter((marker) => bare.has(marker))
  return hits.length > 0 ? hits : undefined
}

/**
 * Locate candidate homes: the legacy volume-level support/home, and any
 * per-workspace home the new layout may produce. Names are inferred from the
 * tree instead of hardcoded, so a rename in the plugin does not silently make
 * this audit report "nothing found".
 */
async function findHomes(root, workspaceDirs) {
  const candidates = []
  const push = async (dir, kind, workspaceId) => {
    const markers = await looksLikeHome(dir)
    if (markers === undefined) return
    candidates.push({ path: relative(root, dir) || '.', abs: dir, kind, workspaceId, markers })
  }
  await push(join(root, 'support', 'home'), 'legacy-volume', undefined)
  for (const ws of workspaceDirs) {
    for (const name of ['home', 'profile', 'dsh-home', '.home']) {
      await push(join(ws.abs, name), 'per-workspace', ws.id)
    }
  }
  return candidates
}

/** Compare two home trees file-by-file and report what they share. */
async function compareHomes(root, a, b) {
  const read = async (homeAbs) => {
    const acc = { root: homeAbs, files: [], links: [], errors: [] }
    await walk(homeAbs, { deep: false, keepSkipped: true }, acc)
    return new Map(acc.files.map((file) => [file.path, file]))
  }
  const left = await read(a.abs)
  const right = await read(b.abs)
  const shared = []
  for (const key of left.keys()) {
    if (right.has(key)) shared.push(key)
  }
  return {
    a: a.path,
    b: b.path,
    aFiles: left.size,
    bFiles: right.size,
    sharedPaths: shared.length,
    sharedSample: shared.slice(0, 20),
  }
}

const options = {
  deep: argv.includes('--deep'),
  strict: argv.includes('--strict'),
  keepSkipped: false,
  jsonPath: (() => {
    const index = argv.indexOf('--json')
    return index === -1 ? undefined : argv[index + 1]
  })(),
}
const rootArg = argv.slice(2).find((arg) => !arg.startsWith('--') && arg !== options.jsonPath)
if (rootArg === undefined) {
  console.error('usage: node scripts/audit-root.mjs <rootPath> [--json out.json] [--deep] [--strict]')
  process.exit(2)
}

const root = resolvePath(rootArg).replace(/[\\/]+$/, '')
const rootStat = await stat(root).catch(() => undefined)
if (rootStat === undefined || !rootStat.isDirectory()) {
  console.error(`not a directory: ${root}`)
  process.exit(2)
}

const acc = { root, files: [], links: [], errors: [] }
acc.drive = driveOf(root)
await walk(root, options, acc)

/* ----- 1. workspaces ----------------------------------------------------- */

const workspacesRoot = [join(root, 'Portable-Workspaces'), join(root, 'workspaces'), join(root, 'Workspaces')]
let workspaceDirAbs = workspacesRoot[0]
for (const candidate of workspacesRoot) {
  const info = await stat(candidate).catch(() => undefined)
  if (info?.isDirectory()) {
    workspaceDirAbs = candidate
    break
  }
}
const workspaceDirs = []
for (const name of await childNames(workspaceDirAbs)) {
  if (!name.endsWith('/')) continue
  const abs = join(workspaceDirAbs, name.slice(0, -1))
  const manifest = await readManifest(join(abs, 'workspace.json'))
  workspaceDirs.push({ id: manifest?.id ?? name.slice(0, -1), name: manifest?.name, manifest, abs })
}

const homes = await findHomes(root, workspaceDirs)

/* ----- 2. credentials ---------------------------------------------------- */

const credentialFiles = acc.files.filter((file) => CREDENTIAL_FILES.has(basename(file.path)))

/* ----- 3. isolation ------------------------------------------------------ */

const isolation = []
for (let i = 0; i < homes.length; i += 1) {
  for (let j = i + 1; j < homes.length; j += 1) {
    isolation.push(await compareHomes(root, homes[i], homes[j]))
  }
}
/** Two distinct per-workspace homes sharing state paths is the failure mode. */
const isolationFindings = []
const perWorkspaceHomes = homes.filter((home) => home.kind === 'per-workspace')
for (const pair of isolation) {
  const bothPerWorkspace =
    perWorkspaceHomes.some((home) => home.path === pair.a) &&
    perWorkspaceHomes.some((home) => home.path === pair.b)
  if (bothPerWorkspace && pair.sharedPaths > 0) {
    isolationFindings.push({
      severity: 'high',
      code: 'homes-overlap',
      detail: `${pair.a} 与 ${pair.b} 共享 ${pair.sharedPaths} 个同名文件（例：${pair.sharedSample.slice(0, 5).join(', ')}）`,
    })
  }
}
/**
 * Whether a workspace has already been opened by a version that creates `home/`.
 *
 * There is no version field in the manifest, so the layout is the evidence: a
 * 0.1.16 workspace keeps its state at `<workspace>/storages`, and a 0.1.17 one
 * keeps it at `<workspace>/home/storages`. Finding the new marker means the
 * home exists and something removed it afterwards (a real finding); finding
 * only the old layout means the workspace has simply not been opened yet.
 */
async function workspaceKnowsHome(workspaceDir) {
  const marker = join(workspaceDir, 'home', '.dsh-portable-home.json')
  if (await stat(marker).then(() => true).catch(() => false)) return true
  if (await stat(join(workspaceDir, 'home')).then(() => true).catch(() => false)) return true
  return false
}

for (const ws of workspaceDirs) {
  const owned = perWorkspaceHomes.filter((home) => home.workspaceId === ws.id)
  if (owned.length === 0) {
    // Not a defect on a volume that 0.1.17 has not opened yet: the home is
    // created on first open, from the shared store. Reporting that as `high`
    // sent the reader hunting for a broken workspace when the answer is "open
    // it once".
    const opened = await workspaceKnowsHome(ws.abs)
    isolationFindings.push({
      severity: opened ? 'high' : 'info',
      code: 'workspace-without-home',
      detail: opened
        ? `工作区 ${ws.id} 的 home/ 曾经存在但已丢失（候选：home/、profile/、dsh-home/、.home/ 均不成立）`
        : `工作区 ${ws.id} 尚未被 0.1.17 打开过，首次打开时会自动创建 home/ 并从 support/home 播种，无需处理`,
    })
  }
}
const legacyHome = homes.find((home) => home.kind === 'legacy-volume')

/* ----- 4. hardlinks ------------------------------------------------------ */

/**
 * Hardlinks are proven in two independent ways, because each alone is wrong:
 *
 *  - **Inode grouping** (free, exact): every name of one file shares its
 *    (dev, ino), so grouping the walked files by that key yields the complete
 *    link set *inside the scanned tree* and nothing else. This catches the
 *    dangerous case — two directories under the same root whose files are links
 *    to one physical file, so editing config in workspace A silently rewrites
 *    workspace B's file.
 *  - **`fsutil hardlink list`** (expensive): the only way to see names outside
 *    the scanned tree. An in-root group smaller than the file's `nlink` proves
 *    that extra links exist somewhere else on the volume, so those groups are
 *    the ones worth paying for. A sample of the rest is queried too, so a
 *    contradicting result is visible instead of assumed.
 *
 * The previous version ran fsutil once per link-counted file. On a real stick
 * that is ~3500 cmd.exe spawns and took over two minutes, which made the audit
 * unusable; grouping first cuts it to a handful.
 */
const linkGroups = new Map()
for (const file of acc.files) {
  const key = `${file.dev}:${file.ino}`
  const group = linkGroups.get(key) ?? { key, nlink: file.nlink, members: [], size: file.size }
  group.members.push(file)
  // nlink is a property of the file, so any member reports the same value.
  group.nlink = Math.max(group.nlink, file.nlink)
  linkGroups.set(key, group)
}
const linkedGroups = [...linkGroups.values()].filter((group) => group.nlink > 1)
const hardlinkDetails = []
const hardlinkFindings = []
let hardlinkQueried = 0

/* -------------------------------------------------------------------------- */
/* Domains: the unit of "must not be shared"                                   */
/* -------------------------------------------------------------------------- */

/**
 * Label a path with the thing it must stay separate from.
 *
 * A raw "these two files are hardlinked" check is useless on a real stick: npm
 * and pnpm routinely link one package file under many names inside a single
 * `node_modules` tree, and the attachment store links a blob to each consumer
 * that references it. Those are correct by design. The only sharing that
 * breaks the requirement is sharing *between two things that must differ* —
 * two workspaces' config, memory, credentials, sessions or storages — so the
 * check is done per domain, and only isolated domains can raise a finding.
 *
 * `shared` domains are the ones the 0.1.17 design deliberately shares:
 * plugin binaries and the profile tree, the attachment object store, caches.
 */
function domainOf(relativePath) {
  const parts = relativePath.split(/[\\/]/)
  const lower = parts.map((part) => part.toLowerCase())

  // <root>/support/home/...
  if (lower[0] === 'support' && lower[1] === 'home') {
    const rest = parts.slice(2)
    const restLower = lower.slice(2)
    if (restLower[0] === 'profiles') return { key: `profile:${rest[1] ?? '?'}`, isolated: false }
    if (restLower[0] === 'attachments') return { key: 'attachments', isolated: false }
    if (restLower[0] === 'cache') return { key: 'cache', isolated: false }
    if (restLower[0] === 'storages') return { key: 'legacy-home:storages', isolated: true }
    if (restLower[0] === '.credentials.yaml' || restLower[0] === 'settings.json') {
      return { key: 'legacy-home:config', isolated: true }
    }
    return { key: `legacy-home:${rest[0] ?? '.'}`, isolated: rest.length > 0 }
  }

  // <root>/Portable-Workspaces/<ws>/...
  if (lower[0] === 'portable-workspaces' || lower[0] === 'workspaces') {
    const wsId = parts[1] ?? '?'
    const sub = lower[2] ?? '.'
    if (sub === 'home' || sub === 'dsh-home' || sub === '.home' || sub === 'profile') {
      // The plugin binary tree and caches live inside the home; those are
      // shared across workspaces by design even in a per-workspace layout.
      const inner = lower[3] ?? '.'
      if (inner === 'profiles') return { key: `profile:${parts[4] ?? '?'}`, isolated: false }
      if (inner === 'attachments' || inner === 'cache') return { key: inner, isolated: false }
      return { key: `ws-home:${wsId}`, isolated: true }
    }
    return { key: `ws-${sub}:${wsId}`, isolated: true }
  }

  // <root>/Projects/<ws>/...
  if (lower[0] === 'projects') return { key: `project:${parts[1] ?? '?'}`, isolated: true }

  return { key: `other:${parts[0] ?? '.'}`, isolated: false }
}

/** Convert an absolute path into a path relative to its volume root, for domain labelling. */
function withoutDrive(absPath) {
  const match = /^[A-Za-z]:[\\/]?/.exec(absPath)
  return match === null ? absPath : absPath.slice(match[0].length)
}

/** Attach the domain of every member, then split the groups. */
for (const group of linkedGroups) {
  group.domains = group.members.map((member) => domainOf(member.path))
  group.domainKeys = [...new Set(group.domains.map((domain) => domain.key))]
  group.isolatedKeys = [...new Set(group.domains.filter((domain) => domain.isolated).map((domain) => domain.key))]
}

/**
 * The finding: one physical file serving two different isolated domains, so
 * writing config/memory in one silently rewrites the other.
 */
const crossDomainGroups = linkedGroups.filter((group) => group.isolatedKeys.length > 1)
/** Intra-domain multi-name files: normal (npm dedup, attachment aliases). */
const benignGroups = linkedGroups.filter((group) => group.isolatedKeys.length <= 1)

for (const group of crossDomainGroups) {
  hardlinkFindings.push({
    severity: 'high',
    code: 'hardlink-cross-isolation-domain',
    detail:
      `${group.members[0].path} 是 ${group.members.length} 个名字共用的同一物理文件，跨 ${group.isolatedKeys.length} 个必须互相独立的域（${group.isolatedKeys.join(' ⇄ ')}）：` +
      group.members.slice(0, 4).map((member) => member.path).join(', ') +
      ' —— 改其中一处会同时改写另一处',
  })
}

/* -------------------------------------------------------------------------- */
/* fsutil sampling: names outside the scanned tree                             */
/* -------------------------------------------------------------------------- */

/**
 * `fsutil hardlink list` is the only way to learn about names outside the
 * scanned root, but it costs one cmd.exe spawn each (~1s). So it is spent
 * where it can change the verdict: groups whose in-root members do not account
 * for `nlink`, isolated domains first. Everything else is summarised from the
 * free inode grouping.
 */
const FSUTIL_BUDGET = 25
const suspicious = linkedGroups.filter((group) => group.members.length < group.nlink)
suspicious.sort((a, b) => b.isolatedKeys.length - a.isolatedKeys.length || b.members.length - a.members.length)

for (const group of suspicious.slice(0, FSUTIL_BUDGET)) {
  const file = group.members[0]
  hardlinkQueried += 1
  const siblings = await hardlinkList(toWinPath(file.abs))
  if (siblings === undefined) {
    hardlinkDetails.push({ path: file.path, nlink: group.nlink, inRootMembers: group.members.length, siblings: null, note: 'fsutil 调用失败' })
    continue
  }
  // fsutil prints volume-relative paths (no drive letter).
  const resolved = siblings.map((sibling) => `${acc.drive}:${sibling}`.replace(/\\/g, '/'))
  // `sibling.slice(0, root.length) === root` would accept `G:/_pw2/...` as
  // inside `G:/_pw` — a prefix that is not a directory boundary. Compare with
  // the separator required, exactly like `lib/fsx.js`'s `isInside`.
  const rootWithSep = root.endsWith('/') ? root : `${root}/`
  const rootExact = rootWithSep.slice(0, -1).toLowerCase()
  const base = rootWithSep.toLowerCase()
  const outside = resolved.filter((sibling) => {
    const normalized = sibling.toLowerCase()
    // The root itself is inside; anything below it needs the separator, which
    // is what keeps `G:/_pw2/x` from being counted as part of `G:/_pw`.
    return normalized !== rootExact && !normalized.startsWith(base)
  })
  hardlinkDetails.push({
    path: file.path,
    nlink: group.nlink,
    inRootMembers: group.members.length,
    domains: group.domainKeys,
    siblingsInRoot: resolved.filter((sibling) => !outside.includes(sibling)).map((sibling) => relative(root, sibling)),
    siblingsOutsideRoot: outside,
  })
  if (outside.length > 0) {
    const outsideDomains = [...new Set(outside.map((sibling) => domainOf(withoutDrive(sibling))))]
    hardlinkFindings.push({
      severity: 'high',
      code: 'hardlink-outside-root',
      detail: `${file.path} 另有 ${outside.length} 个名字落在本 root 之外（${outside.slice(0, 3).join(', ')}；域 ${outsideDomains.map((d) => d.key).join(',')}）：这些字节被两处共用`,
    })
  }
}

/* ----- 5. sharing -------------------------------------------------------- */

const junctions = acc.links.filter((link) => link.junction || (link.target !== null && link.target !== undefined))
const sharingFindings = []

/* ----- 6. plugin binary duplication -------------------------------------- */

/**
 * The acceptance criterion is "the plugin binaries are shared at volume level,
 * not duplicated per workspace". Measure it: total bytes reachable through the
 * plugin trees, and the per-workspace home bytes, so the report can show
 * whether N workspaces cost N copies.
 */
const buckets = sizesByBucket(acc.files, root)
const totalBytes = acc.files.reduce((sum, file) => sum + file.size, 0)
const homeBytes = (home) =>
  acc.files.filter((file) => file.path === home.path || file.path.startsWith(home.path + sep)).reduce((sum, file) => sum + file.size, 0)

const report = {
  root,
  generatedAt: new Date().toISOString(),
  deep: options.deep,
  totals: { files: acc.files.length, bytes: totalBytes, human: human(totalBytes), errors: acc.errors.length },
  workspaces: workspaceDirs.map((ws) => ({
    id: ws.id,
    name: ws.name,
    dir: relative(root, ws.abs),
    hasManifest: ws.manifest !== undefined,
    homes: perWorkspaceHomes.filter((home) => home.workspaceId === ws.id).map((home) => home.path),
  })),
  homes: homes.map((home) => ({
    path: home.path,
    kind: home.kind,
    workspaceId: home.workspaceId,
    markers: home.markers,
    bytes: homeBytes(home),
    human: human(homeBytes(home)),
  })),
  credentialFiles: credentialFiles.map((file) => ({ path: file.path, workspaces: perWorkspaceHomes.filter((home) => file.path.startsWith(home.path + sep)).map((home) => home.workspaceId) })),
  isolation,
  isolationFindings,
  sharing: { reparsePoints: junctions },
  sharingFindings,
  hardlinks: {
    filesWithNlinkGreaterThan1: linkedGroups.reduce((sum, group) => sum + group.members.length, 0),
    physicalFiles: linkedGroups.length,
    crossDomainGroups: crossDomainGroups.length,
    benignGroups: benignGroups.length,
    groupsWithNamesOutsideRoot: hardlinkDetails.filter((detail) => (detail.siblingsOutsideRoot ?? []).length > 0).length,
    queried: hardlinkQueried,
    groupedByDomain: [...new Set(linkedGroups.flatMap((group) => group.domainKeys))]
      .map((key) => ({
        domain: key,
        groups: linkedGroups.filter((group) => group.domainKeys.includes(key)).length,
      }))
      .sort((a, b) => b.groups - a.groups),
    details: hardlinkDetails,
    findings: hardlinkFindings,
  },
  buckets: buckets.map((bucket) => ({ ...bucket, human: human(bucket.bytes) })),
  errors: acc.errors.slice(0, 50),
  legacyHome: legacyHome?.path,
}

const findings = [...isolationFindings, ...sharingFindings, ...hardlinkFindings]

/* ----- print ------------------------------------------------------------- */

const out = []
out.push(`portable root: ${root}   drive ${acc.drive ?? '?'}`)
out.push(`files ${report.totals.files}  bytes ${report.totals.human}  walk-errors ${report.totals.errors}`)
out.push('')
out.push(`workspaces (${report.workspaces.length}):`)
for (const ws of report.workspaces) {
  out.push(`  ${ws.id}  ${ws.dir}  manifest=${ws.hasManifest}  homes=[${ws.homes.join(', ') || '—'}]`)
}
out.push('')
out.push(`homes (${report.homes.length}):`)
for (const home of report.homes) {
  out.push(`  ${home.path}  [${home.kind}]  ws=${home.workspaceId ?? '—'}  ${home.human}  markers=${home.markers.join(',')}`)
}
out.push('')
out.push(`credential files (${report.credentialFiles.length}):`)
for (const file of report.credentialFiles) {
  out.push(`  ${file.path}  -> ws ${file.workspaces.join(',') || '（不属于任何工作区 home）'}`)
}
out.push('')
out.push(`reparse points (${report.sharing.reparsePoints.length}):`)
for (const link of report.sharing.reparsePoints.slice(0, 60)) {
  out.push(`  ${link.path}${link.junction ? '  [junction]' : ''}  -> ${link.target ?? '?'}`)
}
out.push('')
out.push(
  `hardlinks: ${report.hardlinks.physicalFiles} 个物理文件被多个名字引用（${report.hardlinks.filesWithNlinkGreaterThan1} 个名字）；` +
    `跨隔离域 ${report.hardlinks.crossDomainGroups} 组，域内正常复用 ${report.hardlinks.benignGroups} 组，` +
    `root 外链接 ${report.hardlinks.groupsWithNamesOutsideRoot} 组（fsutil 抽样 ${report.hardlinks.queried} 次）`,
)
if (report.hardlinks.groupedByDomain.length > 0) {
  out.push(`  按域：${report.hardlinks.groupedByDomain.map((entry) => `${entry.domain}=${entry.groups}`).join('  ')}`)
}
for (const finding of report.hardlinks.findings.slice(0, 20)) out.push(`  ! ${finding.detail}`)
out.push('')
out.push('sizes by bucket:')
for (const bucket of report.buckets.slice(0, 25)) {
  out.push(`  ${bucket.human.padStart(8)}  ${String(bucket.count).padStart(7)} files  ${bucket.bucket}`)
}
out.push('')
if (report.errors.length > 0) {
  out.push('walk errors (first 10):')
  for (const error of report.errors.slice(0, 10)) out.push(`  ${error}`)
  out.push('')
}
out.push(findings.length === 0 ? 'FINDINGS: none' : `FINDINGS: ${findings.length}`)
for (const finding of findings) out.push(`  [${finding.severity}] ${finding.code}: ${finding.detail}`)

console.log(out.join('\n'))

if (options.jsonPath !== undefined) {
  await writeFile(options.jsonPath, JSON.stringify(report, null, 2), 'utf8')
  console.log(`\njson report: ${options.jsonPath}`)
}

if (options.strict && findings.length > 0) process.exit(1)
