/**
 * Config schema + row options reaching the indexer: limits, extra ignores,
 * and per-config in-flight keys.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, Config } from '../index.js'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-mem-config-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.mkdirSync(path.join(root, 'generated'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'a.js'), 'export function alpha() { return 1 }\n')
  fs.writeFileSync(path.join(root, 'src', 'b.js'), 'export function gamma() { return 2 }\n')
  fs.writeFileSync(path.join(root, 'generated', 'v.js'), 'export function beta() { return 3 }\n')
  return root
}

async function register(root, config = {}) {
  const tools = []
  const ctx = {
    tools: { register: (tool) => tools.push(tool) },
    workingDirectory: { ensure: async () => root },
    logger: { debug: () => {} },
  }
  await apply(ctx, { defineTool: (definition) => definition, ...config })
  const call = (name, args = {}) => tools.find((t) => t.name === name).execute(args, { agent: { id: 'config-test' } })
  return { tools, call }
}

test('Config schema fills defaults and accepts overrides', () => {
  assert.deepEqual(Config({}), { maxFiles: 20000, maxFileBytes: 524288, respectGitignore: true, extraIgnoreDirs: [] })
  assert.equal(Config({ maxFiles: 50 }).maxFiles, 50)
  assert.deepEqual(Config({ extraIgnoreDirs: ['tmp', 'generated'] }).extraIgnoreDirs, ['tmp', 'generated'])
})

test('defaults index every supported source file', async () => {
  const root = fixture()
  try {
    const { tools, call } = await register(root)
    assert.equal(tools.length, 8)
    for (const name of ['alpha', 'gamma', 'beta']) {
      assert.ok((await call('repo_search', { query: name })).includes(name), name + ' indexed')
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('maxFiles and maxFileBytes from config reach the indexer', async () => {
  const root = fixture()
  try {
    const limited = await register(root, { maxFiles: 1 })
    // Files are sorted by repository-relative path: generated/v.js comes first, then src/a.js and src/b.js.
    assert.ok((await limited.call('repo_search', { query: 'beta' })).includes('beta'))
    assert.ok((await limited.call('repo_search', { query: 'alpha' })).startsWith('No symbol matched'), 'second file was not indexed')
    const tiny = await register(root, { maxFileBytes: 8 })
    assert.ok((await tiny.call('repo_search', { query: 'alpha' })).startsWith('No symbol matched'), 'oversized files skipped')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('extraIgnoreDirs skips project directories on top of the defaults', async () => {
  const root = fixture()
  try {
    const both = await register(root, { extraIgnoreDirs: ['generated'] })
    assert.ok((await both.call('repo_search', { query: 'alpha' })).includes('alpha'))
    assert.ok((await both.call('repo_search', { query: 'gamma' })).includes('gamma'))
    assert.ok((await both.call('repo_search', { query: 'beta' })).startsWith('No symbol matched'), 'generated/ is ignored')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('respectGitignore:false still indexes gitignored files in a non-git fallback walk', async () => {
  const root = fixture()
  try {
    fs.writeFileSync(path.join(root, '.gitignore'), 'src/b.js\n')
    const on = await register(root, {})
    assert.ok((await on.call('repo_search', { query: 'gamma' })).startsWith('No symbol matched'), 'respectGitignore:true honors .gitignore')
    const off = await register(root, { respectGitignore: false })
    assert.ok((await off.call('repo_search', { query: 'gamma' })).includes('gamma'), 'respectGitignore:false ignores .gitignore')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})