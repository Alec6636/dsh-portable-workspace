#!/usr/bin/env node
/**
 * Locate where a portable instance persists the GUI's model choice.
 *
 * Verifying criterion 1 ("the model you pick does not snap back to
 * deepseek-flash") needs two facts that are not documented anywhere obvious:
 * which service stores the choice, and which RPC the GUI calls to change it.
 * Both live in the packages shipped inside `resources/app.asar`.
 *
 * This script only READS the archive; it never writes. It opens the archive
 * once and seeks per file, because `readAsarFile` re-opens and re-parses the
 * header for every call — fine for one lookup, unusable for a full-text sweep
 * over ~100k files.
 *
 *   node scripts/find-model-service.mjs <path-to-app.asar> [needle ...]
 *
 * With no needle it searches `agent-default-model`. `--limit N` caps how many
 * matched files get their source printed; `--context N` sets the surrounding
 * line count.
 *
 * @module dsh-portable-workspace/scripts/find-model-service
 */

import { open } from 'node:fs/promises'
import { listAsarFiles, readAsarHeader } from '../lib/asar.js'
import { argv } from 'node:process'

const args = argv.slice(2)
const flag = (name, fallback) => {
  const index = args.indexOf(name)
  return index === -1 ? fallback : Number(args[index + 1])
}
const asarPath = args.find((arg, index) => !arg.startsWith('--') && !args[index - 1]?.startsWith('--'))
if (asarPath === undefined) {
  console.error('usage: node scripts/find-model-service.mjs <app.asar> [needle ...] [--limit N] [--context N]')
  process.exit(2)
}
const skipNext = new Set()
for (const name of ['--limit', '--context']) {
  const index = args.indexOf(name)
  if (index !== -1) skipNext.add(args[index + 1])
}
const needles = args.slice(args.indexOf(asarPath) + 1).filter((arg) => !arg.startsWith('--') && !skipNext.has(arg))
const search = needles.length > 0 ? needles : ['agent-default-model']
const limit = flag('--limit', 8)
const contextLines = flag('--context', 8)

const files = await listAsarFiles(asarPath)
const header = await readAsarHeader(asarPath)
if (header === undefined) {
  console.error(`cannot read asar header: ${asarPath}`)
  process.exit(2)
}

/** Body blob starts after the header block: 8 + payloadSize from the prefix. */
const PROBE = Buffer.alloc(16)
const handle = await open(asarPath, 'r')
let base
try {
  await handle.read(PROBE, 0, 16, 0)
  base = 8 + PROBE.readUInt32LE(4)
} finally {
  // kept open for the sweep; closed at the end
}

/** Resolve the header node for one path. */
function nodeOf(relativePath) {
  let node = header
  for (const segment of relativePath.split('/').filter((segment) => segment !== '')) {
    if (node == null || typeof node !== 'object') return undefined
    node = node.files?.[segment]
    if (node === undefined) return undefined
  }
  return node != null && typeof node === 'object' && node.offset !== undefined ? node : undefined
}

console.log(`archive: ${asarPath}`)
console.log(`files: ${files.size}`)

const TEXT = /\.(?:js|mjs|cjs|ts|mts|json|yml|yaml)$/i
const candidates = [...files].filter((file) => TEXT.test(file))
console.log(`text candidates: ${candidates.length}`)

const hits = []
let scanned = 0
let unreadable = 0
const started = Date.now()
try {
  for (const file of candidates) {
    scanned += 1
    const node = nodeOf(file)
    if (node === undefined) {
      unreadable += 1
      continue
    }
    const offset = typeof node.offset === 'string' ? Number(node.offset) : node.offset
    const size = typeof node.size === 'number' ? node.size : Number(node.size ?? 0)
    if (!Number.isFinite(offset) || !Number.isFinite(size) || size <= 0) {
      unreadable += 1
      continue
    }
    // A 200 MB source body cannot contain a useful 30-char needle we would
    // print anyway; cap so one huge bundle does not dominate the run.
    const readSize = Math.min(size, 8 * 1024 * 1024)
    const body = Buffer.alloc(readSize)
    await handle.read(body, 0, readSize, base + offset)
    const text = body.toString('utf8')
    const matched = search.filter((needle) => text.includes(needle))
    if (matched.length > 0) hits.push({ file, matched, text })
    if (scanned % 5000 === 0) {
      console.log(`  scanned ${scanned}/${candidates.length} (${hits.length} hits, ${((Date.now() - started) / 1000).toFixed(0)}s)`)
    }
  }
} finally {
  await handle.close().catch(() => undefined)
}

console.log(`scanned ${scanned} files, ${unreadable} unreadable, ${hits.length} hits, ${((Date.now() - started) / 1000).toFixed(1)}s`)
console.log('')
console.log(`hit files: ${hits.map((hit) => hit.file).join('\n            ')}`)
console.log('')

for (const hit of hits.slice(0, limit)) {
  console.log(`=== ${hit.file}  [${hit.matched.join(', ')}]  ${hit.text.length} chars`)
  const lines = hit.text.split(/\r?\n/)
  const shown = new Set()
  for (let i = 0; i < lines.length; i += 1) {
    if (!search.some((needle) => lines[i].includes(needle))) continue
    const from = Math.max(0, i - contextLines)
    const to = Math.min(lines.length, i + contextLines + 1)
    for (let j = from; j < to; j += 1) {
      if (shown.has(j)) continue
      shown.add(j)
      console.log(`${String(j + 1).padStart(6)}| ${lines[j].slice(0, 300)}`)
    }
    console.log('      | …')
  }
  console.log('')
}
