// Renders the two host warnings through the client translator in English UI
// mode by extracting HOST_TEXT_EN from client.js (no DOM needed).
import { readFile } from 'node:fs/promises'
const src = await readFile(new URL('../../client.js', import.meta.url), 'utf8')
const lines = src.split(/\r?\n/)
const openLine = lines.findIndex((line) => line.includes('const HOST_TEXT_EN = ['))
if (openLine < 0) throw new Error('HOST_TEXT_EN not found')
let closeLine = -1
for (let i = openLine + 1; i < lines.length; i += 1) {
  if (lines[i].trim() === ']') { closeLine = i; break }
}
if (closeLine < 0) throw new Error('HOST_TEXT_EN end not found')
const body = lines.slice(openLine, closeLine + 1).join('\n').replace('const HOST_TEXT_EN = ', '')

const HOST_TEXT_EN = eval(body)
const exact = HOST_TEXT_EN.filter((r) => typeof r[0] === 'string').slice().sort((a, b) => b[0].length - a[0].length)
const translate = (v) => { let out = v; for (const [f, t] of exact) if (out.includes(f)) out = out.split(f).join(t); return out }
function serverText(text) {
  const str = String(text ?? '')
  if (str === '') return str
  for (const rule of HOST_TEXT_EN) {
    if (typeof rule[0] === 'string') { if (str === rule[0]) return rule[1] }
    else if (rule[0].test(str)) return translate(str.replace(rule[0], rule[1]))
  }
  return translate(str)
}
const samples = [
  '这个盘不支持目录链接（NTFS 才支持），插件与附件会在每个工作区各存一份，占用明显更大。',
  '共享数据缺失：attachments、profiles/portable/node_modules。这些目录在卷上的实体已不存在，本次以空目录启动。',
]
let bad = 0
for (const s of samples) {
  const out = serverText(s)
  const leaks = /[\u4e00-\u9fff]/.test(out)
  if (leaks) bad += 1
  console.log(leaks ? 'LEAK' : 'OK  ', out)
}
console.log(bad === 0 ? 'I18N OK' : `I18N FAIL ${bad}`)
