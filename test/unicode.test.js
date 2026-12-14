import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { extractSymbols } from '../lib/symbols.js'
import { tokenize, search, impact } from '../lib/search.js'

const names = (source, ext) => extractSymbols(source, ext).map((s) => s.name)

test('extractSymbols handles CJK and accented JS/TS identifiers', () => {
  assert.deepEqual(names('export function 处理数据() {}', '.js'), ['处理数据'])
  assert.deepEqual(names('export class 用户服务 {}', '.ts'), ['用户服务'])
  assert.deepEqual(names('const café = () => 1', '.js'), ['café'])
  assert.equal(extractSymbols('export function 处理数据() {}', '.js')[0].kind, 'function')
  assert.equal(extractSymbols('export class 用户服务 {}', '.ts')[0].kind, 'class')

  const sig = extractSymbols('export function 处理数据(a, b) {\n  return a + b\n}', '.js')[0]
  assert.equal(sig.signature, 'export function 处理数据(a, b) {')
})

test('extractSymbols handles Unicode Python identifiers without truncation', () => {
  const src = ['class 计算器:', '    def 计算总和(self, x):', '        return x', '', 'def café():', '    return 1'].join('\n')
  const syms = extractSymbols(src, '.py')
  assert.deepEqual(syms.map((s) => [s.name, s.kind]), [['计算器', 'class'], ['计算总和', 'method'], ['café', 'function']])
  assert.equal(syms[1].signature, 'def 计算总和(self, x):')
})

test('existing ASCII extraction behavior is intact', () => {
  assert.deepEqual(names('export function renderMap() {}', '.js'), ['renderMap'])
  assert.deepEqual(names('const caféX = () => 1', '.js'), ['caféX'])
  assert.deepEqual(names('def snake_case(x):\n    return x', '.py'), ['snake_case'])
  assert.deepEqual(tokenize('renderMap'), ['render', 'map'])
  assert.deepEqual(tokenize('search_report-tool'), ['search', 'report', 'tool'])
})

function fakeIndex(files) {
  return {
    root: '/repo',
    builtAt: 'now',
    stats: { symbols: files.reduce((n, f) => n + f.symbols.length, 0) },
    files,
  }
}

test('search finds CJK and accented symbols by name', () => {
  const index = fakeIndex([
    { rel: 'src/数据.ts', ext: '.ts', lines: 20, symbols: [
      { name: '处理数据', kind: 'function', line: 3, signature: 'export function 处理数据(x)' },
      { name: '用户服务', kind: 'class', line: 9, signature: 'export class 用户服务' },
      { name: 'café', kind: 'function', line: 15, signature: 'const café = () => 1' },
      { name: 'renderMap', kind: 'function', line: 18, signature: 'export function renderMap()' },
    ] },
  ])
  const cjk = search(index, '处理数据')
  assert.ok(cjk.hits.length >= 1)
  assert.equal(cjk.hits[0].name, '处理数据')
  assert.equal(cjk.hits[0].kind, 'function')
  const cafe = search(index, 'café')
  assert.equal(cafe.hits[0].name, 'café')
  const ascii = search(index, 'renderMap')
  assert.equal(ascii.hits[0].name, 'renderMap')
  // kind/scope filters still apply
  assert.deepEqual(search(index, '用户服务', { kind: 'class' }).hits.map((h) => h.name), ['用户服务'])
  assert.deepEqual(search(index, 'café', { pathPrefix: 'src' }).hits.map((h) => h.name), ['café'])
  assert.deepEqual(search(index, 'café', { pathPrefix: 'lib' }).hits, [])
  assert.equal(tokenize('处理数据').length, 1)
})

test('fuzzy search matches Unicode identifiers', () => {
  const index = fakeIndex([
    { rel: 'src/a.js', ext: '.js', lines: 4, symbols: [
      { name: '处理数据', kind: 'function', line: 1, signature: 'function 处理数据()' },
    ] },
  ])
  const r = search(index, '处理据')
  assert.equal(r.mode, 'fuzzy')
  assert.equal(r.hits[0].name, '处理数据')
})

test('impact finds whole-word Unicode references', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-repo-memory-unicode-'))
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  const lib = ['export function 处理数据(x) {', '  return x', '}', ''].join('\n')
  const app = ['import { 处理数据 } from "./lib.js"', 'const 总结果 = 处理数据(42)', 'const 其他 = 处理数据X(1)', '// 处理数据 说明', ''].join('\n')
  await fs.writeFile(path.join(root, 'lib.js'), lib, 'utf8')
  await fs.writeFile(path.join(root, 'app.js'), app, 'utf8')
  const index = fakeIndex([
    { rel: 'lib.js', ext: '.js', lines: 4, symbols: extractSymbols(lib, '.js') },
    { rel: 'app.js', ext: '.js', lines: 5, symbols: [] },
  ])
  index.root = root
  const r = await impact(index, '处理数据')
  assert.equal(r.error, undefined)
  assert.equal(r.definitions.length, 1)
  assert.equal(r.definitions[0].file, 'lib.js')
  const lines = r.references.map((x) => x.line)
  assert.deepEqual(lines, [1, 2, 4])
  assert.ok(r.references.every((x) => x.file === 'app.js'))
  assert.equal(r.totalReferences, 3)
  assert.equal(r.files, 1)
  // caféX is a different token from café
  const refs = await impact(index, 'café')
  assert.equal(refs.references.length, 0)
})
