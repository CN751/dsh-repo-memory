import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DEFAULT_EXTENSIONS,
  DEFAULT_IGNORE_DIRS,
  DEFAULT_MAX_FILES,
  collectFiles,
  createIgnoreMatcher,
  isBinaryBuffer,
} from '../lib/walk.js';

const CONTRACT_EXTENSIONS = [
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.go', '.rs',
  '.java', '.kt', '.cs', '.c', '.h', '.cpp', '.hpp', '.rb', '.php',
  '.swift', '.scala', '.lua', '.sh', '.sql', '.vue', '.svelte',
];

const CONTRACT_IGNORE_DIRS = [
  '.git', 'node_modules', 'dist', 'build', 'out', '.next', 'coverage',
  'vendor', 'target', '.venv', '__pycache__', '.cache',
];

const BACKSLASH = String.fromCharCode(92);

function safeReaddir(dir) {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function makeTree(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-repo-memory-walk-'));
  t.after(() => {
    for (const name of safeReaddir(dir)) {
      try {
        const full = path.join(dir, name);
        if (fs.lstatSync(full).isSymbolicLink()) fs.unlinkSync(full);
      } catch {
        // best-effort cleanup
      }
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 25 });
    } catch {
      // best-effort cleanup
    }
  });
  return dir;
}

function write(root, rel, data) {
  const content = data === undefined ? 'export const value = 1;\n' : data;
  const abs = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

test('DEFAULT_EXTENSIONS matches the contract', () => {
  assert.deepEqual([...DEFAULT_EXTENSIONS], CONTRACT_EXTENSIONS);
  assert.deepEqual([...DEFAULT_IGNORE_DIRS], CONTRACT_IGNORE_DIRS);
  assert.equal(DEFAULT_MAX_FILES, 20000);
});

test('collectFiles skips the default ignore directories', async (t) => {
  const root = makeTree(t);
  write(root, 'src/index.js');
  write(root, 'src/deep/util.ts');
  for (const name of DEFAULT_IGNORE_DIRS) write(root, name + '/ignored.js');

  const files = await collectFiles(root);
  assert.deepEqual(files.map((file) => file.rel), ['src/deep/util.ts', 'src/index.js']);
});

test('.gitignore and .dshignore are honored (negation, dirs, globs)', async (t) => {
  const root = makeTree(t);
  write(root, '.gitignore', [
    '# comment line',
    '',
    'ignored.js',
    'nested/*.ts',
    '!nested/keep.ts',
    'logs/',
    '**/generated/*.js',
  ].join('\n'));
  write(root, '.dshignore', 'secret.js\n');
  write(root, 'ignored.js');
  write(root, 'kept.js');
  write(root, 'secret.js');
  write(root, 'nested/drop.ts');
  write(root, 'nested/keep.ts');
  write(root, 'logs/debug.ts');
  write(root, 'src/generated/gen.js');
  write(root, 'src/ok.ts');

  const files = await collectFiles(root);
  assert.deepEqual(files.map((file) => file.rel), [
    'kept.js',
    'nested/keep.ts',
    'src/ok.ts',
  ]);
});

test('respectGitignore: false keeps ignored files', async (t) => {
  const root = makeTree(t);
  write(root, '.gitignore', 'ignored.js\n');
  write(root, 'ignored.js');
  write(root, 'kept.js');

  const files = await collectFiles(root, { respectGitignore: false });
  assert.deepEqual(files.map((file) => file.rel), ['ignored.js', 'kept.js']);
});

test('binary files are skipped', async (t) => {
  const root = makeTree(t);
  write(root, 'text.js', 'export const ok = 1;\n');
  write(root, 'nul.js', Buffer.from([0x61, 0x00, 0x62]));
  write(root, 'empty.js', '');
  write(root, 'binary.ts', Buffer.concat([Buffer.from('abc'), Buffer.from([0, 1, 2])]));

  const files = await collectFiles(root);
  assert.deepEqual(files.map((file) => file.rel), ['empty.js', 'text.js']);
});

test('isBinaryBuffer inspects only the first 8 KiB', () => {
  assert.equal(isBinaryBuffer(Buffer.alloc(0)), false);
  assert.equal(isBinaryBuffer(Buffer.from('plain text')), false);
  assert.equal(isBinaryBuffer(Buffer.from([0x00])), true);
  const near = Buffer.alloc(9000, 0x61);
  near[8191] = 0;
  assert.equal(isBinaryBuffer(near), true);
  const far = Buffer.alloc(9000, 0x61);
  far[8192] = 0;
  assert.equal(isBinaryBuffer(far), false);
});

test('extensions filter and ext normalization', async (t) => {
  const root = makeTree(t);
  write(root, 'a.js');
  write(root, 'b.txt');
  write(root, 'c.ts');
  write(root, 'noext');
  write(root, 'd.JS');

  const defaults = await collectFiles(root);
  assert.deepEqual(defaults.map((file) => file.rel), ['a.js', 'c.ts', 'd.JS']);
  const extByRel = Object.fromEntries(defaults.map((file) => [file.rel, file.ext]));
  assert.equal(extByRel['a.js'], '.js');
  assert.equal(extByRel['d.JS'], '.js');
  for (const file of defaults) assert.ok(file.ext.startsWith('.'));

  const custom = await collectFiles(root, { extensions: ['txt'] });
  assert.deepEqual(custom.map((file) => file.rel), ['b.txt']);

  const extensionless = await collectFiles(root, { extensions: [''] });
  assert.deepEqual(extensionless.map((file) => file.rel), ['noext']);
});

test('files larger than maxFileBytes are skipped', async (t) => {
  const root = makeTree(t);
  write(root, 'small.js', 'x'.repeat(10));
  write(root, 'big.js', 'x'.repeat(200));

  const limited = await collectFiles(root, { maxFileBytes: 50 });
  assert.deepEqual(limited.map((file) => file.rel), ['small.js']);

  const unlimited = await collectFiles(root, { maxFileBytes: Infinity });
  assert.deepEqual(unlimited.map((file) => file.rel), ['big.js', 'small.js']);
});

test('maxFiles truncates deterministically after sorting', async (t) => {
  const root = makeTree(t);
  const names = [];
  for (let index = 0; index < 10; index += 1) {
    names.push('f' + String(index).padStart(2, '0') + '.js');
  }
  for (const name of [...names].reverse()) write(root, name);

  const limited = await collectFiles(root, { maxFiles: 3 });
  assert.deepEqual(limited.map((file) => file.rel), names.slice(0, 3));

  const again = await collectFiles(root, { maxFiles: 3 });
  assert.deepEqual(again.map((file) => file.rel), limited.map((file) => file.rel));

  assert.deepEqual(await collectFiles(root, { maxFiles: 0 }), []);
  assert.equal((await collectFiles(root)).length, 10);
});

test('rel always uses forward slashes and abs is absolute', async (t) => {
  const root = makeTree(t);
  const abs = write(root, 'a/b/c.js');
  write(root, 'a.js');

  const files = await collectFiles(root);
  assert.deepEqual(files.map((file) => file.rel), ['a.js', 'a/b/c.js']);

  const nested = files.find((file) => file.rel === 'a/b/c.js');
  assert.equal(nested.abs, abs);
  assert.equal(path.isAbsolute(nested.abs), true);
  assert.equal(nested.rel.includes(BACKSLASH), false);
  assert.ok(nested.size > 0);
  assert.ok(nested.mtimeMs > 0);
});

test('custom ignoreDirs replaces the default set', async (t) => {
  const root = makeTree(t);
  write(root, 'keep.js');
  write(root, 'skipme/a.js');
  write(root, 'build/b.js');

  const files = await collectFiles(root, { ignoreDirs: ['skipme'] });
  assert.deepEqual(files.map((file) => file.rel), ['build/b.js', 'keep.js']);
});

test('collectFiles rejects a non-directory root', async (t) => {
  const root = makeTree(t);
  const fileAbs = write(root, 'not-a-dir.txt', 'x');
  await assert.rejects(() => collectFiles(fileAbs), /not a directory/);
  await assert.rejects(() => collectFiles(path.join(root, 'missing')), /not a directory/);
});

test('symbolic links are not followed and cycles do not hang', async (t) => {
  const root = makeTree(t);
  write(root, 'inside.js');

  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-repo-memory-outside-'));
  t.after(() => {
    try {
      fs.rmSync(outside, { recursive: true, force: true });
    } catch {
      // best-effort cleanup
    }
  });
  const outsideFile = write(outside, 'external.js');

  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  try {
    fs.symlinkSync(outside, path.join(root, 'linkdir'), linkType);
  } catch (error) {
    t.skip('symlinks are unavailable on this system: ' + error.message);
    return;
  }
  try {
    fs.symlinkSync(outsideFile, path.join(root, 'linked.js'), 'file');
  } catch {
    // A file symlink may need extra privileges on Windows; the directory link
    // already covers the behavior under test.
  }
  try {
    fs.symlinkSync(root, path.join(root, 'loop'), linkType);
  } catch {
    // Ignore; the loop link is optional.
  }

  const files = await collectFiles(root);
  assert.deepEqual(files.map((file) => file.rel), ['inside.js']);
});

test('createIgnoreMatcher reads root ignore files in order', (t) => {
  const root = makeTree(t);
  write(root, '.gitignore', 'one.js\ntwo.js\n');
  write(root, '.dshignore', '!one.js\nthree.js\n');
  const isIgnored = createIgnoreMatcher(root);
  assert.equal(isIgnored('one.js'), false);
  assert.equal(isIgnored('two.js'), true);
  assert.equal(isIgnored('three.js'), true);
  assert.equal(isIgnored('four.js'), false);
});

test('createIgnoreMatcher handles globs, anchors and negation', () => {
  const isIgnored = createIgnoreMatcher(undefined, [
    '# comment',
    '*.tmp',
    '!keep.tmp',
    'build/',
    '/root-only.txt',
    'docs/**/gen.js',
    'file[0-9].js',
    '?.log',
  ]);
  assert.equal(isIgnored('a.tmp'), true);
  assert.equal(isIgnored('sub/a.tmp'), true);
  assert.equal(isIgnored('keep.tmp'), false);
  assert.equal(isIgnored('sub/keep.tmp'), false);
  assert.equal(isIgnored('build', true), true);
  assert.equal(isIgnored('build', false), false);
  assert.equal(isIgnored('build/out.js'), true);
  assert.equal(isIgnored('root-only.txt'), true);
  assert.equal(isIgnored('sub/root-only.txt'), false);
  assert.equal(isIgnored('docs/gen.js'), true);
  assert.equal(isIgnored('docs/a/b/gen.js'), true);
  assert.equal(isIgnored('docs/gen.css'), false);
  assert.equal(isIgnored('file3.js'), true);
  assert.equal(isIgnored('filex.js'), false);
  assert.equal(isIgnored('a.log'), true);
  assert.equal(isIgnored('ab.log'), false);
});
