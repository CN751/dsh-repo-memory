import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { symbolBody } from '../lib/body.js'

function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-memory-body-'));
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

function fakeIndex(root, entries) {
  return { root, files: entries.map((e) => ({ rel: e.rel, symbols: e.symbols })) };
}

const js = [
  'import x from "y"',
  '',
  'export function foo(a) {',
  '  if (a) {',
  '    return "{"',
  '  }',
  '  return a',
  '}',
  '',
  'export const bar = 1',
].join('\n')

const py = [
  'def greet(name):',
  '    if name:',
  '        return "hi"',
  '    return "hi " + name',
  '',
  'def other():',
  '    pass',
].join('\n')

test('finds a brace body and ignores braces inside strings', async () => {
  const root = makeRepo({ 'src/a.js': js });
  const index = fakeIndex(root, [{ rel: 'src/a.js', symbols: [{ name: 'foo', kind: 'function', line: 3, signature: 'export function foo(a)' }] }]);
  const out = await symbolBody(index, { symbol: 'foo', context: 0 });
  assert.equal(out.error, undefined);
  assert.equal(out.startLine, 3);
  assert.equal(out.endLine, 8);
  assert.equal(out.numbered.length, 6);
  assert.match(out.numbered[0].text, /export function foo/);
  assert.match(out.numbered[5].text, /^}$/);
});

test('skips object literals in the parameter list', async () => {
  const source = 'export function renderMap(index, opts = {}) {\n  const out = []\n  return out.join("\\n")\n}\n'
  const root = makeRepo({ 'map.js': source })
  const index = fakeIndex(root, [{ rel: 'map.js', symbols: [{ name: 'renderMap', kind: 'function', line: 1, signature: 'export function renderMap(index, opts = {})' }] }])
  const out = await symbolBody(index, { symbol: 'renderMap', context: 0 })
  assert.equal(out.endLine, 4)
  assert.equal(out.numbered.length, 4)
})

test('uses indentation for Python and stops at the next definition', async () => {
  const root = makeRepo({ 'app.py': py });
  const index = fakeIndex(root, [{ rel: 'app.py', symbols: [{ name: 'greet', kind: 'function', line: 1, signature: 'def greet(name)' }] }]);
  const out = await symbolBody(index, { symbol: 'greet', context: 0 });
  assert.equal(out.startLine, 1);
  assert.equal(out.endLine, 4);
  assert.equal(out.numbered.length, 4);
});

test('adds context lines around the body', async () => {
  const root = makeRepo({ 'app.py': py });
  const index = fakeIndex(root, [{ rel: 'app.py', symbols: [{ name: 'greet', kind: 'function', line: 1, signature: 'def greet(name)' }] }]);
  const out = await symbolBody(index, { symbol: 'greet', context: 2 });
  assert.equal(out.numbered[0].n, 1);
  assert.equal(out.numbered[out.numbered.length - 1].n, 6);
});

test('truncates long bodies and reports it', async () => {
  const root = makeRepo({ 'src/a.js': js });
  const index = fakeIndex(root, [{ rel: 'src/a.js', symbols: [{ name: 'foo', kind: 'function', line: 3, signature: 'export function foo(a)' }] }]);
  const out = await symbolBody(index, { symbol: 'foo', maxLines: 2, context: 0 });
  assert.equal(out.truncated, true);
  assert.equal(out.endLine, 8);
  assert.equal(out.numbered.length, 2);
});

test('returns suggestions when the symbol is missing', async () => {
  const root = makeRepo({ 'src/a.js': js });
  const index = fakeIndex(root, [{ rel: 'src/a.js', symbols: [{ name: 'foo', kind: 'function', line: 3, signature: 'export function foo(a)' }] }]);
  const out = await symbolBody(index, { symbol: 'fooo' });
  assert.match(out.error, /not found/);
});

test('file disambiguates duplicate names', async () => {
  const root = makeRepo({ 'a.js': 'function dup() {\n  return 1\n}\n', 'b.js': 'function dup() {\n  return 2\n}\n' });
  const index = fakeIndex(root, [
    { rel: 'a.js', symbols: [{ name: 'dup', kind: 'function', line: 1, signature: 'function dup()' }] },
    { rel: 'b.js', symbols: [{ name: 'dup', kind: 'function', line: 1, signature: 'function dup()' }] },
  ]);
  const out = await symbolBody(index, { symbol: 'dup', file: 'b.js' });
  assert.equal(out.file, 'b.js');
  assert.match(out.numbered.map((r) => r.text).join('\n'), /return 2/);
});
