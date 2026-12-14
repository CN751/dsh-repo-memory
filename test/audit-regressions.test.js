import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { buildIndex, getIndex } from '../lib/store.js';
import { collectFiles, createIgnoreMatcher } from '../lib/walk.js';
import { symbolBody } from '../lib/body.js';
import { extractSymbols } from '../lib/symbols.js';
import { findRel, relAlternatives } from '../lib/rel.js';

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-mem-audit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function useCacheHome(t) {
  const home = tempDir(t);
  const prev = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  t.after(() => {
    if (prev === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prev;
  });
  return home;
}

test('a transient read error is not cached as an empty file', async (t) => {
  useCacheHome(t);
  const root = tempDir(t);
  fs.writeFileSync(path.join(root, 'a.js'), 'export function alpha() {\n  return 1\n}\n');
  const realRead = fsp.readFile;
  fsp.readFile = async () => {
    throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
  };
  try {
    const first = await buildIndex(root, { force: true });
    assert.equal(first.files[0].unreadable, true);
    assert.equal(first.files[0].symbols.length, 0);
  } finally {
    fsp.readFile = realRead;
  }
  const second = await buildIndex(root);
  assert.equal(second.stats.reused, 0);
  assert.equal(second.files[0].unreadable, undefined);
  assert.ok(second.files[0].symbols.some((s) => s.name === 'alpha'));
});

test('getIndex de-duplication keys on maxFileBytes', async (t) => {
  useCacheHome(t);
  const root = tempDir(t);
  fs.writeFileSync(path.join(root, 'a.js'), 'export const a = 1\n');
  fs.writeFileSync(path.join(root, 'b.js'), 'export const b = 2\n');
  const small = await getIndex(root, { maxFileBytes: 10 });
  assert.equal(small.files.length, 0);
  const large = await getIndex(root, { maxFileBytes: 100000 });
  assert.equal(large.files.length, 2);
});

test('an ignore pattern git tolerates does not break the whole scan', async (t) => {
  const root = tempDir(t);
  fs.writeFileSync(path.join(root, '.gitignore'), '[z-a]\n');
  fs.writeFileSync(path.join(root, 'a.js'), 'export const a = 1\n');
  const files = await collectFiles(root);
  assert.deepEqual(files.map((f) => f.rel), ['a.js']);
});

test('a UTF-16 file is skipped in a git work tree too', async (t) => {
  const root = tempDir(t);
  fs.writeFileSync(path.join(root, 'a.js'), 'export const a = 1\n');
  fs.writeFileSync(path.join(root, 'b.js'), Buffer.from('export const b = 2', 'utf16le'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['add', '-A'], { cwd: root });
  const files = await collectFiles(root);
  assert.deepEqual(files.map((f) => f.rel), ['a.js']);
});

test('an escaped trailing space in an ignore pattern is kept', (t) => {
  const root = tempDir(t);
  fs.writeFileSync(path.join(root, '.gitignore'), 'trail\\ \n');
  const matcher = createIgnoreMatcher(root);
  assert.equal(matcher('trail '), true);
  assert.equal(matcher('trail'), false);
});

test('regex literals do not shorten a symbol body', async (t) => {
  const root = tempDir(t);
  const source = ['function alpha() {', '  const re = /}/', "  const q = /['\"]/", '  return re', '}', ''].join('\n');
  fs.writeFileSync(path.join(root, 'a.js'), source);
  const index = {
    root,
    files: [{ rel: 'a.js', ext: '.js', symbols: [{ name: 'alpha', kind: 'function', line: 1, signature: 'function alpha()' }] }],
  };
  const body = await symbolBody(index, { symbol: 'alpha', context: 0 });
  assert.equal(body.endLine, 5);
});

test('regex literals do not leak braces into declaration parsing', () => {
  const source = ['const re = /{/', "const q = /['\"]/", 'function alpha() {', '  return 1', '}', ''].join('\n');
  const symbols = extractSymbols(source, '.js');
  const alpha = symbols.find((s) => s.name === 'alpha');
  assert.ok(alpha, 'alpha is still reported');
  assert.equal(alpha.kind, 'function');
  assert.equal(symbols.find((s) => s.name === 're').kind, 'const');
});

test('a bare basename lists every matching path', () => {
  const rels = ['a/b.js', 'c/b.js', 'x/y.js'];
  assert.equal(findRel(rels, 'b.js'), 'a/b.js');
  assert.deepEqual(relAlternatives(rels, 'b.js'), ['a/b.js', 'c/b.js']);
});
