import test from 'node:test'
import assert from 'node:assert/strict'

import { extractImports, resolveSpecifier, buildGraph, findCycles } from '../lib/imports.js'

test('extractImports finds static, side-effect, require and dynamic imports in JS', () => {
  const src = [
    "import a from './a.js'",
    "import { b, c } from '../lib/b.js'",
    "import './styles.css'",
    "const d = require('./d.cjs')",
    "const e = await import('./e.js')",
    "export { f } from './f.js'",
  ].join('\n')
  const specs = extractImports(src, '.ts').map((i) => i.spec)
  assert.deepEqual(specs, ['./a.js', '../lib/b.js', './styles.css', './d.cjs', './e.js', './f.js'])
})

test('extractImports ignores commented-out imports', () => {
  const src = ["// import a from './gone.js'", "/* import b from './also-gone.js' */", "import c from './c.js'"].join('\n')
  const specs = extractImports(src, '.js').map((i) => i.spec)
  assert.deepEqual(specs, ['./c.js'])
})

test('extractImports handles python from-imports and rust use statements', () => {
  const py = extractImports('from .models import User\nimport os.path\n', '.py').map((i) => i.spec)
  assert.deepEqual(py, ['.models', 'os.path'])
  const rs = extractImports('use crate::db::Pool;\nmod utils;\n', '.rs').map((i) => i.spec)
  assert.deepEqual(rs, ['crate::db::Pool', './utils'])
})

test('extractImports returns nothing for a non-code file', () => {
  assert.deepEqual(extractImports('import x from "./y"', '.md'), [])
})

test('resolveSpecifier resolves relative, index and alias paths, and rejects packages', () => {
  const files = new Set(['src/a.js', 'src/b.ts', 'src/inner/index.js', 'lib/c.jsx'])
  assert.equal(resolveSpecifier('src/a.js', './b', files), 'src/b.ts')
  assert.equal(resolveSpecifier('src/a.js', './inner', files), 'src/inner/index.js')
  assert.equal(resolveSpecifier('src/a.js', '../lib/c', files), 'lib/c.jsx')
  assert.equal(resolveSpecifier('src/a.js', '@/b', files), 'src/b.ts')
  assert.equal(resolveSpecifier('src/a.js', 'react', files), null)
  assert.equal(resolveSpecifier('src/a.js', 'lodash/fp', files), null)
  assert.equal(resolveSpecifier('src/a.js', './missing', files), null)
})

test('resolveSpecifier handles python relative imports', () => {
  const files = new Set(['pkg/a.py', 'pkg/models.py', 'lib/util.py'])
  assert.equal(resolveSpecifier('pkg/a.py', '.models', files, 'py'), 'pkg/models.py')
  assert.equal(resolveSpecifier('pkg/a.py', '..lib.util', files, 'py'), 'lib/util.py')
})

test('buildGraph separates internal edges from external and unresolved specifiers', () => {
  const graph = buildGraph([
    { rel: 'src/a.js', ext: '.js', imports: [{ spec: './b.js' }, { spec: 'react' }, { spec: './nope.js' }] },
    { rel: 'src/b.js', ext: '.js', imports: [{ spec: './a.js' }] },
  ])
  assert.deepEqual(graph.edges.get('src/a.js'), ['src/b.js'])
  assert.deepEqual(graph.reverse.get('src/b.js'), ['src/a.js'])
  assert.deepEqual(graph.external.map((e) => e.spec), ['react'])
  assert.deepEqual(graph.unresolved.map((e) => e.spec), ['./nope.js'])
  assert.equal(graph.internalCount, 2)
})

test('findCycles reports the mutual import between two files', () => {
  const graph = buildGraph([
    { rel: 'a.js', ext: '.js', imports: [{ spec: './b.js' }] },
    { rel: 'b.js', ext: '.js', imports: [{ spec: './a.js' }] },
    { rel: 'c.js', ext: '.js', imports: [{ spec: './a.js' }] },
  ])
  const cycles = findCycles(graph.edges)
  assert.equal(cycles.length, 1)
  assert.deepEqual(cycles[0], ['a.js', 'b.js'])
})