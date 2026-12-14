import test from 'node:test';
import assert from 'node:assert/strict';
import { extractImports, resolveSpecifier, buildGraph, findCycles } from '../lib/imports.js';

const specs = (src, ext) => extractImports(src, ext).map((i) => i.spec);

test('multi-line import lists are joined and kept as edges', () => {
  const src = ["import {", "  readFile,", "  writeFile,", "} from './fs.js'", "import c from './c.js'"].join('\n');
  assert.deepEqual(specs(src, '.js'), ['./fs.js', './c.js']);
});

test('block comments are blanked across lines', () => {
  const src = ['/*', "import a from './gone.js'", "require('./gone2.js')", '*/', "import b from './b.js'"].join('\n');
  assert.deepEqual(specs(src, '.js'), ['./b.js']);
});

test('require inside strings and trailing comments never becomes an edge', () => {
  const src = [
    "const doc = \"call require('./b.js') to load\"",
    'const tpl = ' + String.fromCharCode(96) + "require('./tpl.js')" + String.fromCharCode(96),
    "code() // require('./trailing.js')",
    "require('./real.js')",
  ].join('\n');
  assert.deepEqual(specs(src, '.js'), ['./real.js']);
});

test('a quoted import does not create a phantom cycle', () => {
  const graph = buildGraph([
    { rel: 'a.js', ext: '.js', imports: extractImports("const doc = \"require('./b.js')\"\n", '.js') },
    { rel: 'b.js', ext: '.js', imports: [{ spec: './a.js' }] },
  ]);
  assert.equal(findCycles(graph.edges).length, 0);
});

test('go one-line import block still yields the package', () => {
  assert.deepEqual(specs('import ( "fmt" )\n', '.go'), ['fmt']);
  assert.deepEqual(specs('import (\n  "fmt"\n  \"os\"\n)\n', '.go'), ['fmt', 'os']);
});

test('deep import chains do not overflow the stack', () => {
  const edges = new Map();
  const depth = 12000;
  for (let i = 0; i < depth; i++) edges.set('f' + i + '.js', ['f' + (i + 1) + '.js']);
  edges.set('f' + depth + '.js', []);
  assert.doesNotThrow(() => findCycles(edges));
});

test('cycle order follows real edges', () => {
  const graph = buildGraph([
    { rel: 'a.js', ext: '.js', imports: [{ spec: './c.js' }] },
    { rel: 'b.js', ext: '.js', imports: [{ spec: './a.js' }] },
    { rel: 'c.js', ext: '.js', imports: [{ spec: './b.js' }] },
  ]);
  const [cycle] = findCycles(graph.edges);
  assert.equal(cycle.length, 3);
  for (let i = 0; i < cycle.length; i++) {
    const from = cycle[i];
    const to = cycle[(i + 1) % cycle.length];
    assert.ok(graph.edges.get(from).includes(to), from + ' -> ' + to + ' is a real edge');
  }
});

test('a file importing itself is reported as a one-node cycle', () => {
  const graph = buildGraph([{ rel: 'app.js', ext: '.js', imports: [{ spec: './app.js' }] }]);
  const self = findCycles(graph.edges)
  assert.equal(self.length, 1)
  assert.deepEqual(self[0], ['app.js']);
});

test('resolveSpecifier normalizes directories, queries and Windows case', () => {
  const files = new Set(['src/a.js', 'src/inner/index.js', 'src/Btn.js']);
  assert.equal(resolveSpecifier('src/x.js', './inner/', files), 'src/inner/index.js');
  assert.equal(resolveSpecifier('src/x.js', './a.js?raw', files), 'src/a.js')
  assert.equal(resolveSpecifier('src/x.js', './inner/?worker', files), 'src/inner/index.js');
  assert.equal(resolveSpecifier('src/x.js', './btn.js', files), process.platform === 'win32' ? 'src/Btn.js' : null);
});
