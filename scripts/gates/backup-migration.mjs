/**
 * Focused gate for the two data-plane blockers of 0.1.17:
 *   B3 — a backup/restore/migration must rebuild junctions, not lose them.
 *   B4 — a never-used volume must still share the plugin payload.
 * Run: node _gate-b3b4.mjs
 */
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { ensureWorkspaceHome, readHomeMarker, sharedStoreOf } from '../../lib/home.js'
import { ensureDir, isDirectory, isLink, readLink, writeText, removeTree, exists } from '../../lib/fsx.js'
import {
  applyBackup,
  createBackup,
  createWorkspace,
  ensurePortableRoot,
  migrateWorkspace,
  readWorkspace,
  workspacePaths,
} from '../../lib/workspace.js'

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`  [${ok ? 'PASS' : 'FAIL'}] ${name}${detail === '' ? '' : ` — ${detail}`}`)
}

const base = await fsp.mkdtemp(join(tmpdir(), 'pwp-gate-'))
const root = join(base, 'Portable-DSH')
const otherRoot = join(base, 'Portable-DSH-2')
await ensurePortableRoot(root)
await ensurePortableRoot(otherRoot)

// The volume gets a shared store the way a used stick has one, but WITHOUT a
// pre-created node_modules: that is exactly the fresh-volume shape of B4.
const store = sharedStoreOf(root)
await ensureDir(join(store, 'attachments'))
await writeText(join(store, '.credentials.yaml'), 'workspace: shared\n  account/shared: token-shared\n')
await writeText(join(store, 'attachments', 'photo.png'), 'x'.repeat(4096))

console.log('=== B4 — a fresh volume shares the plugin payload ===')
const a = await createWorkspace(root, { name: 'A', password: '', hint: '' })
const homeA = await ensureWorkspaceHome(root, a.paths)
check('A 播种成功', homeA.seeded === true)
check('A 的 attachments 是链接', await isLink(join(a.paths.homeDir, 'attachments')))
check('A 的 node_modules 是链接（卷上没有预置实体也要能建）', await isLink(join(a.paths.profileDir, 'node_modules')),
  await readLink(join(a.paths.profileDir, 'node_modules')).catch(() => 'none'))
check('卷级 store 里出现了共享 node_modules', await isDirectory(join(store, 'profiles', 'portable', 'node_modules')))

const b = await createWorkspace(root, { name: 'B', password: '', hint: '' })
const homeB = await ensureWorkspaceHome(root, b.paths)
check('B 播种成功', homeB.seeded === true)
const linkB = await readLink(join(b.paths.profileDir, 'node_modules')).catch(() => undefined)
check('B 与 A 指向同一份插件实体', linkB !== undefined && linkB.toLowerCase().includes('support'),
  String(linkB))
check('B 没有落一份实体 node_modules', await isLink(join(b.paths.profileDir, 'node_modules')))

console.log('\n=== B3a — a backup keeps links as links, a restore rebuilds them ===')
const backup = await createBackup(root, a.manifest.id, a.paths)
check('备份不把链接物化（文件数很少）', backup.files < 20, `files=${backup.files}`)
// Break the layout on purpose: wipe the target workspace and restore into it.
await removeTree(join(a.paths.homeDir, 'attachments')).catch(() => undefined)
await removeTree(a.paths.dir).catch(() => undefined)
await ensureDir(a.paths.dir)
const targetA = workspacePaths(root, a.manifest.id)
const restored = await applyBackup(backup.dir, targetA, a.manifest)
check('恢复返回 link 重建计数', typeof restored.links === 'number', `links=${restored.links}`)
check('恢复后 attachments 目录存在', await exists(join(targetA.homeDir, 'attachments')))
check('恢复后 attachments 是链接（不是消失）', await isLink(join(targetA.homeDir, 'attachments')))
check('恢复后 attachments 能读到共享 payload',
  await exists(join(targetA.homeDir, 'attachments', 'photo.png')))

console.log('\n=== B3b — migrating to another volume rebinds the links ===')
const migrated = await migrateWorkspace(root, b.manifest.id, otherRoot, { move: false })
const toPaths = migrated.toPaths
check('迁移后 home 里有 attachments', await exists(join(toPaths.homeDir, 'attachments')))
check('迁移后 attachments 是链接', await isLink(join(toPaths.homeDir, 'attachments')))
check('迁移后 node_modules 是链接', await isLink(join(toPaths.profileDir, 'node_modules')))
const movedLink = await readLink(join(toPaths.profileDir, 'node_modules')).catch(() => undefined)
check('迁移后链接指向目标卷而不是源卷',
  movedLink !== undefined && movedLink.toLowerCase().includes('portable-dsh-2'), String(movedLink))
const attLink = await readLink(join(toPaths.homeDir, 'attachments')).catch(() => undefined)
check('迁移后 attachments 链接也指向目标卷',
  attLink !== undefined && attLink.toLowerCase().includes('portable-dsh-2'), String(attLink))

console.log('\n=== H2 — a copy-mode decision sticks ===')
const copyRoot = join(base, 'Portable-Copy')
await ensurePortableRoot(copyRoot)
const c = await createWorkspace(copyRoot, { name: 'C', password: '', hint: '' })
await ensureWorkspaceHome(copyRoot, c.paths, { sharedMode: 'copy' })
const marker1 = await readHomeMarker(c.paths)
check('首次记录 copy 模式', marker1?.sharedMode === 'copy', String(marker1?.sharedMode))
// A later open must NOT silently upgrade the volume back to link mode.
await ensureWorkspaceHome(copyRoot, c.paths)
const marker2 = await readHomeMarker(c.paths)
check('二次打开仍保持 copy（不被无条件改写）', marker2?.sharedMode === 'copy', String(marker2?.sharedMode))

const failed = results.filter((row) => !row.ok)
console.log(`\n=== 汇总：${results.length - failed.length}/${results.length} 通过 ===`)
if (failed.length > 0) {
  for (const row of failed) console.log(`  FAILED: ${row.name} — ${row.detail}`)
  process.exitCode = 1
}
console.log(`\n测试根保留供审计：${base}`)
