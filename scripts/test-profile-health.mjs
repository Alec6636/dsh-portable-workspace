/**
 * Standalone regression tests for profile health inspection and transactional
 * pnpm operations. Uses a fake pnpm entry in a temporary directory, so the
 * suite is offline, fast and never touches a real portable workspace.
 *
 *   node scripts/test-profile-health.mjs
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  activateBundles,
  inspectProfileHealth,
  installPlugins,
  installedPackages,
  repairProfile,
  runPnpmTransaction,
} from '../lib/profile.js'

const FAKE_PNPM = `const fs=require('fs'),path=require('path');
const argv=process.argv.slice(2);
const dir=path.resolve(argv[argv.indexOf('--dir')+1]);
const mode=process.env.FAKE_PNPM_MODE||'success';
const pkgPath=path.join(dir,'package.json');
const pkg=JSON.parse(fs.readFileSync(pkgPath,'utf8'));
const add=argv.includes('add');
const target=path.join(dir,'node_modules','demo-plugin');
if(mode==='fail'){
  fs.mkdirSync(target,{recursive:true});
  fs.writeFileSync(path.join(target,'package.json'),JSON.stringify({name:'demo-plugin',version:'1.0.0'}));
  if(add){pkg.dependencies=pkg.dependencies||{};pkg.dependencies['demo-plugin']='1.0.0';fs.writeFileSync(pkgPath,JSON.stringify(pkg,null,2)+'\\n')}
  console.error('simulated pnpm failure');process.exit(1);
}
if(mode==='corrupt'){
  fs.mkdirSync(target,{recursive:true});
  if(add){pkg.dependencies=pkg.dependencies||{};pkg.dependencies['demo-plugin']='1.0.0';fs.writeFileSync(pkgPath,JSON.stringify(pkg,null,2)+'\\n')}
  console.log('simulated broken tree');process.exit(0);
}
fs.mkdirSync(target,{recursive:true});
fs.writeFileSync(path.join(target,'package.json'),JSON.stringify({name:'demo-plugin',version:'1.0.0',dsh:{bundle:{patch:'./x.yml'}}},null,2)+'\\n');
if(add){pkg.dependencies=pkg.dependencies||{};pkg.dependencies['demo-plugin']='1.0.0';fs.writeFileSync(pkgPath,JSON.stringify(pkg,null,2)+'\\n')}
console.log('fake pnpm ok');
`

let fakePnpmPath
let fakeInstallation
let testRoot

test.before(async () => {
  testRoot = await mkdtemp(join(tmpdir(), 'dsh-profile-health-'))
  fakePnpmPath = join(testRoot, 'fake-pnpm.cjs')
  await writeFile(fakePnpmPath, FAKE_PNPM, 'utf8')
  fakeInstallation = { node: process.execPath, pnpm: fakePnpmPath }
})

test.after(async () => {
  await rm(testRoot, { recursive: true, force: true })
})

let sequence = 0
async function makeProfile(manifest = {}, setup = true) {
  const dir = join(testRoot, `profile-${++sequence}`)
  await mkdir(dir, { recursive: true })
  if (setup) {
    await writeFile(join(dir, 'package.json'), JSON.stringify({
      name: 'dsh-profile-test',
      private: true,
      dependencies: {},
      dsh: { profile: { bundles: [] } },
      ...manifest,
    }, null, 2), 'utf8')
    await mkdir(join(dir, 'node_modules'), { recursive: true })
  }
  return dir
}

async function addFakePlugin(dir, name, version = '1.0.0', { bundle = true, omitManifest = false } = {}) {
  const pkgDir = join(dir, 'node_modules', ...name.split('/'))
  await mkdir(pkgDir, { recursive: true })
  if (!omitManifest) {
    await writeFile(join(pkgDir, 'package.json'), JSON.stringify({
      name, version, ...(bundle ? { dsh: { bundle: { patch: './x.yml' } } } : {}),
    }, null, 2), 'utf8')
  }
}

const withMode = (mode, callback) => {
  const previous = process.env.FAKE_PNPM_MODE
  process.env.FAKE_PNPM_MODE = mode
  return Promise.resolve().then(callback).finally(() => {
    if (previous === undefined) delete process.env.FAKE_PNPM_MODE
    else process.env.FAKE_PNPM_MODE = previous
  })
}

test('uninitialized profile is normal, not broken', async () => {
  const dir = await makeProfile({}, false)
  const health = await inspectProfileHealth(dir)
  assert.equal(health.initialized, false)
  assert.equal(health.ok, true)
  assert.equal(health.status, 'healthy')
})

test('missing .modules.yaml is only a warning when the real tree is intact', async () => {
  const dir = await makeProfile({ dependencies: { 'demo-plugin': '1.0.0' }, dsh: { profile: { bundles: ['demo-plugin'] } } })
  await addFakePlugin(dir, 'demo-plugin')
  const health = await inspectProfileHealth(dir)
  assert.equal(health.ok, true)
  assert.equal(health.status, 'warning')
  assert.deepEqual(health.errors, [])
  assert.equal(health.metadata, 'missing')
  assert.equal(health.warnings[0].code, 'modules-metadata-missing')
  assert.equal(health.dependencies[0].installed, true)
  assert.equal(health.installed, undefined)
  // Healthy-with-warning must not trigger a destructive reinstall.
  const repaired = await repairProfile(fakeInstallation, dir)
  assert.equal(repaired.unchanged, true)
  assert.equal(repaired.ok, true)
})

test('missing declared package is an error even when package.json declares it', async () => {
  const dir = await makeProfile({ dependencies: { 'demo-plugin': '1.0.0' }, dsh: { profile: { bundles: ['demo-plugin'] } } })
  const health = await inspectProfileHealth(dir)
  assert.equal(health.ok, false)
  assert.equal(health.repairable, true)
  assert.ok(health.errors.some((item) => item.code === 'missing-dependency'))
  // Launcher-facing package inventory must not trust the declaration.
  const installed = await installedPackages({ profileDir: dir })
  assert.equal(installed.packages.has('demo-plugin'), false)
})

test('half-written package directory is corrupt and not treated as installed', async () => {
  const dir = await makeProfile({ dependencies: { 'demo-plugin': '1.0.0' }, dsh: { profile: { bundles: ['demo-plugin'] } } })
  await addFakePlugin(dir, 'demo-plugin', '1.0.0', { omitManifest: true })
  const health = await inspectProfileHealth(dir)
  assert.equal(health.ok, false)
  assert.equal(health.errors[0].code, 'corrupt-dependency')
  assert.equal(health.errors[0].name, 'demo-plugin')
  assert.equal((await installedPackages({ profileDir: dir })).packages.has('demo-plugin'), false)
})

test('malformed package manifest is repairable; enabled non-bundle is not', async () => {
  const dir = await makeProfile({ dependencies: { 'demo-plugin': '1.0.0' } })
  await addFakePlugin(dir, 'demo-plugin')
  await writeFile(join(dir, 'node_modules', 'demo-plugin', 'package.json'), '{bad json', 'utf8')
  assert.equal((await inspectProfileHealth(dir)).errors[0].code, 'corrupt-dependency')

  const other = await makeProfile({ dependencies: { 'demo-plugin': '1.0.0' }, dsh: { profile: { bundles: ['demo-plugin'] } } })
  await addFakePlugin(other, 'demo-plugin', '1.0.0', { bundle: false })
  const health = await inspectProfileHealth(other)
  assert.ok(health.errors.some((item) => item.code === 'bundle-manifest-missing'))
  assert.equal(health.repairable, false)
})

test('stale store metadata is a warning and temporary entries are reported', async () => {
  const dir = await makeProfile({ dependencies: { 'demo-plugin': '1.0.0' } })
  await addFakePlugin(dir, 'demo-plugin')
  await writeFile(join(dir, 'node_modules', '.modules.yaml'), [
    '"storeDir": "Z:/old/store"',
    '"virtualStoreDir": "Z:/old/profile/node_modules/.pnpm"',
    '',
  ].join('\n'), 'utf8')
  await mkdir(join(dir, 'node_modules', 'demo-plugin_tmp_123'), { recursive: true })
  const health = await inspectProfileHealth(dir)
  assert.equal(health.ok, true)
  assert.equal(health.metadata, 'stale')
  assert.ok(health.warnings.some((item) => item.code === 'modules-metadata-stale'))
  assert.ok(health.warnings.some((item) => item.code === 'temporary-residue'))
  assert.equal(await stat(join(dir, 'node_modules', '.modules.yaml')).then(() => true), true)
})

test('invalid root manifest is reported as unrepairable', async () => {
  const dir = await makeProfile({}, false)
  await writeFile(join(dir, 'package.json'), '{oops', 'utf8')
  const health = await inspectProfileHealth(dir)
  assert.equal(health.ok, false)
  assert.equal(health.manifestReadable, false)
  assert.equal(health.repairable, false)
  assert.equal(health.errors[0].code, 'manifest-invalid')
})

test('successful transaction builds a verified tree, activates inside it, and cleans backup', async () => {
  const dir = await makeProfile()
  await mkdir(join(dir, 'node_modules', 'old-package'), { recursive: true })
  await writeFile(join(dir, 'node_modules', 'old-package', 'marker.txt'), 'old', 'utf8')
  let hookSawPackage = false
  const result = await withMode('success', () => runPnpmTransaction(fakeInstallation, dir, ['add', 'demo-plugin@1.0.0'], {
    afterInstall: async ({ profileDir }) => {
      hookSawPackage = (await installedPackages({ profileDir })).packages.has('demo-plugin')
      await activateBundles(profileDir, ['demo-plugin'])
    },
  }))
  assert.equal(result.ok, true)
  assert.equal(result.code, 0)
  assert.equal(result.verified, true)
  assert.equal(result.rolledBack, false)
  assert.equal(hookSawPackage, true)
  assert.equal(result.health.ok, true)
  await assert.rejects(stat(join(dir, 'node_modules', 'old-package')))
  const manifest = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  assert.equal(manifest.dependencies['demo-plugin'], '1.0.0')
  assert.deepEqual(manifest.dsh.profile.bundles, ['demo-plugin'])
  assert.equal(await stat(join(dir, 'node_modules', 'demo-plugin', 'package.json')).then(() => true), true)
  await assert.rejects(stat(join(dir, '.dsh-pnpm.lock')))
  assert.deepEqual(await (await import('node:fs/promises')).readdir(dir).then((names) => names.filter((name) => name.startsWith('.dsh-pnpm-tx-'))), [])
})

test('pnpm non-zero exit restores the old tree and guarded profile files', async () => {
  const dir = await makeProfile({ dependencies: { 'old-package': '1.0.0' } })
  await mkdir(join(dir, 'node_modules', 'old-package'), { recursive: true })
  await writeFile(join(dir, 'node_modules', 'old-package', 'marker.txt'), 'old', 'utf8')
  await writeFile(join(dir, 'pnpm-lock.yaml'), 'original-lock\n', 'utf8')
  const oldManifest = await readFile(join(dir, 'package.json'), 'utf8')
  const result = await withMode('fail', () => runPnpmTransaction(fakeInstallation, dir, ['add', 'demo-plugin@1.0.0']))
  assert.equal(result.ok, false)
  assert.equal(result.code, 1)
  assert.equal(result.rolledBack, true)
  assert.match(result.output, /已回滚/)
  assert.equal(await readFile(join(dir, 'node_modules', 'old-package', 'marker.txt'), 'utf8'), 'old')
  await assert.rejects(stat(join(dir, 'node_modules', 'demo-plugin')))
  assert.equal(await readFile(join(dir, 'package.json'), 'utf8'), oldManifest)
  assert.equal(await readFile(join(dir, 'pnpm-lock.yaml'), 'utf8'), 'original-lock\n')
})

test('post-install integrity failure rolls back a code-0 partial install', async () => {
  const dir = await makeProfile({ dependencies: { 'old-package': '1.0.0' } })
  await mkdir(join(dir, 'node_modules', 'old-package'), { recursive: true })
  await writeFile(join(dir, 'node_modules', 'old-package', 'marker.txt'), 'old', 'utf8')
  const result = await withMode('corrupt', () => runPnpmTransaction(fakeInstallation, dir, ['add', 'demo-plugin@1.0.0']))
  assert.equal(result.ok, false)
  assert.equal(result.code, -3)
  assert.equal(result.rolledBack, true)
  assert.match(result.output, /完整性检查发现异常/)
  assert.equal(await readFile(join(dir, 'node_modules', 'old-package', 'marker.txt'), 'utf8'), 'old')
  assert.equal(await stat(join(dir, 'node_modules', 'demo-plugin')).then(() => true, () => false), false)
})

test('exception in activation hook rolls back installation', async () => {
  const dir = await makeProfile({ dependencies: { 'old-package': '1.0.0' } })
  await mkdir(join(dir, 'node_modules', 'old-package'), { recursive: true })
  await writeFile(join(dir, 'node_modules', 'old-package', 'marker.txt'), 'old', 'utf8')
  const result = await withMode('success', () => runPnpmTransaction(fakeInstallation, dir, ['add', 'demo-plugin@1.0.0'], {
    afterInstall: async () => { throw new Error('activation exploded') },
  }))
  assert.equal(result.ok, false)
  assert.equal(result.rolledBack, true)
  assert.match(result.output, /activation exploded/)
  assert.equal(await readFile(join(dir, 'node_modules', 'old-package', 'marker.txt'), 'utf8'), 'old')
  assert.equal(await stat(join(dir, 'node_modules', 'demo-plugin')).then(() => true, () => false), false)
})

test('interrupted transaction is detected and recovered before the next install', async () => {
  const dir = await makeProfile()
  const tx = join(dir, '.dsh-pnpm-tx-crash')
  await mkdir(join(tx, 'node_modules.backup', 'old-package'), { recursive: true })
  await mkdir(join(tx, 'files'), { recursive: true })
  await writeFile(join(tx, 'node_modules.backup', 'old-package', 'marker.txt'), 'old', 'utf8')
  await writeFile(join(tx, 'files', 'package.json'), await readFile(join(dir, 'package.json'), 'utf8'), 'utf8')
  await mkdir(join(dir, 'node_modules', 'demo-plugin'), { recursive: true })
  await writeFile(join(tx, 'journal.json'), JSON.stringify({
    version: 1, pid: 999999999, phase: 'installing', hadModules: true, originalFiles: { 'package.json': true, 'pnpm-lock.yaml': false },
  }), 'utf8')
  const broken = await inspectProfileHealth(dir)
  assert.equal(broken.ok, false)
  assert.ok(broken.errors.some((item) => item.code === 'interrupted-repair'))
  const result = await withMode('success', () => runPnpmTransaction(fakeInstallation, dir, ['add', 'demo-plugin@1.0.0']))
  assert.equal(result.ok, true, result.output)
  assert.equal(result.recovery.restored, 1)
  assert.equal(result.verified, true)
  await assert.rejects(stat(tx))
  await assert.rejects(stat(join(dir, 'node_modules', 'old-package')))
  assert.equal(await stat(join(dir, 'node_modules', 'demo-plugin', 'package.json')).then(() => true), true)
})

test('live lock refuses concurrent mutation; a dead-owner lock is reclaimed', async () => {
  const dir = await makeProfile()
  await mkdir(join(dir, 'node_modules', 'old-package'), { recursive: true })
  await writeFile(join(dir, 'node_modules', 'old-package', 'marker.txt'), 'old', 'utf8')
  await writeFile(join(dir, '.dsh-pnpm.lock'), JSON.stringify({ pid: process.pid, createdAt: Date.now(), action: 'install', token: 'live' }), 'utf8')
  const busy = await withMode('success', () => runPnpmTransaction(fakeInstallation, dir, ['add', 'demo-plugin@1.0.0']))
  assert.equal(busy.ok, false)
  assert.equal(busy.busy, true)
  assert.match(busy.output, /另一个任务/)
  assert.equal(await readFile(join(dir, 'node_modules', 'old-package', 'marker.txt'), 'utf8'), 'old')
  await writeFile(join(dir, '.dsh-pnpm.lock'), JSON.stringify({ pid: 999999999, createdAt: Date.now() - 1000, action: 'install', token: 'dead' }), 'utf8')
  const recovered = await withMode('success', () => runPnpmTransaction(fakeInstallation, dir, ['add', 'demo-plugin@1.0.0']))
  assert.equal(recovered.ok, true, recovered.output)
  await assert.rejects(stat(join(dir, '.dsh-pnpm.lock')))
})

test('repair rebuilds a broken tree and installPlugins activates its bundle atomically', async () => {
  const broken = await makeProfile({ dependencies: { 'demo-plugin': '1.0.0' }, dsh: { profile: { bundles: ['demo-plugin'] } } })
  const repaired = await withMode('success', () => repairProfile(fakeInstallation, broken))
  assert.equal(repaired.ok, true, repaired.output)
  assert.equal(repaired.verified, true)
  assert.equal(repaired.repaired, undefined)
  assert.equal(repaired.beforeHealth.ok, false)
  assert.equal(repaired.health.ok, true)

  const fresh = await makeProfile()
  const installed = await withMode('success', () => installPlugins(
    [{ name: 'demo-plugin', version: '1.0.0' }],
    { installation: fakeInstallation, profileDir: fresh },
  ))
  assert.equal(installed.code, 0, installed.output)
  assert.equal(installed.verified, true)
  assert.deepEqual(installed.installed, ['demo-plugin@1.0.0'])
  assert.deepEqual(installed.activated, ['demo-plugin'])
  const manifest = JSON.parse(await readFile(join(fresh, 'package.json'), 'utf8'))
  assert.deepEqual(manifest.dsh.profile.bundles, ['demo-plugin'])
  assert.equal((await inspectProfileHealth(fresh)).ok, true)
})
