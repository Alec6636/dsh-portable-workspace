/**
 * Small filesystem helpers shared by the portable-workspace Host half.
 *
 * Everything here is synchronous or promise-based `node:fs` work with no DSH
 * service dependency, so it can run during plugin apply and inside HTTP
 * handlers without holding a context.
 *
 * @module dsh-portable-workspace/lib/fsx
 */

import { createHash, randomUUID } from 'node:crypto'
import { promises as fsp } from 'node:fs'
import { dirname, join, normalize, resolve, sep } from 'node:path'

/** File name of the portable-root marker written into `<drive>:\Portable-DSH`. */
export const ROOT_MARKER = '.dsh-portable.json'
/** File name of the per-workspace manifest. */
export const WORKSPACE_MARKER = 'workspace.json'
/** Directory name the user asked for at the volume root (kept verbatim). */
export const ROOT_DIR_NAME = 'Portable-DSH'
/** Directory under the portable root that holds portable workspaces. */
export const WORKSPACES_DIR_NAME = 'Portable-Workspaces'
/**
 * Root/workspaces names written by 0.1.0 (misspelled "Protable"). Volumes that
 * were initialized by 0.1.0 still carry these names; we keep accepting them so
 * an existing portable disk never disappears after upgrading the plugin.
 */
export const LEGACY_ROOT_DIR_NAME = 'Protable-DSH'
export const LEGACY_WORKSPACES_DIR_NAME = 'Protable-Workspaces'
/** Directory under the portable root that holds shared support data. */
export const SUPPORT_DIR_NAME = 'support'
/** Directory under the portable root that holds generated deliverables. */
export const PROJECTS_DIR_NAME = 'Projects'

/** True when the error is a missing-path error rather than a real failure. */
export function isMissing(error) {
  return error != null && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
}

/** `stat` that returns `undefined` instead of throwing for a missing path. */
export async function statOrUndefined(path) {
  try {
    return await fsp.stat(path)
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

/**
 * `lstat` that returns `undefined` instead of throwing for a missing path.
 *
 * Unlike `statOrUndefined` this does NOT follow a link, so it is the only safe
 * way to ask "is this a junction/symlink". A junction's `stat()` reports a real
 * directory (`isSymbolicLink() === false`), which is why every guard written
 * against `stat` silently fails to see one.
 */
export async function lstatOrUndefined(path) {
  try {
    return await fsp.lstat(path)
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

/**
 * Whether a path is a link (junction, symlink or an unresolved one).
 *
 * A dangling junction still has an `lstat` entry, so this answers true for a
 * link whose target is gone — the case `exists()` cannot see.
 */
export async function isLink(path) {
  return (await lstatOrUndefined(path))?.isSymbolicLink() === true
}

/**
 * Resolve a link's target, or `undefined` when the path is not a link.
 *
 * Returns the raw `readlink` value: an absolute path for a junction, whatever
 * the link stores for a symlink.
 */
export async function readLink(path) {
  try {
    return await fsp.readlink(path)
  } catch (error) {
    if (isMissing(error) || error?.code === 'EINVAL' || error?.code === 'UNKNOWN') return undefined
    throw error
  }
}

/**
 * Whether a link's target is still reachable.
 *
 * True only for a real link whose target currently exists; a regular file or
 * directory returns false because the question is about link health.
 */
export async function isLiveLink(path) {
  if (!(await isLink(path))) return false
  return (await statOrUndefined(path)) !== undefined
}

/** Whether a path exists at all (follows links, so a dangling junction is false). */
export async function exists(path) {
  return (await statOrUndefined(path)) !== undefined
}

/** Whether a path has any directory entry, even a dangling link. */
export async function existsLoose(path) {
  return (await lstatOrUndefined(path)) !== undefined
}

/** Whether a path exists and is a directory. */
export async function isDirectory(path) {
  return (await statOrUndefined(path))?.isDirectory() === true
}

/** `mkdir -p`. */
export async function ensureDir(path) {
  await fsp.mkdir(path, { recursive: true })
  return path
}

/* -------------------------------------------------------------------------- */
/* Directory links (junctions)                                                */
/* -------------------------------------------------------------------------- */

/**
 * Create a directory link, or report that this volume cannot carry one.
 *
 * A junction is the only directory link Windows grants without elevation or
 * Developer Mode: `symlink(..., 'dir')` needs a privilege the portable flow
 * cannot assume, and `'file'`/default fail with EPERM for a directory. A
 * junction however needs NTFS — on exFAT/FAT32 the create call fails outright,
 * so callers must be able to fall back to a real copy.
 *
 * The link is created with an absolute target (what a junction stores), so a
 * caller that later moves the workspace has to rewrite it — see `relinkDir`.
 *
 * @param target - Absolute existing directory the link points at.
 * @param linkPath - Absolute path the link is created at; must not exist.
 * @returns `{ ok: true }` or `{ ok: false, code, message }` on an expected refusal.
 */
export async function linkDir(target, linkPath) {
  try {
    await ensureDir(dirname(linkPath))
    await fsp.symlink(target, linkPath, 'junction')
    return { ok: true }
  } catch (error) {
    return { ok: false, code: String(error?.code ?? 'unknown'), message: String(error?.message ?? error) }
  }
}

/**
 * Replace whatever sits at `linkPath` with a junction to `target`.
 *
 * Removing first is deliberate: `symlink` fails with EEXIST on an existing
 * path, and a stale link or a half-copied directory is exactly what a repair
 * needs to clear. `fsp.rm` on a junction unlinks it without touching the
 * target, so this never deletes shared data.
 */
export async function relinkDir(target, linkPath) {
  await removeTree(linkPath)
  return linkDir(target, linkPath)
}

/**
 * Probe once per volume whether a junction can be created there.
 *
 * The answer is cached for the process: it costs a real directory create plus
 * delete, and probing per entry would add that to every launch. Keyed by the
 * volume root (`G:\`) so two workspaces on the same stick share one probe.
 *
 * @param volumeRoot - Absolute path of the volume (or of any dir on it).
 */
const LINK_CAPABILITY = new Map()
export async function linkCapable(volumeRoot) {
  const probeRoot = resolve(volumeRoot)
  const cached = LINK_CAPABILITY.get(probeRoot)
  if (cached !== undefined) return cached
  const stamp = `${process.pid}-${Date.now()}`
  const scratchDir = join(probeRoot, `.pwp-link-probe-${stamp}`)
  const scratchLink = join(probeRoot, `.pwp-link-probe-link-${stamp}`)
  let capable = false
  try {
    await ensureDir(scratchDir)
    capable = (await linkDir(scratchDir, scratchLink)).ok === true
  } catch {
    capable = false
  } finally {
    await removeTree(scratchLink).catch(() => undefined)
    await removeTree(scratchDir).catch(() => undefined)
  }
  LINK_CAPABILITY.set(probeRoot, capable)
  return capable
}

/** Read and parse a JSON file; `undefined` when it does not exist. */
export async function readJson(path) {
  let text
  try {
    text = await fsp.readFile(path, 'utf8')
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
  return JSON.parse(text.replace(/^\uFEFF/, ''))
}

/** Write JSON atomically (temp file + rename) so a pulled drive never leaves half a file. */
export async function writeJson(path, value) {
  await ensureDir(dirname(path))
  const temp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await fsp.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await fsp.rename(temp, path)
  return path
}

/** Write UTF-8 text atomically. */
export async function writeText(path, text) {
  await ensureDir(dirname(path))
  const temp = `${path}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await fsp.writeFile(temp, text, 'utf8')
  await fsp.rename(temp, path)
  return path
}

/** Read UTF-8 text; `undefined` when missing. */
export async function readText(path) {
  try {
    return await fsp.readFile(path, 'utf8')
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

/**
 * Read UTF-8 text starting at a BYTE offset — not a JS string index.
 *
 * `startPortable()` records `fsp.stat().size`, which is a byte count, but a
 * decoded JS string's `.length`/`.slice()` count UTF-16 code units. launch.log
 * contains Chinese lines such as `starter written for 测试工作区`, so bytes and
 * characters diverge (464 bytes of drift on a real 59 KB log). Slicing the
 * string with the byte offset either lands mid-line or, when the file has not
 * yet grown past the offset, the old code fell back to the WHOLE file and
 * `extractUrl()` returned the PREVIOUS launch's URL — a dead port, because
 * `stopWorkspaceInstances()` had just killed that instance. The panel then
 * opened `ERR_CONNECTION_REFUSED` and every retry killed + relaunched again.
 *
 * Reading the raw Buffer by bytes and decoding only the tail makes offset and
 * content agree. Returns '' when the file has not grown past `byteOffset` yet
 * (wait — do NOT fall back to the whole file), and `undefined` when missing.
 */
export async function readTextFrom(path, byteOffset = 0) {
  try {
    const handle = await fsp.open(path, 'r')
    try {
      const size = (await handle.stat()).size
      const start = Math.max(0, Math.min(Number(byteOffset) || 0, size))
      if (size <= start) return ''
      const length = size - start
      const buffer = Buffer.alloc(length)
      await handle.read(buffer, 0, length, start)
      return buffer.toString('utf8')
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
}

/** Append one UTF-8 line to a log file, creating parents; never throws. */
export async function appendLog(path, line) {
  try {
    await ensureDir(dirname(path))
    await fsp.appendFile(path, `${new Date().toISOString()} ${line}\n`, 'utf8')
  } catch {
    // Logging must never break the operation it describes (a pulled drive is common here).
  }
}

/**
 * Directory entries as `{ name, path, isDirectory, isLink }`; empty when missing.
 *
 * `isLink` is the `lstat` answer and is authoritative for junctions. `isDirectory`
 * still reports the resolved kind — a junction to a directory reads as a
 * directory — because callers list workspaces that way; a caller that must not
 * descend into shared data checks `isLink` first.
 *
 * The extra `stat` runs only for entries that are links, so an ordinary
 * directory listing costs exactly what it did before.
 */
export async function listDir(path) {
  let entries
  try {
    entries = await fsp.readdir(path, { withFileTypes: true })
  } catch (error) {
    if (isMissing(error)) return []
    throw error
  }
  const out = []
  for (const entry of entries) {
    const entryPath = join(path, entry.name)
    const isLink = entry.isSymbolicLink()
    let isDirectory = entry.isDirectory()
    if (isLink) {
      // A junction's Dirent reports neither a directory nor a file, so the
      // resolved kind is what a normal caller means by "directory".
      isDirectory = (await statOrUndefined(entryPath))?.isDirectory() === true
    }
    out.push({ name: entry.name, path: entryPath, isDirectory, isLink })
  }
  return out
}

/** Remove a file or directory tree, ignoring a missing path. */
export async function removeTree(path) {
  try {
    await fsp.rm(path, { recursive: true, force: true, maxRetries: 3 })
  } catch (error) {
    if (!isMissing(error)) throw error
  }
}

/**
 * Copy a directory tree.
 *
 * Links are never followed: a junction to the shared plugin/home payload is
 * recorded as `{ relPath, target }` in the result instead of being copied, so a
 * backup or a migration does not silently materialize 1.8 GB of shared data.
 * The old `stat().isSymbolicLink()` guard could never fire — a junction's
 * `stat` reports a plain directory — which is exactly how a backup of a
 * 51-file junction grew into 52 copied files.
 *
 * @param source - Absolute source directory.
 * @param target - Absolute target directory (created as needed).
 * @param options - `skip(relativePath, isDirectory)`: return true to skip an
 *   entry; `onProgress(done, total)` for long copies; `onlyMissing` to never
 *   overwrite a file already present at the target.
 * @returns `{ files, links, skipped }` where `links` is `[{ relPath, target }]`
 *   and `skipped` counts the files `onlyMissing` left untouched.
 */
export async function copyTree(source, target, options = {}) {
  const { skip, onProgress, onlyMissing } = options
  const total = await countTree(source)
  let done = 0
  let skipped = 0
  const seen = new Set()
  const links = []

  const walk = async (from, to, relative) => {
    const stats = await lstatOrUndefined(from)
    if (stats === undefined) return
    if (stats.isSymbolicLink()) {
      if (relative !== '' && !skip?.(relative, true)) {
        links.push({ relPath: relative, target: await readLink(from).catch(() => undefined) })
      }
      return
    }
    if (stats.isDirectory()) {
      if (relative !== '' && skip?.(relative, true)) return
      await ensureDir(to)
      const entries = await listDir(from)
      for (const entry of entries) {
        await walk(entry.path, join(to, entry.name), relative === '' ? entry.name : `${relative}/${entry.name}`)
      }
      return
    }
    if (relative !== '' && skip?.(relative, false)) return
    const key = resolve(to).toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    // `onlyMissing` is the merge mode: a destination file that already exists
    // is never rewritten. Without it `copyTree` overwrites unconditionally,
    // which is right for a restore (the backup is the newer truth) and wrong
    // for a migration (the target may already hold newer records).
    if (onlyMissing === true && (await existsLoose(to))) {
      skipped += 1
      return
    }
    await ensureDir(dirname(to))
    await fsp.copyFile(from, to)
    done += 1
    if (done % 64 === 0) onProgress?.(done, total)
  }

  await walk(resolve(source), resolve(target), '')
  onProgress?.(done, Math.max(done, total))
  return { files: done, links, skipped }
}

/**
 * Count files (not directories) below a path; 0 when missing.
 *
 * Links are skipped so the count matches what `copyTree` would really write —
 * otherwise progress reporting and the `files` field disagree (the observed
 * "2 vs 6" on one tree).
 */
export async function countTree(path) {
  const stats = await lstatOrUndefined(path)
  if (stats === undefined) return 0
  if (stats.isSymbolicLink()) return 0
  if (!stats.isDirectory()) return 1
  let total = 0
  for (const entry of await listDir(path)) {
    if (entry.isLink) continue
    total += entry.isDirectory ? await countTree(entry.path) : 1
  }
  return total
}

/**
 * Mirror one directory into another using hard links instead of copies.
 *
 * A backup that carries a content-addressed cache (attachments: 682 MB of
 * immutable objects on a used volume) would otherwise spend a full copy of every
 * byte before handing the tree to `tar`, which only reads it. A hard link makes
 * the archive read the same bytes from a second name in the same directory
 * entry — measured on this machine: 2549 files linked in ~2.0 s versus a 690 MB
 * copy that took longer than the tar run itself.
 *
 * Hard links are safe here exactly because the payload is content-addressed and
 * append-only: a link shares the inode, so nothing in the source is modified by
 * having a second name (a caller must never EDIT through the link). Anything the
 * filesystem refuses to link (a different volume, a directory on some mounts, an
 * unsupported FS) falls back to `copyFile` for that single entry, so the mirror
 * is always complete.
 *
 * Links inside the source are recreated as links, never followed — the same rule
 * `copyTree` follows, so a mirror can never balloon into the payload of a
 * junction.
 *
 * `onlyMissing` turns the same walk into a merge: an entry already present at
 * the target is left exactly as it is. Restoring a backup into a volume whose
 * store already holds an object must never rewrite bytes another workspace's
 * session is reading right now.
 *
 * @param source - Absolute source directory.
 * @param target - Absolute target directory (created as needed).
 * @param options - `{ skip(relativePath, isDirectory), onProgress(done, total),
 *   onlyMissing }`.
 * @returns `{ files, bytes, links, copied, skipped, total }`; `copied` counts the
 *   entries the filesystem would not link, `skipped` the ones already present.
 */
export async function mirrorTreeHardlinked(source, target, options = {}) {
  const { skip, onProgress, onlyMissing } = options
  const total = await countTree(source)
  let done = 0
  let copied = 0
  let skipped = 0
  let bytes = 0
  const seen = new Set()
  const links = []

  const walk = async (from, to, relative) => {
    const stats = await lstatOrUndefined(from)
    if (stats === undefined) return
    if (stats.isSymbolicLink()) {
      if (relative !== '' && !skip?.(relative, true)) {
        links.push({ relPath: relative, target: await readLink(from).catch(() => undefined) })
      }
      return
    }
    if (stats.isDirectory()) {
      if (relative !== '' && skip?.(relative, true)) return
      await ensureDir(to)
      for (const entry of await listDir(from)) {
        await walk(entry.path, join(to, entry.name), relative === '' ? entry.name : `${relative}/${entry.name}`)
      }
      return
    }
    if (relative !== '' && skip?.(relative, false)) return
    const key = resolve(to).toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    if (onlyMissing === true && (await existsLoose(to))) {
      skipped += 1
      return
    }
    await ensureDir(dirname(to))
    try {
      await fsp.link(from, to)
    } catch {
      // Cross-volume, a FAT stick, an already-taken name: a real copy still
      // produces a correct archive, just at the usual cost.
      await fsp.copyFile(from, to)
      copied += 1
    }
    bytes += stats.size
    done += 1
    if (done % 64 === 0) onProgress?.(done, total)
  }

  await walk(resolve(source), resolve(target), '')
  onProgress?.(done, Math.max(done, total))
  return { files: done, bytes, links, copied, skipped, total }
}

/** Normalize a user-supplied absolute path to backslash-free canonical form. */
export function normalizePath(input) {
  return normalize(resolve(String(input ?? '').trim()))
}

/** Guard: a path must stay inside a base directory (defeats `..` traversal). */
export function isInside(base, candidate) {
  const root = resolve(base)
  const target = resolve(candidate)
  if (target === root) return true
  return target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
}

/**
 * Whether one `copyTree` relative path equals or sits inside another.
 *
 * Both arguments are `/`-separated paths relative to the same copy root, as
 * delivered to `copyTree`'s `skip` callback (`data/archive/2026-12.db`), so this
 * is a pure string comparison: `resolve()` must not be used, because a relative
 * path there would be resolved against the process cwd and the two sides would
 * no longer describe the same tree.
 *
 * The `sep` boundary matters: a bare `startsWith` would treat `data/archived`
 * as inside `data/archive` and skip a directory that is not shared.
 *
 * @param relative - Path handed to the skip callback.
 * @param shared - A shared entry from `SHARED_SUBDIRS` (may nest, e.g. `data/archive`).
 * @returns True when the entry is the shared path itself or lives below it.
 */
export function isSameOrInside(relative, shared) {
  const own = String(relative ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
  const target = String(shared ?? '').replace(/\\/g, '/').replace(/\/+$/, '')
  if (own === target) return true
  if (own === '' || target === '') return false
  return own.startsWith(`${target}/`)
}

/** Stable short id derived from a workspace name plus randomness. */
export function makeId(prefix = 'ws') {
  return `${prefix}-${randomUUID().replace(/-/g, '').slice(0, 12)}`
}

/** A filesystem-safe folder name from arbitrary user text. */
export function safeName(text, fallback = 'workspace') {
  const cleaned = String(text ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '')
    .replace(/\s+/g, '-')
    .replace(/^\.+/, '')
    .slice(0, 48)
  return cleaned === '' ? fallback : cleaned
}

/** Short stable hash used to key per-machine state. */
export function shortHash(text, length = 12) {
  return createHash('sha256').update(String(text)).digest('hex').slice(0, length)
}
