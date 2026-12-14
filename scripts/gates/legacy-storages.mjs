import { mkdtemp, rm, mkdir, writeFile, readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ensurePortableRoot, createWorkspace, workspacePaths } from '../../lib/workspace.js'
import { ensureWorkspaceHome } from '../../lib/home.js'

const root = await mkdtemp(join(tmpdir(), 'h4-'))
let pass = 0, fail = 0
const check = (name, ok, extra = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`) }

await ensurePortableRoot(root)
// 造一个卷级 support/home/storages，带一份「旧记忆」
const store = join(root, 'support', 'home')
await mkdir(join(store, 'storages', 'meow-memory'), { recursive: true })
await writeFile(join(store, 'storages', 'meow-memory', 'mem.db'), 'VOLUME-LEVEL')
await writeFile(join(store, 'storages', 'workspace.json'), '{"tables":{"workspaces":{}}}')

const created = await createWorkspace(root, { name: 'H4' })
const p = created.paths

check('storagesDir 在 home 内', p.storagesDir === join(p.homeDir, 'storages'), p.storagesDir)
check('legacyStoragesDir 指向旧位置', p.legacyStoragesDir === join(p.dir, 'storages'))

await ensureWorkspaceHome(root, p)
const memPath = join(p.homeDir, 'storages', 'meow-memory', 'mem.db')
let seededOk = false
try { seededOk = (await readFile(memPath, 'utf8')) === 'VOLUME-LEVEL' } catch {}
check('卷级 storages 被复制进 home/storages（未被 createWorkspace 的 ensureDir 挡掉）', seededOk)

// 再造一个 0.1.16 遗留：<ws>/storages 有自己写的 registry
const p2 = (await createWorkspace(root, { name: 'H4-legacy' })).paths
await mkdir(p2.legacyStoragesDir, { recursive: true })
await writeFile(join(p2.legacyStoragesDir, 'workspace.json'), '{"legacy":true}')
await writeFile(join(p2.legacyStoragesDir, 'mcp_connector.json'), '{"mcp":1}')
const r = await ensureWorkspaceHome(root, p2)
const regText = await readFile(join(p2.homeDir, 'storages', 'workspace.json'), 'utf8').catch(() => '')
check('0.1.16 遗留 storages 被导入 home/storages', regText.includes('legacy'), regText.slice(0, 40))
check('旧目录被归档而非删除', await stat(p2.legacyStoragesDir + '.0.1.16').then(() => true).catch(() => false))
check('旧目录本身已不在原位', await stat(p2.legacyStoragesDir).then(() => false).catch(() => true))

await rm(root, { recursive: true, force: true })
console.log(`\n=== 汇总：${pass}/${pass+fail} 通过 ===`)
