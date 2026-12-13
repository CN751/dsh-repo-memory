import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { renderDigest, resolveOut, wrapDigest, mergeDigest } from '../lib/digest.js'

function fakeIndex() {
  return {
    root: '/repo',
    files: [
      { rel: 'README.md', symbols: [] },
      { rel: 'src/app.js', symbols: [
        { name: 'boot', kind: 'function', line: 3, signature: 'export function boot()' },
        { name: 'App', kind: 'class', line: 12, signature: 'class App' },
      ] },
      { rel: 'src/lib/util.js', symbols: [
        { name: 'clamp', kind: 'function', line: 8, signature: 'export function clamp(n)' },
      ] },
    ],
  }
}

test('digest has header, layout and per-file symbols', () => {
  const md = renderDigest(fakeIndex(), { generatedAt: '2026-01-01T00:00:00.000Z' })
  assert.ok(md.startsWith('# Repository digest'))
  assert.ok(md.includes('Source: /repo'))
  assert.ok(md.includes('Files: 3 | symbols: 3'))
  assert.ok(md.includes('src/  (2 files, 3 symbols)'))
  assert.ok(md.includes('### src/app.js  (2 symbols)'))
  assert.ok(md.includes('- App (class) L12'))
  assert.ok(md.includes('### src/lib/util.js  (1 symbols)'))
})

test('digest respects maxSymbols and maxFiles', () => {
  const md = renderDigest(fakeIndex(), { maxSymbols: 1, maxFiles: 2, generatedAt: 'x' })
  const appSymbols = md.split('### src/app.js')[1].split('###')[0]
  assert.equal((appSymbols.match(/^- /gm) || []).length, 2, 'one symbol plus the more note')
  assert.ok(md.includes('... truncated: 2 of 3 files'))
})

test('resolveOut keeps writes inside the repository', () => {
  const root = path.resolve('/repo')
  assert.equal(resolveOut(root, 'AGENTS.md'), path.join(root, 'AGENTS.md'))
  assert.equal(resolveOut(root, 'docs/AGENTS.md'), path.join(root, 'docs', 'AGENTS.md'))
  assert.throws(() => resolveOut(root, '../escape.md'), /inside the repository/)
  assert.throws(() => resolveOut(root, ''), /empty/)
  assert.throws(() => resolveOut(root, path.resolve('/elsewhere.md')), /relative/)
})
test('wrapDigest writes a marker section that mergeDigest can replace', () => {
  const first = wrapDigest('# Repository digest\n\nA');
  const file = 'Notes before\n\n' + first + '\nNotes after\n';
  const merged = mergeDigest(file, '# Repository digest\n\nB');
  assert.equal(merged.ok, true);
  assert.match(merged.text, /Notes before/);
  assert.match(merged.text, /Notes after/);
  assert.match(merged.text, /B/);
  assert.doesNotMatch(merged.text, /^A$/m);
});

test('mergeDigest refuses a file without markers', () => {
  const out = mergeDigest('# Plain notes\n', 'body');
  assert.deepEqual(out, { ok: false, reason: 'no-marker' });
});

test('mergeDigest keeps the per-file replacement idempotent', () => {
  const block = wrapDigest('body');
  const once = mergeDigest(block + 'tail', 'body');
  const twice = mergeDigest(once.text, 'body');
  assert.equal(once.text, twice.text);
});