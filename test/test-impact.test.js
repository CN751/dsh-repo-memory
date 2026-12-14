import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { impactedTests, detectTestCommand, parseFailures, renderTests } from '../lib/tests.js'
import { buildGraph } from '../lib/imports.js'

function graph() {
  return buildGraph([
    { rel: 'src/a.js', ext: '.js', imports: [{ spec: './b.js' }] },
    { rel: 'src/b.js', ext: '.js', imports: [] },
    { rel: 'test/a.test.js', ext: '.js', imports: [{ spec: '../src/a.js' }] },
    { rel: 'test/b.test.js', ext: '.js', imports: [{ spec: '../src/b.js' }] },
    { rel: 'test/other.test.js', ext: '.js', imports: [] },
  ])
}

test('impactedTests walks the reverse import graph to the affected test files', () => {
  const tests = impactedTests(graph(), ['src/b.js', 'test/b.test.js'])
  const rels = tests.map((t) => t.rel).sort()
  assert.deepEqual(rels, ['test/a.test.js', 'test/b.test.js'])
  assert.equal(tests.find((t) => t.rel === 'test/a.test.js').depth, 2)
  assert.equal(tests.find((t) => t.rel === 'test/b.test.js').depth, 0, 'a changed test file is itself impacted')
})

test('impactedTests returns nothing when no test reaches the change', () => {
  assert.deepEqual(impactedTests(graph(), ['README.md']), [])
})

test('detectTestCommand reads package.json and returns null without a manifest', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-memory-cmd-'))
  assert.equal(detectTestCommand(root), null)
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }))
  assert.equal(detectTestCommand(root), 'npm test')
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }))
  assert.equal(detectTestCommand(root), null)
  fs.rmSync(root, { recursive: true, force: true })
})

test('parseFailures understands node:test, jest and pytest output', () => {
  const out = [
    'not ok 3 - adds two numbers',
    'FAIL src/a.test.js > rejects empty input',
    'FAILED tests/test_api.py::test_login - AssertionError: 1 != 2',
    'ok 4 - still passing',
  ].join('\n')
  const failures = parseFailures(out)
  const titles = failures.map((f) => f.title)
  assert.ok(titles.includes('adds two numbers'))
  assert.ok(titles.includes('rejects empty input'))
  assert.ok(titles.some((t) => t.includes('test_login')))
  assert.ok(!titles.some((t) => t.includes('still passing')))
})

test('renderTests shows changed files, impacted tests and run state', () => {
  const text = renderTests({
    root: '/repo',
    changed: ['src/a.js'],
    tests: [{ rel: 'test/a.test.js', depth: 1, via: ['src/a.js'] }],
    command: 'npm test',
    result: { ok: false, code: 1, timedOut: false, durationMs: 1234, failures: [{ title: 'adds two numbers', kind: 'node-test' }], truncated: false },
    notes: ['5 files indexed, 2 test files'],
  })
  assert.match(text, /impacted tests \(1\)/)
  assert.match(text, /npm test {2}failed {2}exit 1/)
  assert.match(text, /failures \(1\)/)
})