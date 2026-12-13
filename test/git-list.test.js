import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { collectFiles } from '../lib/walk.js'
import { listFiles } from '../lib/git.js'

function gitAvailable() {
  try {
    return spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;
  } catch {
    return false;
  }
}

function initRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-memory-git-'));
  spawnSync('git', ['init', '-q'], { cwd: root });
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

test('git mode honors a nested .gitignore (the old walker did not)', { skip: !gitAvailable() && 'git not installed' }, async () => {
  const root = initRepo({
    'a.js': 'export const a = 1\n',
    'sub/b.js': 'export const b = 2\n',
    'sub/.gitignore': 'generated/\n',
    'sub/generated/y.js': 'export const y = 3\n',
  });
  const files = await collectFiles(root);
  const rels = files.map((f) => f.rel).sort();
  assert.ok(rels.includes('a.js'));
  assert.ok(rels.includes('sub/b.js'));
  assert.ok(!rels.includes('sub/generated/y.js'), 'nested .gitignore must hide generated/y.js');
  fs.rmSync(root, { recursive: true, force: true });
});

test('listFiles includes tracked and untracked non-ignored files only', { skip: !gitAvailable() && 'git not installed' }, async () => {
  const root = initRepo({ 'a.js': 'x\n', '.gitignore': 'ignored.js\n', 'ignored.js': 'x\n', 'new.js': 'x\n' });
  spawnSync('git', ['add', 'a.js', '.gitignore'], { cwd: root });
  const out = await listFiles(root);
  assert.equal(out.ok, true);
  assert.deepEqual(out.files, ['.gitignore', 'a.js', 'new.js']);
  fs.rmSync(root, { recursive: true, force: true });
});

test('listFiles reports non-repositories without throwing', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-memory-nogit-'));
  const out = await listFiles(root);
  assert.equal(out.ok, false);
  assert.match(out.error, /not a git/);
  fs.rmSync(root, { recursive: true, force: true });
});
