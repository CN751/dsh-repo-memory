import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { detectTestCommand, parseFailures, runTests } from '../lib/tests.js';
import { isTestFile, parseLayers } from '../lib/arch.js';

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'repo-mem-tests-'));
}

test('package.json with a UTF-8 BOM still yields the test command', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), '\uFEFF{"scripts":{"test":"vitest run"}}');
  assert.equal(detectTestCommand(root), 'npm test');
});

test('parseFailures skips the reporter summary line and strips durations and ANSI', () => {
  const output = [
    '\u001b[31m✖ failing tests:\u001b[39m',
    '',
    '\u001b[31m✖ rejects bad input (0.1036ms)\u001b[39m',
    '✖ trims whitespace (2.5ms)',
  ].join('\n');
  const failures = parseFailures(output);
  assert.deepEqual(failures.map((f) => f.title), ['rejects bad input', 'trims whitespace']);
});

test('runTests stops itself and resolves shortly after the timeout', async (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const command = '"' + process.execPath + '" -e "setTimeout(() => {}, 60000)"';
  const started = Date.now();
  const result = await runTests(root, command, { timeoutMs: 1000 });
  const elapsed = Date.now() - started;
  assert.equal(result.timedOut, true);
  assert.equal(result.ok, false);
  assert.ok(elapsed < 6000, 'resolved in ' + elapsed + 'ms, expected well under 6s');
});

test('output is capped instead of growing past 200 KiB', async (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const command = '"' + process.execPath + '" -e "process.stdout.write(String.fromCharCode(120).repeat(300000))"';
  const result = await runTests(root, command, { timeoutMs: 30000 });
  assert.equal(result.truncated, true);
  assert.ok(result.output.length <= 200 * 1024, 'output length ' + result.output.length);
});

test('parseLayers normalizes separators, drops dot prefixes and duplicates', () => {
  assert.deepEqual(parseLayers('src\\ui>src\\service>src/ui'), ['src/ui', 'src/service']);
  assert.deepEqual(parseLayers('./a/>b'), ['a', 'b']);
});

test('root-level test and conftest files count as tests', () => {
  assert.equal(isTestFile('test.js'), true);
  assert.equal(isTestFile('conftest.py'), true);
  assert.equal(isTestFile('tests.py'), true);
  assert.equal(isTestFile('src/testing.js'), false);
});
