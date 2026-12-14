/**
 * 0.1.18 real-scale check: build a throwaway root whose store is a HARD-LINK
 * mirror of the real 682 MB attachment store, then take and restore a backup
 * carrying it. Answers the two questions unit-scale tests cannot: how long the
 * backup really takes, and how big the archive really is.
 *
 *   node scripts/verify-attach-scale.mjs --root G:/_pw0118_test/scale --real G:/Portable-DSH
 */
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'

import { ensurePortableRoot, createWorkspace, workspacePaths, createBackup, applyBackup, readWorkspace } from '../lib/workspace.js'
import { ensureWorkspaceHome, sharedStoreOf } from '../lib/home.js'
import { mirrorTreeHardlinked, exists, removeTree, isDirectory } from '../lib/fsx.js'

const args = process.argv.slice(2)
const pick = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : '')
const root = pick('--root').replace(/\//g, '\\')
const realRoot = pick('--real').replace(/\//g, '\\')
if (root === '' || realRoot === '') {
  console.error('用法：node scripts/verify-attach-scale.mjs --root <临时根> --real <真实便携根>')
  process.exit(2)
}

const t0 = Date.now()
const lap = (label) => {
  const now = Date.now()
  console.log(`  [${((now - t0) / 1000).toFixed(1)}s] ${label}`)
}

async function main() {
  await removeTree(root).catch(() => undefined)
  await ensurePortableRoot(root)
  const store = sharedStoreOf(root)

  // Mirror the real payload in with hard links: ~2 s instead of a 682 MB copy,
  // and it is the same operation the backup itself performs.
  const realStore = join(sharedStoreOf(realRoot), 'attachments')
  lap('开始镜像真实附件库')
  const mirrored = await mirrorTreeHardlinked(realStore, join(store, 'attachments'))
  lap(`镜像完成：${mirrored.files} 文件 / ${(mirrored.bytes / 1048576).toFixed(0)} MB / 跳过 copy ${mirrored.copied}`)

  const created = await createWorkspace(root, { name: 'scale-test' })
  const paths = created.paths ?? workspacePaths(root, created.manifest.id)
  const id = created.manifest.id
  await ensureWorkspaceHome(root, paths)
  check('附件 junction 已建立', (await isDirectory(join(paths.homeDir, 'attachments'))) === true)

  function check(name, ok) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
  }

  lap('开始创建带附件的备份')
  const withAttach = await createBackup(root, id, paths, { kind: 'manual', attachments: true })
  lap(`备份完成：${withAttach.attachments?.files} 附件文件`)
  const zipBytes = (await fsp.stat(withAttach.dir)).size
  console.log(`  zip 体积: ${(zipBytes / 1048576).toFixed(0)} MB`)
  check('备份携带全部附件', withAttach.attachments?.files === mirrored.files)

  // Disk cost: a hard link adds no blocks, so the growth of the volume is the
  // archive alone. Report the archive against the payload it replaces.
  const ratio = zipBytes / (mirrored.bytes || 1)
  console.log(`  归档/原始 比例: ${ratio.toFixed(2)}x  （1.0 = 完全不可压缩，符合内容寻址的图片/文件）`)

  lap('清空附件库（模拟换到新盘）')
  await removeTree(join(store, 'attachments'))
  check('附件库已清空', !(await exists(join(store, 'attachments'))))

  const manifest = (await readWorkspace(root, id)).manifest
  lap('开始恢复')
  const restored = await applyBackup(withAttach.dir, paths, manifest)
  lap(`恢复完成：写入 ${restored.attachments?.files} 文件 / ${((restored.attachments?.bytes ?? 0) / 1048576).toFixed(0)} MB`)
  check('恢复回填了全部附件', restored.attachments?.files === mirrored.files)
  check('工作区附件目录可用', (await isDirectory(join(paths.homeDir, 'attachments'))) === true)

  // Clean the mirror by hand: the temp root holds hard links to the real store,
  // so leaving it behind would keep 2549 extra directory entries alive.
  lap('清理临时根')
  await removeTree(root).catch(() => undefined)
  lap('完成')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
