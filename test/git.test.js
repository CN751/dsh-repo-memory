import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { changedFiles } from '../lib/git.js'

function git(root, args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true })
}

function write(root, rel, text) {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}

function makeRepo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-mem-git-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  git(root, ['init', '-q'])
  git(root, ['config', 'user.email', 'test@example.com'])
  git(root, ['config', 'user.name', 'Test'])
  write(root, 'a.txt', 'one\n')
  write(root, 'src/b.js', 'export function b() {}\n')
  git(root, ['add', '.'])
  git(root, ['commit', '-q', '-m', 'init'])
  return root
}

test('clean repository reports no changed files', async (t) => {
  const root = makeRepo(t)
  const result = await changedFiles(root)
  assert.equal(result.ok, true)
  assert.equal(result.base, 'HEAD')
  assert.deepEqual(result.files, [])
})

test('status lists modified, added, deleted and untracked files', async (t) => {
  const root = makeRepo(t)
  write(root, 'a.txt', 'two\n')
  write(root, 'src/new.js', 'export const created = 1\n')
  fs.rmSync(path.join(root, 'src/b.js'))
  write(root, 'notes.md', 'draft\n')
  const result = await changedFiles(root)
  const byRel = new Map(result.files.map((file) => [file.rel, file.status]))
  assert.equal(byRel.get('a.txt'), 'M')
  assert.equal(byRel.get('src/new.js'), 'A')
  assert.equal(byRel.get('src/b.js'), 'D')
  assert.equal(byRel.get('notes.md'), 'A')
})

test('since a ref includes untracked files', async (t) => {
  const root = makeRepo(t)
  const first = git(root, ['rev-parse', 'HEAD']).trim()
  write(root, 'a.txt', 'changed\n')
  write(root, 'later.txt', 'later\n')
  git(root, ['add', 'later.txt'])
  git(root, ['commit', '-q', '-m', 'later'])
  write(root, 'untracked.txt', 'loose\n')
  const result = await changedFiles(root, { since: first })
  const byRel = new Map(result.files.map((file) => [file.rel, file.status]))
  assert.equal(result.ok, true)
  assert.equal(result.base, first)
  assert.equal(byRel.get('a.txt'), 'M')
  assert.equal(byRel.get('later.txt'), 'A')
  assert.equal(byRel.get('untracked.txt'), 'A')
})

test('staged rename reports the new path and the old one', async (t) => {
  const root = makeRepo(t)
  git(root, ['mv', 'a.txt', 'renamed.txt'])
  const result = await changedFiles(root)
  const entry = result.files.find((file) => file.rel === 'renamed.txt')
  assert.ok(entry, 'new path is listed')
  assert.equal(entry.status, 'R')
  assert.equal(entry.from, 'a.txt')
})

test('outside a repository returns an error result', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-mem-nogit-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const result = await changedFiles(root)
  assert.equal(result.ok, false)
  assert.equal(result.files.length, 0)
  assert.match(result.error, /not a git/)
})