import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildIndex, cachePath, CACHE_VERSION } from '../lib/store.js'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-memory-'))
  process.env.DSH_HOME = path.join(root, '.dsh-home')
  fs.mkdirSync(path.join(root, 'src', 'lib'), { recursive: true })
  fs.mkdirSync(path.join(root, 'node_modules', 'x'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'a.ts'), 'export function alpha() {}\nexport class Beta {}\n')
  fs.writeFileSync(path.join(root, 'src', 'lib', 'b.py'), 'def gamma(x):\n    return x\n')
  fs.writeFileSync(path.join(root, 'node_modules', 'x', 'ignored.js'), 'export function nope() {}\n')
  fs.writeFileSync(path.join(root, '.gitignore'), 'build/\n*.log\n')
  fs.writeFileSync(path.join(root, 'debug.log'), 'export function notIndexed() {}\n')
  return root
}

test('buildIndex collects files, skips ignored, extracts symbols', async () => {
  const root = fixture()
  const index = await buildIndex(root)
  const rels = index.files.map((f) => f.rel).sort()
  assert.deepEqual(rels.filter((r) => r.includes('ignored')), [])
  assert.deepEqual(rels.filter((r) => r.endsWith('.log')), [])
  const names = index.files.flatMap((f) => f.symbols.map((s) => s.name))
  assert.ok(names.includes('alpha'))
  assert.ok(names.includes('Beta'))
  assert.ok(names.includes('gamma'))
  assert.ok(!names.includes('nope'))
})

test('buildIndex reuses cache for unchanged files', async () => {
  const root = fixture()
  await buildIndex(root)
  const second = await buildIndex(root)
  assert.equal(second.stats.parsed, 0)
  assert.equal(second.stats.reused, second.stats.files)
})

test('buildIndex re-parses a touched file only', async () => {
  const root = fixture()
  await buildIndex(root)
  const target = path.join(root, 'src', 'a.ts')
  fs.writeFileSync(target, 'export function alpha() {}\nexport class Beta {}\nexport function delta() {}\n')
  const future = new Date(Date.now() + 5000)
  fs.utimesSync(target, future, future)
  const third = await buildIndex(root)
  assert.equal(third.stats.parsed, 1)
  const names = third.files.flatMap((f) => f.symbols.map((s) => s.name))
  assert.ok(names.includes('delta'))
})

test('cache file is versioned json', async () => {
  const root = fixture()
  await buildIndex(root)
  const data = JSON.parse(fs.readFileSync(cachePath(root), 'utf8'))
  assert.equal(data.version, CACHE_VERSION)
  assert.ok(Array.isArray(data.files))
})
test('a cache written by an older version is discarded and Unicode symbols are re-extracted', async () => {
  const root = fixture()
  fs.writeFileSync(path.join(root, 'src', 'cjk.ts'), 'export function 处理数据() {}\nexport class 用户服务 {}\n')
  await buildIndex(root)
  // Simulate a v0.4 index: version 3, with the Unicode file cached as an empty record.
  const file = cachePath(root)
  const stale = JSON.parse(fs.readFileSync(file, 'utf8'))
  stale.version = 3
  for (const entry of stale.files) {
    if (entry.rel === 'src/cjk.ts') entry.symbols = []
  }
  fs.writeFileSync(file, JSON.stringify(stale))
  const rebuilt = await buildIndex(root)
  assert.equal(rebuilt.version, CACHE_VERSION)
  assert.notEqual(rebuilt.version, 3)
  assert.equal(rebuilt.stats.parsed, rebuilt.stats.files)
  const cjk = rebuilt.files.find((f) => f.rel === 'src/cjk.ts')
  assert.deepEqual(cjk.symbols.map((s) => s.name).sort(), ['处理数据', '用户服务'].sort())
})
