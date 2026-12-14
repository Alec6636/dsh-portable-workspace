/**
 * Per-workspace `DSH_HOME` on a portable root.
 *
 * Every workspace gets its own home directory inside its own folder:
 *
 *   <root>\Portable-Workspaces\<id>\
 *     home\                        DSH_HOME of this workspace
 *       .credentials.yaml          sign-in of this workspace only
 *       storages\                  memory / config records of this workspace
 *       profiles\portable\         profile overlay + pnpm files
 *         node_modules             shared installed payload (junction)
 *       attachments                shared attachment cache (junction)
 *       dsh-* / plugin dirs        shared plugin payload (junction)
 *
 * The split is by *meaning*, not by size:
 *
 * - **Private, copied per workspace**: everything that identifies or configures
 *   this workspace — credentials, memory/storages, the profile overlay, and the
 *   per-instance shell state. These are the "config and memory stay in each
 *   independent workspace" the user asked for.
 * - **Shared, junctioned**: installed plugin payload and caches. Copying ~1.8 GB
 *   per workspace would fill a stick, and none of it is per-workspace state.
 *
 * A junction needs NTFS. On exFAT/FAT32 `linkCapable` fails and the fallback is
 * to copy the payload for real (slow and large) — recorded in the marker so the
 * UI can warn instead of silently wasting the volume.
 *
 * @module dsh-portable-workspace/lib/home
 */

import { dirname, join } from 'node:path'

import { rename } from 'node:fs/promises'

import {
  copyTree,
  countTree,
  ensureDir,
  exists,
  isDirectory,
  isLink,
  isLiveLink,
  isSameOrInside,
  linkCapable,
  linkDir,
  listDir,
  lstatOrUndefined,
  readJson,
  readLink,
  readText,
  relinkDir,
  removeTree,
  writeJson,
  writeText,
} from './fsx.js'

/** Marker recording how one workspace home was seeded. */
export const HOME_MARKER = '.dsh-portable-home.json'
/** Home layout version written by this plugin. */
export const HOME_FORMAT = 2

/**
 * Directories that must stay private to one workspace.
 *
 * The rule is not size but *authorship*: if what workspace A writes there
 * changes how workspace B behaves, the directory is private. Everything else is
 * a plugin payload or a cache that can be junctioned because sharing it is
 * invisible to both sides.
 *
 * The earlier `['storages','win-bash','profiles']` list only covered the
 * obvious state and left ten ledgers shared, which is why a task board, a usage
 * ledger or a set of sign-in vaults written in A showed up in B. Those are the
 * "config and memory live in each independent workspace" the user asked for, so
 * they are copied, not linked.
 *
 * A directory a future release adds is still shared by default (costing
 * nothing); anything listed here is duplicated per workspace on purpose.
 */
export const PRIVATE_DIRS = [
  'storages', // memory + configuration records: the heart of per-workspace state
  'win-bash', // one shell instance's state; two workspaces must not collide
  'profiles', // handled specially: small files copied, node_modules linked
  'task-board', // task ledger + scheduler state: shared it would run A's cards in B
  'dsh-agents', // team/agent ledger belongs to the workspace that ran the team
  'dsh-usage', // usage ledger is per-workspace accounting
  'llm-deepseek', // provider file cache keyed by this workspace's session ids
  'redteam', // security engagements + config are per-workspace
  'plugin-state', // "read later" style per-instance plugin state
  'workbuddy-vault', // sign-in vaults: credentials, never shared
  'dsh-vscode-mode', // editor-side archive of this workspace's sessions
  'dsh-recall-snapshots', // memory recall snapshots of this workspace
  'dsh-session-archive', // archived sessions of this workspace
  'dsh-portable', // user exports/uploads made from this workspace
  'dsh-ops', // shell history + ACL backups of this workspace
]

/**
 * Subdirectories of a private directory that stay shared.
 *
 * `dsh-ops` is private because the shell history and ACL backups inside it are
 * written by one workspace, but `dsh-ops/shells/niubash-prepared/<hash>` is a
 * content-addressed download cache of the prepared shell toolchain (`niu.exe`
 * plus `winuxcmd`, ~108 MB). Its directory name *is* its content hash, so two
 * workspaces sharing it cannot observe each other — and copying it would add
 * 108 MB to every workspace for nothing.
 */
export const SHARED_SUBDIRS = {
  'dsh-ops': ['shells'],
  // The review archive is keyed by the workspace's own cwd (`sha1(cwd)`), so a
  // copy inside a new workspace is a database that workspace can never open —
  // one real volume carries 99 MB under this path. `data/quick-menu.json` next
  // to it is a genuinely shared preference, so only `archive` is linked.
  'dsh-vscode-mode': ['data/archive'],
}

/**
 * Directories that stay shared even though they look like state.
 *
 * `<root>/support/home/portable-workspace/roots.json` is a registry of every
 * portable root this machine has seen, and `dsh-market` is a telemetry cache:
 * both describe the volume, not one workspace, so duplicating them would make
 * B blind to a root A registered.
 */
const ALWAYS_SHARED_DIRS = new Set(['portable-workspace', 'dsh-market'])

/** Small profile files copied per workspace so its overlay is independent. */
const PROFILE_FILES = [
  'package.json',
  'cordis.patch.yml',
  'cordis.yml',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'pnpmfile.cjs',
]

/**
 * The legacy volume-level home of a portable root.
 *
 * Before 0.1.17 every workspace shared `<root>/support/home`. It is kept as the
 * shared payload store: its plugin directories and caches are what the new
 * per-workspace homes link to, so an upgrade moves no bytes at all.
 */
export function sharedStoreOf(root) {
  return join(root, 'support', 'home')
}

/** Whether a home marker was already written for this workspace. */
export async function readHomeMarker(paths) {
  const marker = await readJson(join(paths.homeDir, HOME_MARKER)).catch(() => undefined)
  return marker != null && typeof marker === 'object' ? marker : undefined
}

/**
 * Create or repair one workspace home.
 *
 * Idempotent and self-healing: a missing link, a link whose target vanished
 * (a workspace copied off a volume keeps the old absolute path) or a real
 * directory left over from copy mode are all repaired instead of failing the
 * launch with `ENOENT`.
 *
 * @param root - Absolute portable root.
 * @param paths - Result of `workspacePaths(root, id)`.
 * @param options - `{ sharedStore?, sharedMode?, force? }`.
 * @returns `{ marker, seeded, sharedMode, links, repairs, warn }`.
 */
export async function ensureWorkspaceHome(root, paths, options = {}) {
  const store = options.sharedStore ?? sharedStoreOf(root)
  const previous = await readHomeMarker(paths)
  // A downgrade to copy mode is a decision about the volume, not about this
  // call: once recorded it must stick, or every later open would try to create
  // a junction on a disk that rejected one and each copy-mode workspace would
  // silently re-attempt (and fail) the link while its real directory blocks the
  // repair. Only an explicit `force` (or a first seed) is allowed to re-probe.
  const decided = previous?.sharedMode
  const sharedMode = options.sharedMode
    ?? (decided === 'copy' || decided === 'link' ? decided : ((await linkCapable(root)) ? 'link' : 'copy'))
  const links = []
  const repairs = []
  const warnings = []
  // Problems that are not "a shared directory vanished": a failed migration, a
  // home whose format this build does not understand. They are kept apart from
  // `warnings` because the panel renders those two with different sentences.
  const problems = []
  // A home written by a NEWER build of this plugin. Continuing would run an old
  // migration over records a new build owns, which is exactly how data gets
  // lost on a downgrade, so the caller is told instead of guessing.
  if (typeof previous?.format === 'number' && previous.format > HOME_FORMAT) {
    problems.push(`这个工作区的数据格式是 v${previous.format}，比当前插件（v${HOME_FORMAT}）新。请升级插件后再打开，否则可能读到不完整的数据。`)
  }

  await ensureDir(paths.homeDir)
  // 0.1.16 kept `storages` one level up, at `<workspace>/storages`, because the
  // `--patch` overlay pinned `storage-json` there. 0.1.17 points `$DSH_HOME` at
  // `<workspace>/home`, so DSH and every plugin look one level down now.
  //
  // The move happens *after* the seed on purpose. Seeding copies the volume's
  // `storages` (memory database, task board, usage) into the new location; the
  // 0.1.16 directory only ever held the `storage-json` registry and the MCP
  // connector table, so importing it afterwards layers this workspace's own
  // records on top of the volume seed instead of replacing it — doing it first
  // would leave the seed looking at a non-empty directory and skipping it, and
  // the workspace would come up with no memory at all.
  // `importLegacyStorages` overwrites, renames the source to `storages.0.1.16`
  // and never deletes, so nothing is lost either way.

  // Whether this workspace already owned a profile overlay *before* this call
  // is what separates "the pin came from the shared store" (strip it) from
  // "the user already has a choice here" (never touch it). A restored backup
  // re-seeds with `force`, so `justSeeded` alone is not enough: the restored
  // home already carries its own `cordis.patch.yml`, and stripping it there
  // would delete the model the user had picked before taking the backup.
  const hadProfilePatch = await exists(join(paths.profileDir, 'cordis.patch.yml'))
  let seeded = previous?.seeded === true
  let justSeeded = false
  let linkedNames = (previous?.linked ?? []).filter((name) => !name.startsWith('/'))
  if (!seeded || options.force === true) {
    justSeeded = true
    const outcome = await seedFrom(store, paths.homeDir, sharedMode, { onProgress: options.onProgress })
    links.push(...outcome.links)
    repairs.push(...outcome.repairs)
    warnings.push(...outcome.warnings)
    linkedNames = [...new Set([...linkedNames, ...outcome.links.map((entry) => entry.name)])]
    seeded = true
  } else {
    // Already seeded: only keep the links alive.
    const outcome = await repairShared(store, paths.homeDir, sharedMode, linkedNames)
    repairs.push(...outcome.repairs)
    warnings.push(...outcome.warnings)
  }

  // After the seed (see the comment above), the 0.1.16 registry is laid on top.
  // It runs on every open, not only when seeding: a workspace created by a
  // 0.1.17 pre-release could already carry the new `home/` while its old
  // `storages` directory is still waiting one level up.
  //
  // This used to be `.catch(() => undefined)`, which meant a failed migration
  // (a locked file, a full disk, a permission error) was reported as a clean
  // open with fewer sessions than the user had. A migration failure is not
  // cosmetic: it is the difference between "your history is here" and "your
  // history is gone", so it must surface in the panel instead of the console.
  let legacy = { imported: 0, merged: 0, skipped: 0 }
  try {
    legacy = await importLegacyStorages(paths, { onProgress: options.onProgress })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    problems.push(`旧版数据迁移失败：${message}`)
    legacy = { imported: 0, merged: 0, skipped: 0, failed: message }
  }

  await ensureDir(paths.profileDir)
  // `justSeeded` decides whether the shared profile's pinned model may be
  // stripped from this workspace's copy: only the round that copies it in is
  // allowed to touch it. Once the workspace owns the file, its content is the
  // user's choice and stripping it on every open would delete whatever the GUI
  // just saved (see `ensureProfile`).
  const profile = await ensureProfile(store, paths.profileDir, sharedMode, { stripPin: justSeeded && !hadProfilePatch })
  if (profile.link !== undefined) links.push(profile.link)
  if (profile.repair !== undefined) repairs.push(profile.repair)

  const marker = {
    format: HOME_FORMAT,
    seeded,
    seededAt: previous?.seededAt ?? Date.now(),
    sharedMode,
    store,
    linked: [...new Set(linkedNames)],
    warn: sharedMode === 'copy' ? copyModeWarning() : undefined,
    dangling: [...new Set(warnings)],
    // Recorded so a later open can tell "already migrated" from "never
    // migrated" without stat-ing the legacy directory again, and so the panel
    // can show what the last upgrade actually did.
    legacy: legacy.imported > 0 || legacy.merged > 0 || legacy.failed !== undefined
      ? { imported: legacy.imported, merged: legacy.merged, skipped: legacy.skipped, failed: legacy.failed, at: Date.now() }
      : previous?.legacy,
    problems: problems.length > 0 ? problems : undefined,
  }
  await writeJson(join(paths.homeDir, HOME_MARKER), marker)
  return {
    marker,
    seeded,
    sharedMode,
    links,
    repairs,
    warnings,
    problems,
    legacy,
    warn: marker.warn ?? (problems.length > 0 ? problems[0] : undefined),
    dangling: marker.dangling,
  }
}

/** Explain the disk cost when the volume cannot link. */
function copyModeWarning() {
  return '这个盘不支持目录链接（NTFS 才支持），插件与附件会在每个工作区各存一份，占用明显更大。'
}

/**
 * True when the path is absent, is not a directory, or is an empty directory.
 *
 * Used to decide whether a private directory still needs seeding: an empty one
 * was almost certainly created by `createWorkspace` and carries no state, while
 * a non-empty one is this workspace's own and must never be reverted.
 */
async function isEmptyDir(path) {
  const stats = await lstatOrUndefined(path)
  if (stats === undefined || !stats.isDirectory()) return true
  return (await listDir(path)).length === 0
}

/**
 * Move a 0.1.16 `<workspace>/storages` into the new `<workspace>/home/storages`.
 *
 * Only the files 0.1.16 actually wrote are taken: the `storage-json` registry
 * (`workspace.json`), the projected session cache and the MCP connector table.
 * Everything else in that directory belonged to nothing and is left behind.
 *
 * Three rules keep this from ever losing data:
 * - a destination file that already exists is NOT overwritten (the newer
 *   location wins, since only a 0.1.17 instance writes there) — enforced by
 *   `copyTree({ onlyMissing: true })`, not by hope;
 * - `workspace.json` is *merged* rather than copied: a downgrade writes new
 *   sessions into the old location, so a plain copy would either clobber the
 *   new registry or be skipped and lose the old sessions. The merge unions
 *   `sessionIds` per workspace and the global archived/pinned lists;
 * - the legacy directory is renamed to `<workspace>/storages.0.1.16` rather
 *   than removed, so the source of every imported byte is still on the drive.
 *
 * @param paths - Result of `workspacePaths(root, id)`.
 * @param options - `{ onProgress(done, total, phase) }`.
 * @returns `{ imported, merged, skipped, archive, warn }`; `warn` is a
 *   human-readable string when part of the import could not be completed.
 */
async function importLegacyStorages(paths, options = {}) {
  const { onProgress } = options
  const from = paths.legacyStoragesDir
  if (typeof from !== 'string' || from === '') return { imported: 0, merged: 0, skipped: 0 }
  if (!(await exists(from)) || (await isLink(from))) return { imported: 0, merged: 0, skipped: 0 }
  const archived = `${from}.0.1.16`

  // The archive alone is NOT proof that this directory is done. A downgrade to
  // 0.1.16 recreates `<workspace>/storages` and starts writing new sessions
  // there again, so "archive exists" only means a migration ran once — not that
  // nothing new has appeared since. Skipping on the archive alone is exactly how
  // sessions written while downgraded are lost on the next upgrade.
  //
  // The real "already imported" condition is: an archive exists AND the source
  // holds nothing new. `mergeWorkspaceRegistry` plus `onlyMissing` make a repeat
  // pass harmless, so re-running when the source reappeared costs one read and
  // never clobbers newer records.
  if (await exists(archived)) {
    const pending = await countTree(from).catch(() => 0)
    if (pending === 0) return { imported: 0, merged: 0, skipped: 0, alreadyImported: true }
  }

  // `workspace.json` is handled first and separately: it is the only file in
  // that directory that accumulates state on both sides, so it is merged
  // instead of copied. Everything else is a leaf record (the MCP connector
  // table, the projected session cache) where "target already exists" really
  // does mean "the newer side already knows about it".
  const registryFrom = join(from, 'workspace.json')
  const registryTo = join(paths.storagesDir, 'workspace.json')
  let merged = 0
  if (await exists(registryFrom)) {
    merged = await mergeWorkspaceRegistry(registryFrom, registryTo).catch((error) => {
      throw new Error(`合并 workspace.json 失败：${error.message}`)
    })
  }

  const copied = await copyTree(from, paths.storagesDir, {
    onlyMissing: true,
    skip: (relative) => relative === 'workspace.json',
    onProgress: (done, total) => onProgress?.(done, total, 'import'),
  }).catch((error) => {
    throw new Error(`导入旧版 storages 失败：${error.message}`)
  })
  const imported = copied.files
  const skipped = copied.skipped
  if (imported === 0 && merged === 0) {
    // Nothing was taken. Leave the source where it is: renaming it would hide
    // an untouched directory behind an "already imported" marker.
    return { imported: 0, merged: 0, skipped, archive: undefined }
  }
  // Only archive the source once its content is provably at the destination.
  // A second archive name is used when `storages.0.1.16` already exists (the
  // downgrade case): renaming onto an occupied name would throw, and leaving
  // the directory in place would make every later open re-scan it.
  let target = archived
  if (await exists(target)) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '')
    target = `${from}.0.1.16-${stamp}`
  }
  await rename(from, target).catch(() => undefined)
  return { imported, merged, skipped, archive: (await exists(target)) ? target : undefined }
}

/**
 * Union a legacy `workspace.json` into the live one.
 *
 * A downgrade to 0.1.16 (or a 0.1.16 instance still running next to a 0.1.17
 * one) keeps writing sessions into `<workspace>/storages/workspace.json`. A
 * straight copy in either direction loses one side, so the two are unioned:
 *
 * - per workspace record, `sessionIds` / `pinnedSessionIds` are unioned;
 * - `global.archivedSessionIds` / `pinnedSessionIds` are unioned;
 * - every other field of the live registry wins (it is the newer schema);
 * - a workspace record that exists only in the legacy file is carried over.
 *
 * The result is written only when something actually changed, so a steady-state
 * open costs one read and no write.
 *
 * @returns the number of fields that changed (0 = nothing to do).
 */
async function mergeWorkspaceRegistry(legacyPath, livePath) {
  const legacy = await readJson(legacyPath).catch(() => undefined)
  if (legacy === null || typeof legacy !== 'object') return 0
  const live = (await readJson(livePath).catch(() => undefined)) ?? undefined
  if (live === null || typeof live !== 'object') {
    // No live registry yet: the legacy one IS the truth, so take it verbatim.
    await writeJson(livePath, legacy)
    return 1
  }
  let changes = 0
  // Carry over any top-level key the live registry does not have. An older
  // build may have written a field this build never heard of, and dropping it
  // would be a silent data loss that no later migration could repair.
  for (const [key, value] of Object.entries(legacy)) {
    if (live[key] === undefined) {
      live[key] = value
      changes += 1
    }
  }
  const union = (a, b) => {
    const out = [...new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])]
    return out
  }
  const legacyTable = legacy?.tables?.workspaces
  if (legacyTable !== null && typeof legacyTable === 'object') {
    if (live.tables === undefined || live.tables === null || typeof live.tables !== 'object') live.tables = {}
    if (live.tables.workspaces === undefined || live.tables.workspaces === null || typeof live.tables.workspaces !== 'object') live.tables.workspaces = {}
    const liveTable = live.tables.workspaces
    for (const [key, legacyRecord] of Object.entries(legacyTable)) {
      if (legacyRecord === null || typeof legacyRecord !== 'object') continue
      const liveRecord = liveTable[key]
      if (liveRecord === undefined || liveRecord === null || typeof liveRecord !== 'object') {
        // A workspace this registry has never heard of: carry it whole.
        liveTable[key] = legacyRecord
        changes += 1
        continue
      }
      for (const field of ['sessionIds', 'pinnedSessionIds']) {
        const before = Array.isArray(liveRecord[field]) ? liveRecord[field] : []
        const after = union(before, legacyRecord[field])
        if (after.length !== before.length) {
          liveRecord[field] = after
          changes += 1
        }
      }
    }
  }
  const legacyGlobal = legacy.global
  if (legacyGlobal !== null && typeof legacyGlobal === 'object') {
    if (live.global === undefined || live.global === null || typeof live.global !== 'object') live.global = {}
    for (const field of ['archivedSessionIds', 'pinnedSessionIds']) {
      const before = Array.isArray(live.global[field]) ? live.global[field] : []
      const after = union(before, legacyGlobal[field])
      if (after.length !== before.length) {
        live.global[field] = after
        changes += 1
      }
    }
  }
  if (changes > 0) await writeJson(livePath, live)
  return changes
}

/**
 * Copy the private state and link the shared payload out of `store`.
 *
 * Files are always copied (they are the credentials, account caches and overlay
 * fragments, all tiny); directories are copied only when private, otherwise
 * linked. Nothing is deleted from `store`, so a rolled-back plugin version or an
 * older workspace keeps working.
 */
async function seedFrom(store, homeDir, sharedMode, options = {}) {
  const { onProgress } = options
  const links = []
  const repairs = []
  const warnings = []
  if (!(await isDirectory(store))) {
    await writeJson(join(homeDir, '.seeded-empty.json'), { at: Date.now() })
    return { links, repairs, warnings }
  }
  for (const entry of await listDir(store)) {
    const to = join(homeDir, entry.name)
    if (entry.isDirectory) {
      if (entry.name === 'profiles') {
        // The profile overlay is private, but its installed packages are not:
        // copying `node_modules` (1.1 GB on a used volume) would defeat the
        // whole point, so it is skipped here and linked in `ensureProfile`.
        await copyTree(entry.path, to, {
          skip: (relative) => relative.split('/').includes('node_modules'),
          onProgress: (done, total) => onProgress?.(done, total, 'profile'),
        })
        continue
      }
      if (PRIVATE_DIRS.includes(entry.name)) {
        // Private state: a real copy, so this workspace owns it outright.
        //
        // A home seeded by 0.1.17 pre-release linked this directory instead, so
        // the junction is torn down first (removing a junction deletes only the
        // link, never the store) and the copy takes its place. An existing real
        // directory is left alone so a re-seed never reverts user changes.
        if (await isLink(to)) await removeTree(to)
        // An existing directory is only skipped when it already holds bytes.
        // `createWorkspace` materializes `home/storages` up front (so the very
        // first launch finds a real directory), which would otherwise look like
        // "already seeded" and leave the volume's memory database behind.
        if (await isEmptyDir(to)) {
          const sub = SHARED_SUBDIRS[entry.name]
          if (sub === undefined) {
            await copyTree(entry.path, to, { onProgress: (done, total) => onProgress?.(done, total, entry.name) })
          } else {
            // A private directory can still hold a content-addressed cache that
            // is identical for every workspace; copying 108 MB per workspace to
            // keep two shell histories apart is not a trade worth making.
            //
            // Entries may nest (`data/archive`), so a path is skipped when it
            // *equals* a shared entry or sits *inside* one — comparing only the
            // first segment would drop all of `data` for a share of
            // `data/archive` and take the shared preferences with it.
            await copyTree(entry.path, to, {
              skip: (relative) => sub.some((shared) => isSameOrInside(relative, shared)),
              onProgress: (done, total) => onProgress?.(done, total, entry.name),
            })
            for (const name of sub) {
              // The parent has to exist before the link: `ensureLink` fails with
              // `ENOENT` when `to`'s directory is missing, which is exactly the
              // case for a nested entry whose parent was skipped by the copy.
              await ensureDir(dirname(join(to, name)))
              const inner = await ensureLink(join(entry.path, name), join(to, name), sharedMode)
              if (inner.created) links.push({ name: `${entry.name}/${name}`, target: join(entry.path, name) })
            }
          }
        }
        continue
      }
      const outcome = await ensureLink(entry.path, to, sharedMode)
      if (outcome.created) links.push({ name: entry.name, target: entry.path })
      if (outcome.repaired) repairs.push({ name: entry.name, action: outcome.repaired })
      continue
    }
    if ((await exists(to)) && !(await isLink(to))) continue
    await copyTree(entry.path, to, { onProgress: (done, total) => onProgress?.(done, total, entry.name) })
  }
  return { links, repairs, warnings }
}

/** Re-check every link recorded for this workspace and repair what broke. */
async function repairShared(store, homeDir, sharedMode, linked) {
  const repairs = []
  const warnings = []
  const names = new Set([
    ...linked.filter((name) => !name.startsWith('/')),
    ...(await listDir(store))
      .filter((entry) => entry.isDirectory && !PRIVATE_DIRS.includes(entry.name) && !ALWAYS_SHARED_DIRS.has(entry.name))
      .map((entry) => entry.name),
  ])
  for (const name of names) {
    const target = join(store, name)
    const linkPath = join(homeDir, name)
    // A target that disappeared from the store (a plugin tree cleaned out by
    // hand, an attachment cache deleted) would leave the workspace pointing at
    // nothing, and DSH reads a missing directory as "no data" — that silently
    // loses attachments instead of reporting them. Report it as a warning.
    if (!(await isDirectory(target)) && (await isLink(linkPath))) {
      warnings.push(name)
      continue
    }
    const outcome = await ensureLink(target, linkPath, sharedMode)
    if (outcome.repaired) repairs.push({ name, action: outcome.repaired })
  }
  return { repairs, warnings }
}

/**
 * Prepare the workspace profile directory.
 *
 * The overlay files must be private so the model the user picks in the GUI is
 * stored per workspace and nobody overwrites it; the installed packages are
 * shared. An existing workspace keeps its own files untouched.
 */
async function ensureProfile(store, profileDir, sharedMode, options = {}) {
  const sourceDir = join(store, 'profiles', 'portable')
  const patch = join(profileDir, 'cordis.patch.yml')
  for (const name of PROFILE_FILES) {
    const from = join(sourceDir, name)
    const to = join(profileDir, name)
    if (!(await exists(from))) continue
    if (await exists(to)) continue
    await copyTree(from, to)
  }
  // An upgraded volume still carries the old `agent-default-model` entry that
  // 0.1.16 wrote into the SHARED profile. Seeding that file into a fresh
  // workspace would re-pin every new session to `deepseek-flash` — the exact
  // complaint this release fixes — so the entry is dropped from the private
  // copy on the round that brought it in. The workspace overlay is where the
  // GUI now stores the choice.
  //
  // This runs only while seeding, never on a later open. The file it produces
  // is the very file the config editor writes the user's model choice into
  // (`configEditor.edit` → `profileContext.patchPath` → this overlay), so
  // stripping it every time would delete what the GUI just saved — moving the
  // bug instead of fixing it.
  //
  // The strip cannot live inside the copy loop above: `seedFrom` copies the
  // whole `profiles` directory in one tree copy, so by the time this loop runs
  // the file already exists and the loop body is skipped (that combination
  // silently left the 0.1.16 pin in place on an upgraded volume).
  if (options.stripPin === true) await stripPinnedModel(patch).catch(() => undefined)
  // A volume that has never started a profile still needs an overlay the config
  // editor can write into. DSH requires a top-level YAML ARRAY of loader patch
  // entries (`dsh-app-boot` throws `must be a top-level YAML array of loader
  // patch entries` otherwise), so the placeholder is `[]` and not a mapping.
  if (!(await exists(patch))) await writeText(patch, '# Written by the DSH config editor.\n[]\n')

  const target = join(sourceDir, 'node_modules')
  const linkPath = join(profileDir, 'node_modules')
  const outcome = await ensureLink(target, linkPath, sharedMode)
  return {
    link: outcome.created ? { name: 'profiles/portable/node_modules', target } : undefined,
    repair: outcome.repaired ? { name: 'profiles/portable/node_modules', action: outcome.repaired } : undefined,
  }
}

/**
 * Drop a pinned `agent-default-model` entry from a profile patch file.
 *
 * 0.1.16 wrote this entry into the volume's shared profile. That file is the
 * `--patch` overlay for the profile layer, and a model pinned there wins over
 * whatever the user selects in the GUI — which is why every new session jumped
 * back to `deepseek-flash`. A fresh workspace copies the shared profile, so the
 * stale entry has to be removed on the way in.
 *
 * The file is plain text and the repository has no YAML dependency on purpose,
 * so this removes the one list item by its header line and the indented lines
 * that belong to it. Everything else, including comments and other entries, is
 * preserved byte for byte. A file with no such entry is not rewritten.
 *
 * @returns true when the file was changed.
 */
async function stripPinnedModel(patchPath) {
  const text = await readText(patchPath).catch(() => undefined)
  if (typeof text !== 'string' || text === '') return false
  if (!/agent-default-model/.test(text)) return false
  const lines = text.split('\n')
  const kept = []
  let changed = false
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    // A loader patch entry starts a list item at column 0 (`- id: ...`).
    if (/^-\s+id:\s*['"]?agent-default-model['"]?\s*$/.test(line)) {
      changed = true
      // Skip its property lines: everything indented under the item, plus a
      // nested block introduced by a `config:` key.
      while (index + 1 < lines.length && /^\s+\S/.test(lines[index + 1])) index += 1
      continue
    }
    kept.push(line)
  }
  if (!changed) return false
  const next = kept.join('\n')
  // A profile patch that ends up with no entries must still be a top-level
  // array, or `dsh-app-boot` refuses to load it (`must be a top-level YAML
  // array of loader patch entries`).
  await writeText(patchPath, /^\s*-\s+\S/m.test(next) ? next : '# Written by the DSH config editor.\n[]\n')
  return true
}

/**
 * Make sure `linkPath` is a live junction to `target`.
 *
 * Returns `{ created, repaired? }`. In copy mode the directory is materialized
 * once and never re-created, because copying 1.8 GB on every open is unusable.
 */
async function ensureLink(target, linkPath, sharedMode) {
  if (sharedMode !== 'link') {
    if (!(await isLink(linkPath)) && (await isDirectory(linkPath))) return { created: false }
    if (!(await isLink(linkPath)) && (await isDirectory(target))) {
      await copyTree(target, linkPath)
      return { created: true, repaired: 'copied' }
    }
    return { created: false }
  }
  // A volume that has never installed a plugin has no shared `node_modules`
  // yet, and a link cannot point at a directory that does not exist. Creating
  // the empty target first is what makes the *next* workspace share what the
  // previous one installs: the packages land in the store through the link,
  // instead of each workspace growing its own 1.2 GB copy.
  if (!(await isDirectory(target))) await ensureDir(target)

  if (await isLink(linkPath)) {
    if (await isLiveLink(linkPath)) {
      const current = await readLink(linkPath).catch(() => undefined)
      if (current === undefined || samePath(current, target)) return { created: false }
      await relinkDir(target, linkPath)
      return { created: false, repaired: 'retargeted' }
    }
    await relinkDir(target, linkPath)
    return { created: false, repaired: 'dangling' }
  }
  if (await exists(linkPath)) {
    // A real directory where a link belongs. Only replace it when it is empty,
    // so a copy-mode workspace that later gains link support is upgraded
    // without losing whatever is inside.
    const empty = (await listDir(linkPath)).length === 0
    if (!empty) return { created: false }
    await removeTree(linkPath)
    const outcome = await linkDir(target, linkPath)
    return outcome.ok ? { created: true, repaired: 'empty-dir' } : { created: false }
  }
  const outcome = await linkDir(target, linkPath)
  return outcome.ok ? { created: true } : { created: false }
}

/**
 * Compare two absolute paths the way the running platform compares them.
 *
 * Windows ignores case and treats `/` and `\` alike. POSIX does neither: `/Volumes/Stick/A` and
 * `/Volumes/stick/a` are two different directories there, and treating them as
 * one would skip a relink that is actually needed (or, worse, accept a junction
 * pointing at the wrong place as correct).
 */
function samePath(left, right) {
  if (process.platform !== 'win32') {
    const norm = (value) => String(value).replace(/\/+$/, '')
    return norm(left) === norm(right)
  }
  const norm = (value) => String(value).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
  return norm(left) === norm(right)
}

/**
 * Rebuild the links a restore or a migration recorded instead of copying.
 *
 * `copyTree` never follows a link: it returns `[{ relPath, target }]` so a
 * backup stays small. Restoring the bytes alone therefore loses every junction
 * — the restored home simply has no `attachments` directory. The recorded
 * `target` is an absolute path from the volume the backup was taken on, so it
 * is the only way to find the payload when this volume's store does not have it
 * yet: a migration to a brand-new drive must carry the shared bytes across,
 * not leave the destination with a dangling link.
 *
 * @param options - `{ adoptFrom?: string }` source root whose store holds the
 *   payload when this volume's store is empty. Defaults to the recorded target's
 *   own volume.
 * @returns the number of links recreated.
 */
export async function restoreWorkspaceLinks(paths, links, options = {}) {
  if (!Array.isArray(links) || links.length === 0) return 0
  if (!(await linkCapable(paths.root))) return 0
  const store = sharedStoreOf(paths.root)
  let restored = 0
  for (const entry of links) {
    const relPath = String(entry?.relPath ?? '')
    if (relPath === '') continue
    // Only links inside the workspace home are shared payload; anything else
    // was recorded by a caller that does not use this helper.
    if (!relPath.startsWith('home/')) continue
    const name = relPath.slice('home/'.length)
    const target = name === 'profiles/portable/node_modules'
      ? join(store, 'profiles', 'portable', 'node_modules')
      : join(store, name)
    if (!(await isDirectory(target))) {
      // The destination volume has never used this payload. Adopt it from the
      // source volume the backup/migration came from, so the linked directory
      // is real payload and not an empty shell.
      const adopted = await adoptSharedPayload(entry?.target, target, name, options.adoptFrom)
      if (!adopted) {
        // Nothing to adopt: leave no half-built link behind, so the next
        // `ensureWorkspaceHome` seeds this workspace cleanly instead of finding
        // a dangling junction it would read as "already correct".
        await removeTree(join(paths.homeDir, name)).catch(() => undefined)
        continue
      }
    }
    const linkPath = join(paths.homeDir, name)
    const looked = await readLink(linkPath).catch(() => undefined)
    if (looked !== undefined && samePath(looked, target)) continue
    const outcome = await relinkDir(target, linkPath)
    if (outcome.ok) restored += 1
  }
  return restored
}

/**
 * Move a shared payload directory into this volume's store.
 *
 * The recorded target is absolute, so it still names the source volume after a
 * backup or a migration. Copying it across is what makes the destination
 * self-contained: linking to the old drive would work only while that drive is
 * still mounted, which defeats "plug the stick into another computer".
 *
 * A payload that is itself a junction (the profile `node_modules` may be) is
 * followed on purpose here — the bytes on disk are what has to be carried.
 *
 * @returns true when this volume now has the payload.
 */
async function adoptSharedPayload(recordedTarget, target, name, adoptFrom) {
  const candidates = []
  if (typeof adoptFrom === 'string' && adoptFrom !== '') {
    candidates.push(name === 'profiles/portable/node_modules'
      ? join(adoptFrom, 'support', 'home', 'profiles', 'portable', 'node_modules')
      : join(adoptFrom, 'support', 'home', name))
  }
  if (typeof recordedTarget === 'string' && recordedTarget !== '') candidates.push(recordedTarget)
  for (const from of candidates) {
    if (!(await isDirectory(from))) continue
    if (samePath(from, target)) continue
    await ensureDir(join(target, '..'))
    await copyTree(from, target).catch(() => undefined)
    if (await isDirectory(target)) return true
  }
  return false
}

/**
 * Point a workspace home's junctions at THIS volume's store.
 *
 * A junction stores an absolute target, so a migrated workspace would otherwise
 * point back at the old drive; every launch would then fail on a dangling path
 * (`ensureDir` throws `ENOENT`, and `listDir` silently returns an empty list,
 * which reads as "workspace is empty").
 *
 * @returns the number of links rewritten.
 */
export async function relinkWorkspaceHome(root, paths) {
  if (!(await linkCapable(root))) return 0
  const store = sharedStoreOf(root)
  let changed = 0
  for (const entry of await listDir(store)) {
    if (!entry.isDirectory || PRIVATE_DIRS.includes(entry.name)) continue
    const linkPath = join(paths.homeDir, entry.name)
    if (!(await isLink(linkPath))) continue
    const current = await readLink(linkPath).catch(() => undefined)
    if (current !== undefined && samePath(current, entry.path)) continue
    await relinkDir(entry.path, linkPath)
    changed += 1
  }
  const nodeModules = join(paths.profileDir, 'node_modules')
  if (await isLink(nodeModules)) {
    const outcome = await ensureLink(join(store, 'profiles', 'portable', 'node_modules'), nodeModules, 'link')
    if (outcome.repaired !== undefined) changed += 1
  }
  return changed
}

/**
 * Remove one workspace home without touching the shared payload.
 *
 * `fsp.rm` unlinks a junction instead of following it, so the shared plugin tree
 * and attachment cache survive. Everything that identifies the workspace
 * (credentials, memory, profile overlay) is inside the home and IS deleted —
 * callers must warn the user about that before calling this.
 */
export async function removeWorkspaceHome(paths) {
  await removeTree(paths.homeDir)
}

/**
 * Bytes that a shared link would otherwise duplicate per workspace.
 *
 * Reported to the user so "shared" is a number, not a promise: on a volume whose
 * shared store is empty this is 0 and nothing is really being saved yet.
 */
export async function sharedPayloadSize(root) {
  const store = sharedStoreOf(root)
  if (!(await isDirectory(store))) return 0
  let total = 0
  for (const entry of await listDir(store)) {
    if (!entry.isDirectory || PRIVATE_DIRS.includes(entry.name)) continue
    total += await countTree(entry.path)
  }
  const nodeModules = join(store, 'profiles', 'portable', 'node_modules')
  if (await lstatOrUndefined(nodeModules)) total += await countTree(nodeModules)
  return total
}
