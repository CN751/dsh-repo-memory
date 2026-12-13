import test from 'node:test'
import assert from 'node:assert/strict'
import { tokenize, search, renderMap, impact } from '../lib/search.js'

function fakeIndex() {
  const files = [
    { rel: 'src/lib/search.js', ext: '.js', lines: 10, symbols: [
      { name: 'renderMap', kind: 'function', line: 120, signature: 'export function renderMap(index, opts)' },
      { name: 'searchReport', kind: 'function', line: 30, signature: 'export function searchReport(tools, query)' },
    ] },
    { rel: 'src/app.ts', ext: '.ts', lines: 8, symbols: [
      { name: 'search', kind: 'function', line: 5, signature: 'export function search(query: string)' },
      { name: 'SearchBox', kind: 'class', line: 40, signature: 'class SearchBox extends Component' },
    ] },
  ]
  return { root: '/repo', builtAt: 'now', stats: { symbols: 4 }, files }
}

test('tokenize splits camelCase, snake_case and kebab', () => {
  assert.deepEqual(tokenize('renderMap'), ['render', 'map'])
  assert.deepEqual(tokenize('search_report-tool'), ['search', 'report', 'tool'])
  assert.deepEqual(tokenize('HTTPClient'), ['http', 'client'])
})

test('search ranks exact name first', () => {
  const r = search(fakeIndex(), 'renderMap')
  assert.ok(r.hits.length >= 1)
  assert.equal(r.hits[0].name, 'renderMap')
  assert.equal(r.hits[0].line, 120)
})

test('search supports kind filter and scope', () => {
  const only = search(fakeIndex(), 'search', { kind: 'class' })
  assert.deepEqual(only.hits.map((h) => h.name), ['SearchBox'])
  const scoped = search(fakeIndex(), 'search', { pathPrefix: 'src/lib' })
  assert.ok(scoped.hits.every((h) => h.file.startsWith('src/lib/')))
})

test('search falls back to fuzzy for unknown long query', () => {
  const r = search(fakeIndex(), 'rendrmp')
  assert.equal(r.mode, 'fuzzy')
  assert.equal(r.hits[0].name, 'renderMap')
})

test('renderMap shows tree and symbols, truncates with marker', () => {
  const full = renderMap(fakeIndex(), { depth: 2, maxFiles: 10 })
  assert.ok(full.includes('root /repo'))
  assert.ok(full.includes('renderMap'))
  assert.ok(full.includes('SearchBox'))
  const cut = renderMap(fakeIndex(), { depth: 2, maxFiles: 1 })
  assert.ok(cut.includes('truncated'))
})

test('impact reports definitions and references', async () => {
  const r = await impact(fakeIndex(), 'renderMap', { maxBytes: 1024 })
  assert.equal(r.definitions.length, 1)
  assert.equal(r.definitions[0].file, 'src/lib/search.js')
})
