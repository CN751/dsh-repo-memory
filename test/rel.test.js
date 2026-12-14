import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRel, findRel, relInPrefix } from '../lib/rel.js';

test('normalizeRel accepts Windows, dot-prefixed and slash-terminated input', () => {
  assert.equal(normalizeRel('src\\a\\b.js'), 'src/a/b.js');
  assert.equal(normalizeRel('./src/a.js'), 'src/a.js');
  assert.equal(normalizeRel('/src/a.js'), 'src/a.js');
  assert.equal(normalizeRel('src/'), 'src');
  assert.equal(normalizeRel('  src//a.js  '), 'src/a.js');
  assert.equal(normalizeRel('.\\src\\'), 'src');
  assert.equal(normalizeRel(''), '');
  assert.equal(normalizeRel(null), '');
  assert.equal(normalizeRel(undefined), '');
});

test('findRel prefers exact, then unique suffix, then case on Windows', () => {
  const files = ['index.js', 'src/a.js', 'src/deep/a.js', 'lib/b.js'];
  assert.equal(findRel(files, 'src/a.js'), 'src/a.js');
  assert.equal(findRel(files, '.\\src\\a.js'), 'src/a.js');
  assert.equal(findRel(files, 'lib/b.js'), 'lib/b.js');
  assert.equal(findRel(files, 'b.js'), 'lib/b.js');
  assert.equal(findRel(files, 'nope.js'), null);
  assert.equal(findRel(files, ''), null);
});

test('findRel returns a matching entry for ambiguous suffix and case variants', () => {
  const files = ['src/a.js', 'test/a.js'];
  const hit = findRel(files, 'a.js');
  assert.ok(files.includes(hit));
  // Case-insensitive matching is a Windows filesystem accommodation; on
  // case-sensitive platforms a different letter case is a different path.
  assert.equal(findRel(files, 'SRC/A.JS'), process.platform === 'win32' ? 'src/a.js' : null);
  assert.equal(findRel(files, 'src\\A.js'), process.platform === 'win32' ? 'src/a.js' : null);
  assert.equal(findRel(files, 'A.JS'), process.platform === 'win32' ? 'src/a.js' : null);
});

test('relInPrefix matches the directory itself and its children only', () => {
  assert.equal(relInPrefix('src/a.js', 'src'), true);
  assert.equal(relInPrefix('src', 'src'), true);
  assert.equal(relInPrefix('srcx/a.js', 'src'), false);
  assert.equal(relInPrefix('a/src/b.js', 'src'), false);
  assert.equal(relInPrefix('anything', ''), true);
  assert.equal(relInPrefix('SRC/A.JS', 'src'), process.platform === 'win32');
});
