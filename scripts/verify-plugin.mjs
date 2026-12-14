/**
 * Smoke test with a fake Cordis context: registers the eight tools and calls
 * each one against this plugin directory.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { apply, Config } from '../index.js'
import { DIGEST_BEGIN, DIGEST_END } from '../lib/digest.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const registered = []

const ctx = {
  tools: { register: (tool) => registered.push(tool) },
  workingDirectory: { ensure: async () => root },
  logger: { debug: () => {} },
}

assert.equal(Config({}).maxFiles, 20000, 'Config schema provides defaults')
assert.deepEqual(Config({ extraIgnoreDirs: ['tmp'] }).extraIgnoreDirs, ['tmp'], 'Config keeps override values')

await apply(ctx, { defineTool: (definition) => definition })
assert.equal(registered.length, 8, 'eight tools registered')
assert.deepEqual(registered.map((t) => t.name).sort(), ['repo_arch', 'repo_digest', 'repo_impact', 'repo_imports', 'repo_map', 'repo_search', 'repo_symbol', 'repo_tests'])

const exec = { agent: { id: 'verify' }, signal: undefined }
const tool = (name) => registered.find((t) => t.name === name)

const map = await tool('repo_map').execute({ depth: 2, max_files: 40 }, exec)
assert.ok(map.includes('root ' + root), 'map has root header')
assert.ok(map.includes('index.js'), 'map lists index.js')

const search = await tool('repo_search').execute({ query: 'renderMap' }, exec)
assert.ok(search.includes('renderMap'), 'search finds renderMap')
assert.ok(/lib\/search\.js:\d+/.test(search), 'search reports file:line')

const scoped = await tool('repo_search').execute({ query: 'renderMap', scope: './lib/' }, exec)
assert.ok(scoped.includes('renderMap'), 'scope accepts "./dir/" form: ' + scoped)

// kind matching is case-insensitive everywhere; path casing is a Windows-filesystem accommodation.
const scopedCase = await tool('repo_search').execute({ query: 'renderMap', scope: process.platform === 'win32' ? 'LIB' : 'lib', kind: 'Function' }, exec)
assert.ok(scopedCase.includes('renderMap'), 'kind is case-insensitive and scope casing resolves: ' + scopedCase)

const body = await tool('repo_symbol').execute({ symbol: 'renderMap' }, exec)
assert.ok(body.includes('lib/search.js:'), 'symbol reports its file and lines')
assert.ok(/return out\.join/.test(body) || /const out = \[\]/.test(body), 'symbol body carries implementation lines')
assert.ok(/^\s*\d+\s+/m.test(body), 'symbol body has line numbers')

const impact = await tool('repo_impact').execute({ symbol: 'renderMap' }, exec)
assert.ok(impact.includes('definitions:'), 'impact has definitions')
assert.ok(impact.includes('index.js'), 'impact finds the caller in index.js')

const changed = await tool('repo_map').execute({ changed: true, max_files: 40 }, exec)
assert.ok(changed.startsWith('root ') || changed.startsWith('repo_map changed:'), 'changed mode answers')

const out = '.verify-digest.md'
const target = path.join(root, out)
fs.rmSync(target, { force: true })
const digest = await tool('repo_digest').execute({ out }, exec)
assert.ok(digest.startsWith('created '), 'digest reports the create: ' + digest)
const written = fs.readFileSync(target, 'utf8')
assert.ok(written.startsWith(DIGEST_BEGIN), 'digest starts with the marker')
assert.ok(written.trimEnd().endsWith(DIGEST_END), 'digest ends with the marker')
assert.ok(written.includes('## Symbols by file'))

fs.writeFileSync(target, 'Hand-written notes\n\n' + written + '\nTrailing notes\n')
const updated = await tool('repo_digest').execute({ out }, exec)
assert.ok(updated.startsWith('updated '), 'digest updates in place: ' + updated)
const merged = fs.readFileSync(target, 'utf8')
assert.match(merged, /^Hand-written notes/)
assert.match(merged, /Trailing notes\n$/)
assert.equal((merged.match(/repo-memory:begin/g) || []).length, 1)

fs.writeFileSync(target, '# Plain file without markers\n')
const noMarker = await tool('repo_digest').execute({ out }, exec)
assert.ok(noMarker.includes('no repo-memory marker'), 'digest explains the missing marker: ' + noMarker)
const replaced = await tool('repo_digest').execute({ out, overwrite: true }, exec)
assert.ok(replaced.startsWith('replaced '), 'overwrite replaces the file: ' + replaced)
fs.rmSync(target, { force: true })

const imports = await tool('repo_imports').execute({ limit: 10 }, exec)
assert.ok(imports.includes('files,') && imports.includes('most imported files'), 'imports overview: ' + imports)

const oneFile = await tool('repo_imports').execute({ file: 'index.js', depth: 2 }, exec)
const oneFileWin = await tool('repo_imports').execute({ file: './lib\\body.js', depth: 1 }, exec)
assert.ok(oneFileWin.includes('imports of lib/body.js'), 'imports normalizes ./ and backslashes: ' + oneFileWin)
assert.ok(oneFile.includes('imports of index.js'), 'imports focuses on one file')
assert.ok(oneFile.includes('importers of index.js'), 'imports lists importers')

const arch = await tool('repo_arch').execute({ layers: 'index.js>lib', limit: 10 }, exec)
assert.ok(arch.includes('cycles (') && arch.includes('orphans ('), 'arch sections: ' + arch)

const tests = await tool('repo_tests').execute({ files: 'lib/search.js', limit: 10 }, exec)
assert.ok(tests.includes('impacted tests ('), 'tests section: ' + tests)

const testsNorm = await tool('repo_tests').execute({ files: './lib/search.js, lib\\store.js', limit: 10 }, exec)
assert.ok(testsNorm.includes('lib/search.js') && testsNorm.includes('lib/store.js'), 'tests normalizes file arguments: ' + testsNorm)

const missing = await tool('repo_tests').execute({ files: 'nope.js', limit: 10 }, exec)
assert.ok(missing.includes('not in the index (ignored): nope.js'), 'tests reports unknown files: ' + missing)

const badPath = await tool('repo_map').execute({ path: path.join(root, 'index.js') }, exec)
assert.ok(badPath.startsWith('repo_map: not a directory'), 'a file path is reported, not thrown: ' + badPath)

console.log('verify ok: 8 tools registered; map/search/symbol/impact/imports/arch/tests/changed/digest(create+update+refuse+overwrite) executed')
console.log(map.split('\n').slice(0, 8).join('\n'))