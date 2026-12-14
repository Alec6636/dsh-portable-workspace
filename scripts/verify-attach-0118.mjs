/**
 * 0.1.18 verification: a backup can carry the shared attachment payload, and a
 * restore puts it back so the workspace's `home/attachments` junction resolves
 * to real bytes again.
 *
 * Runs entirely inside a throwaway root under the given `--root`, so it never
 * touches a real volume.
 *
 *   node scripts/verify-attach-0118.mjs --root G:/_pw0118_test/run1
 */
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'

import { ensurePortableRoot, createWorkspace, workspacePaths, createBackup, applyBackup, readWorkspace } from '../lib/workspace.js'
import { ensureWorkspaceHome, sharedStoreOf } from '../lib/home.js'
import { isDirectory, readLink, exists, removeTree, ensureDir, writeText } from '../lib/fsx.js'

const args = process.argv.slice(2)
const rootArg = args.includes('--root') ? args[args.indexOf('--root') + 1] : ''
if (rootArg === '') {
  console.error('用法：node scripts/verify-attach-0118.mjs --root <临时根目录>')
  process.exit(2)
}
const root = rootArg.replace(/\//g, '\\')

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : '  — ' + detail}`)
}

async function seedAttachment(store, rel, text) {
  const file = join(store, 'attachments', ...rel.split('/'))
  await ensureDir(join(file, '..'))
  await writeText(file, text)
  return file
}

async function main() {
  await removeTree(root).catch(() => undefined)
  await ensurePortableRoot(root)
  const store = sharedStoreOf(root)
  const layout = { store }

  // Two content-addressed-looking objects, one of them nested two levels deep
  // the way the real v1/objects/<xx>/<hash> layout is.
  const a = await seedAttachment(layout.store, 'v1/objects/ab/abcdef.png', 'payload-a')
  const b = await seedAttachment(layout.store, 'v1/file-objects/ab/abcdef.json', '{"name":"a.png"}')

  const created = await createWorkspace(root, { name: 'attach-test' })
  const paths = created.paths ?? workspacePaths(root, created.manifest.id)
  const id = created.manifest.id
  await ensureWorkspaceHome(root, paths)

  check('workspace home has an attachments junction',
    (await readLink(join(paths.homeDir, 'attachments'))) !== undefined,
    String(await readLink(join(paths.homeDir, 'attachments'))))

  // --- 1. manual backup includes the payload -------------------------------
  const withAttach = await createBackup(root, id, paths, { kind: 'manual', attachments: true })
  check('backup records attachments mode=full', withAttach.attachments?.mode === 'full',
    JSON.stringify(withAttach.attachments))
  check('backup counts both objects', withAttach.attachments?.files === 2,
    `${withAttach.attachments?.files} files`)
  check('backup archive exists', await exists(withAttach.dir), withAttach.dir)
  check('backup is a single zip', withAttach.zip === true)

  // --- 2. automatic-style backup omits it ---------------------------------
  const withoutAttach = await createBackup(root, id, paths, { kind: 'manual', attachments: false })
  check('backup without attachments records mode=none', withoutAttach.attachments?.mode === 'none',
    JSON.stringify(withoutAttach.attachments))

  // --- 3. wipe the store, then restore: payload must come back ------------
  const storeAttach = join(store, 'attachments')
  await removeTree(storeAttach)
  check('store wiped', !(await exists(storeAttach)))

  const manifest = (await readWorkspace(root, id)).manifest
  const restored = await applyBackup(withAttach.dir, paths, manifest)
  check('restore reports attachments restored', (restored.attachments?.files ?? 0) === 2,
    JSON.stringify(restored.attachments))
  check('object a is back on disk', await exists(join(storeAttach, 'v1', 'objects', 'ab', 'abcdef.png')))
  check('object b is back on disk', await exists(join(storeAttach, 'v1', 'file-objects', 'ab', 'abcdef.json')))
  check('object a bytes intact',
    (await fsp.readFile(join(storeAttach, 'v1', 'objects', 'ab', 'abcdef.png'), 'utf8')) === 'payload-a')
  check('workspace home attachments resolves again',
    await isDirectory(join(paths.homeDir, 'attachments')))
  check('that directory holds the restored object',
    await exists(join(paths.homeDir, 'attachments', 'v1', 'objects', 'ab', 'abcdef.png')))

  // --- 4. restoring again must not rewrite what is already there ----------
  const target = join(storeAttach, 'v1', 'objects', 'ab', 'abcdef.png')
  const before = (await fsp.stat(target)).ino
  const again = await applyBackup(withAttach.dir, paths, manifest)
  const after = (await fsp.stat(target)).ino
  check('re-restore leaves existing objects alone', before === after,
    `ino ${before} -> ${after}, copied ${again.attachments?.files ?? 0}`)
  check('re-restore reports nothing new to write', (again.attachments?.files ?? -1) === 0)

  // --- 5. an old backup with no attachments field still restores ----------
  await seedAttachment(layout.store, 'v1/objects/cd/cdcdef.png', 'payload-c')
  const legacy = await createBackup(root, id, paths, { kind: 'manual', attachments: false })
  // Strip the field to imitate a 0.1.17 archive.
  const meta = JSON.parse(await fsp.readFile(legacy.dir.replace(/\.zip$/, '.json'), 'utf8'))
  delete meta.attachments
  await fsp.writeFile(legacy.dir.replace(/\.zip$/, '.json'), JSON.stringify(meta))
  const legacyRestore = await applyBackup(legacy.dir, paths, manifest)
  check('legacy backup restores without touching attachments', legacyRestore.ok === true
    && (legacyRestore.attachments?.files ?? 0) === 0)
  check('legacy restore keeps the store intact', await exists(join(storeAttach, 'v1', 'objects', 'cd', 'cdcdef.png')))

  const failed = results.filter((r) => !r.ok)
  console.log(`\n=== 汇总：${results.length - failed.length}/${results.length} 通过 ===`)
  if (failed.length > 0) {
    for (const f of failed) console.log(`  FAILED: ${f.name} ${f.detail}`)
    process.exit(1)
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
