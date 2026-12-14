import test from 'node:test'
import assert from 'node:assert/strict'

import {
  isTestFile,
  isEntryFile,
  graphSummary,
  topFanIn,
  findOrphans,
  parseLayers,
  layerViolations,
  renderArch,
} from '../lib/arch.js'
import { buildGraph } from '../lib/imports.js'

function sampleGraph() {
  return buildGraph([
    { rel: 'src/ui/view.js', ext: '.js', imports: [{ spec: '../data/repo.js' }, { spec: '../service/api.js' }] },
    { rel: 'src/service/api.js', ext: '.js', imports: [{ spec: '../data/repo.js' }] },
    { rel: 'src/data/repo.js', ext: '.js', imports: [{ spec: '../ui/view.js' }] },
    { rel: 'src/index.js', ext: '.js', imports: [{ spec: './ui/view.js' }] },
    { rel: 'src/dead.js', ext: '.js', imports: [] },
    { rel: 'test/view.test.js', ext: '.js', imports: [{ spec: '../src/ui/view.js' }] },
  ])
}

test('isTestFile and isEntryFile recognise common layouts', () => {
  assert.ok(isTestFile('test/a.test.js'))
  assert.ok(isTestFile('src/a.spec.ts'))
  assert.ok(isTestFile('pkg/__tests__/x.js'))
  assert.ok(isTestFile('pkg/test_models.py'))
  assert.ok(!isTestFile('src/testing.js'))
  assert.ok(isEntryFile('src/index.js'))
  assert.ok(isEntryFile('lib/main.ts'))
  assert.ok(!isEntryFile('src/indexable.js'))
})

test('graphSummary counts files, edges and externals', () => {
  const graph = sampleGraph()
  const summary = graphSummary(graph, 6)
  assert.equal(summary.files, 6)
  assert.equal(summary.edgeCount, 6)
  assert.equal(summary.external, 0)
})

test('topFanIn ranks the file with most importers first', () => {
  const rows = topFanIn(sampleGraph(), 3)
  assert.equal(rows[0].rel, 'src/ui/view.js')
  assert.equal(rows[0].count, 3)
  assert.equal(rows.find((r) => r.rel === 'src/data/repo.js').count, 2)
})

test('findOrphans skips entries, tests and imported files', () => {
  const graph = sampleGraph()
  const files = ['src/ui/view.js', 'src/service/api.js', 'src/data/repo.js', 'src/index.js', 'src/dead.js', 'test/view.test.js']
  const orphans = findOrphans(graph, files)
  assert.deepEqual(orphans, ['src/dead.js'])
})

test('parseLayers needs at least two layers and splits on >', () => {
  assert.deepEqual(parseLayers('src/ui>src/service>src/data'), ['src/ui', 'src/service', 'src/data'])
  assert.equal(parseLayers('src/ui'), null)
  assert.equal(parseLayers(null), null)
})

test('layerViolations reports imports that point back up the layer order', () => {
  const layers = parseLayers('src/ui>src/service>src/data')
  const violations = layerViolations(sampleGraph(), layers)
  assert.equal(violations.length, 1)
  assert.equal(violations[0].from, 'src/data/repo.js')
  assert.equal(violations[0].to, 'src/ui/view.js')
})

test('renderArch prints every section', () => {
  const graph = sampleGraph()
  const text = renderArch({
    root: '/repo',
    summary: graphSummary(graph, 6),
    cycles: [['src/data/repo.js', 'src/ui/view.js']],
    orphans: ['src/dead.js'],
    fanIn: topFanIn(graph, 3),
    violations: layerViolations(graph, ['src/ui', 'src/service', 'src/data']),
    layers: ['src/ui', 'src/service', 'src/data'],
  })
  assert.match(text, /cycles \(1\)/)
  assert.match(text, /orphans \(1\)/)
  assert.match(text, /most imported files/)
  assert.match(text, /layer violations \(1\)/)
})