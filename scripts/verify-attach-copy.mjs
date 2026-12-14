/**
 * 0.1.18 copy-mode check: on a volume that cannot do directory links
 * (exFAT / FAT32), `home/attachments` is a real directory and its bytes already
 * travel inside `workspace/`. The archive must therefore NOT also mirror the
 * shared store — that would put the same payload in twice.
 *
 * Forces the copy mode through `ensureWorkspaceHome({ sharedMode: 'copy' })`,
 * which is exactly the branch a real exFAT drive takes.
 *
 *   node scripts/verify-attach-copy.mjs --root G:/_pw0118_test/copy1
 */
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'

import { ensurePortableRoot, createWorkspace, createBackup, applyBackup, readWorkspace } from '../lib/workspace.js'
import { ensureWorkspaceHome, sharedStoreOf } from '../lib/home.js'
import { exists, removeTree, ensureDir, writeText, isLink, isDirectory } from '../lib/fsx.js'

const args = process.argv.slice(2)
const rootArg = args.includes('--root') ? args[args.indexOf('--root') + 1] : ''
if (rootArg === '') {
  console.error('用法：node scripts/verify-attach-copy.mjs --root <临时根目录>')
  process.exit(2)
}
const root = rootArg.replace(/\//g, '\\')

let failed = 0
function check(name, ok, detail = '') {
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : '  — ' + detail}`)
}

async function main() {
  await removeTree(root).catch(() => undefined)
  await ensurePortableRoot(root)
  const store = sharedStoreOf(root)

  // Seed the store the way a link-mode volume would have it, so there is
  // something the naive implementation would double-count.
  const storeObj = join(store, 'attachments', 'v1', 'objects', 'ab', 'store-only.png')
  await ensureDir(join(storeObj, '..'))
  await writeText(storeObj, 'store-payload')

  const created = await createWorkspace(root, { name: 'copy-test' })
  const paths = created.paths
  const id = created.manifest.id

  // Force copy mode: this is the exFAT branch.
  const seeded = await ensureWorkspaceHome(root, paths, { sharedMode: 'copy' })
  check('home seeded in copy mode', seeded.sharedMode === 'copy', String(seeded.sharedMode))
  const homeAttach = join(paths.homeDir, 'attachments')
  check('home/attachments is a real directory, not a link', !(await isLink(homeAttach)) && (await isDirectory(homeAttach)))

  // A file the user "uploaded" lands in its own home in copy mode.
  const ownFile = join(homeAttach, 'v1', 'objects', 'cd', 'own.png')
  await ensureDir(join(ownFile, '..'))
  await writeText(ownFile, 'own-payload')

  // --- the archive must carry the workspace copy once, not twice -----------
  const snap = await createBackup(root, id, paths, { kind: 'manual', attachments: true })
  check('copy-mode backup skips the shared mirror', snap.attachments?.mode === 'none',
    JSON.stringify(snap.attachments))

  // The upload really is inside workspace/ (it is a plain file there).
  const zipBytes = (await fsp.stat(snap.dir)).size
  check('archive stays small (no 682 MB double count)', zipBytes < 5 * 1024 * 1024,
    `${(zipBytes / 1024).toFixed(0)} KB`)

  // --- restoring onto a fresh volume brings the upload back ----------------
  const manifest = (await readWorkspace(root, id)).manifest
  await removeTree(paths.dir)
  await removeTree(join(store, 'attachments'))
  const restored = await applyBackup(snap.dir, paths, manifest)
  check('restore reports no shared payload written', (restored.attachments?.files ?? -1) === 0,
    JSON.stringify(restored.attachments))
  check('the upload came back through workspace/', await exists(join(paths.homeDir, 'attachments', 'v1', 'objects', 'cd', 'own.png')))
  check('upload bytes intact',
    (await fsp.readFile(join(paths.homeDir, 'attachments', 'v1', 'objects', 'cd', 'own.png'), 'utf8')) === 'own-payload')
  check('no stray duplicate store was created',
    !(await exists(join(store, 'attachments', 'v1', 'objects', 'cd', 'own.png'))))

  console.log(`\n=== 汇总：${failed === 0 ? '全部通过' : failed + ' 项失败'} ===`)
  if (failed > 0) process.exit(1)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
