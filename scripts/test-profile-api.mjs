/**
 * API-level regression for the 0.1.20 dependency health gate and repair route.
 * Runs in isolation with a temporary DSH_HOME and portable root. Uses the
 * bundled pnpm with one tiny local dependency, so no registry access is needed.
 *
 *   node scripts/test-profile-api.mjs
 */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const base = join(tmpdir(), `pw-health-api-${process.pid}`)
const root = join(base, 'Portable-DSH')
process.env.DSH_HOME = join(base, 'dsh-home')
const resources = process.env.DSH_INSTALL_ROOT || 'D:/Programs/DeepSeek Harness/resources'
let server

try {
  const { ensurePortableRoot, createWorkspace, readWorkspace } = await import('../lib/workspace.js')
  const { ensureWorkspaceHome } = await import('../lib/home.js')
  const { ensurePortableProfile } = await import('../lib/profile.js')
  const { ROUTE_PREFIX } = await import('../lib/constants.js')
  const { dispatch } = await import('../index.js')

  await ensurePortableRoot(root)
  const created = await createWorkspace(root, { name: '健康门禁回归测试', password: '' })
  const { paths, manifest } = created
  await ensureWorkspaceHome(root, paths)
  await ensurePortableProfile(paths)

  const fixture = join(base, 'fixture-dep')
  await mkdir(fixture, { recursive: true })
  await writeFile(join(fixture, 'package.json'), JSON.stringify({ name: 'fixture-dep', version: '1.0.0', main: 'index.js' }))
  await writeFile(join(fixture, 'index.js'), 'module.exports = 42\n')
  const profileFile = join(paths.profileDir, 'package.json')
  const profile = JSON.parse(await readFile(profileFile, 'utf8'))
  profile.dependencies = { 'fixture-dep': `file:${relative(paths.profileDir, fixture).replace(/\\/g, '/')}` }
  await writeFile(profileFile, JSON.stringify(profile, null, 2) + '\n')
  const keepFile = join(paths.sessionsDir, 'keep-me.txt')
  await mkdir(paths.sessionsDir, { recursive: true })
  await writeFile(keepFile, 'user data')

  const settings = { roots: [root], installationRoot: resources }
  const ctx = { get: () => undefined, effect: () => {}, inject: () => {} }
  server = createServer((req, res) => {
    dispatch(ctx, settings, {}, req, res).catch((error) => {
      res.statusCode = 500
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ ok: false, message: String(error?.stack ?? error) }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}${ROUTE_PREFIX}`
  const request = async (route, body) => {
    const response = await fetch(`${baseUrl}${route}`, body === undefined
      ? {}
      : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    return { status: response.status, json: await response.json() }
  }

  // 1. Read-only state reports the incomplete tree, without writing to it.
  const beforeManifest = await readFile(profileFile, 'utf8')
  const state1 = await request('/state')
  assert.equal(state1.status, 200)
  const ws1 = state1.json.volumes.find((v) => v.root.toLowerCase() === root.toLowerCase()).workspaces.find((w) => w.id === manifest.id)
  assert.equal(ws1.health.ok, false)
  assert.equal(ws1.health.status, 'broken')
  assert.equal(ws1.health.repairable, true)
  assert.ok(ws1.health.errors.some((item) => item.code === 'missing-dependency' && item.name === 'fixture-dep'))
  assert.equal(await readFile(profileFile, 'utf8'), beforeManifest, 'health probe must be read-only')

  // 2. Prepare refuses to launch, returning the structured health details.
  const blocked = await request('/prepare', { root, id: manifest.id })
  assert.equal(blocked.json.ok, false)
  assert.equal(blocked.json.stage, 'profile-damaged')
  assert.equal(blocked.json.health.repairable, true)

  // 3. Repair rebuilds the tree, verifies it, and preserves sessions/settings.
  const repaired = await request('/repair', { root, id: manifest.id })
  assert.equal(repaired.status, 200)
  assert.equal(repaired.json.ok, true, repaired.json.output)
  assert.equal(repaired.json.verified, true)
  assert.equal(repaired.json.health.ok, true)
  assert.equal(JSON.parse(await readFile(join(paths.profileDir, 'node_modules', 'fixture-dep', 'package.json'), 'utf8')).version, '1.0.0')
  assert.equal(await readFile(keepFile, 'utf8'), 'user data')
  const afterProfile = JSON.parse(await readFile(profileFile, 'utf8'))
  assert.deepEqual(afterProfile.dsh, profile.dsh)
  assert.ok(afterProfile.dependencies['fixture-dep'], 'declared dependency must survive repair')

  // 4. State recovers and prepare can pass the gate again.
  const state2 = await request('/state')
  const ws2 = state2.json.volumes.find((v) => v.root.toLowerCase() === root.toLowerCase()).workspaces.find((w) => w.id === manifest.id)
  assert.equal(ws2.health.ok, true)
  assert.equal(ws2.health.status, 'healthy')
  const ready = await request('/prepare', { root, id: manifest.id })
  assert.equal(ready.json.ok, true, JSON.stringify(ready.json))
  assert.equal(ready.json.profileReady, true)
  assert.notEqual(ready.json.stage, 'profile-damaged')

  // 5. A healthy tree is left untouched by a second repair.
  const noop = await request('/repair', { root, id: manifest.id })
  assert.equal(noop.json.ok, true)
  assert.equal(noop.json.code, 0)
  assert.equal(noop.json.verified, true)
  assert.equal((await readWorkspace(root, manifest.id)).manifest.id, manifest.id)

  console.log('✔ API health gate, repair, recovery and data preservation passed')
} finally {
  await new Promise((resolve) => server === undefined ? resolve() : server.close(resolve))
  await rm(base, { recursive: true, force: true }).catch(() => {})
}
