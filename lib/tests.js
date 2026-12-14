import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { isTestFile } from './arch.js'

export { isTestFile }

/**
 * Breadth-first walk up the reverse import graph: which test files can reach a change.
 * @param {{ reverse: Map<string,string[]> }} graph
 * @param {string[]} changed repository-relative changed files
 * @param {{ known?: Set<string>, maxDepth?: number, limit?: number }} [opts]
 * @returns {{ rel: string, depth: number, via: string[] }[]}
 */
export function impactedTests(graph, changed, opts = {}) {
  const known = opts.known || null
  const maxDepth = opts.maxDepth ?? 6
  const limit = opts.limit ?? 60
  const seen = new Map()
  let frontier = []
  for (const rel of changed) {
    if (!seen.has(rel)) {
      seen.set(rel, { depth: 0, via: [] })
      frontier.push(rel)
    }
  }
  let depth = 0
  while (frontier.length && depth < maxDepth) {
    depth++
    const next = []
    for (const rel of frontier) {
      const parents = graph.reverse.get(rel) || []
      for (const parent of parents) {
        if (seen.has(parent)) continue
        if (known && !known.has(parent)) continue
        seen.set(parent, { depth, via: [...(seen.get(rel)?.via || []), rel] })
        next.push(parent)
      }
    }
    frontier = next
  }
  const out = []
  for (const [rel, info] of seen) {
    if (!isTestFile(rel)) continue
    out.push({ rel, depth: info.depth, via: info.via })
  }
  out.sort((a, b) => a.depth - b.depth || a.rel.localeCompare(b.rel))
  return out.slice(0, limit)
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/** Guess the project's test command from well-known manifests. */
export function detectTestCommand(root) {
  const pkgText = readText(path.join(root, 'package.json'))
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText.replace(/^\uFEFF/, ''))
      const script = pkg.scripts && pkg.scripts.test
      if (typeof script === 'string' && script.trim() && !/no test specified/i.test(script)) return 'npm test'
    } catch {
      /* malformed package.json */
    }
  }
  if (readText(path.join(root, 'Cargo.toml'))) return 'cargo test'
  if (readText(path.join(root, 'go.mod'))) return 'go test ./...'
  const py = readText(path.join(root, 'pyproject.toml')) + readText(path.join(root, 'pytest.ini')) + readText(path.join(root, 'tox.ini'))
  if (/pytest/.test(py) || fs.existsSync(path.join(root, 'tests'))) {
    if (/pytest/.test(py) || fs.existsSync(path.join(root, 'pytest.ini'))) return 'python -m pytest -q'
  }
  return null
}

const FAILURE_PATTERNS = [
  { re: /^\s*(?:not ok|✖|×)\s+\d*\s*-?\s*(.+)$/, kind: 'node-test' },
  { re: /^\s*FAIL\s+(\S+)(?:\s*>\s*(.+))?$/, kind: 'framework' },
  { re: /^\s*●\s+(.+)$/, kind: 'jest' },
  { re: /^\s*FAILED\s+(\S+)/, kind: 'pytest' },
  { re: /^\s*--- FAIL:\s*(\S+)/, kind: 'go' },
]

/**
 * Pull obvious failure lines out of test output. Heuristic by design:
 * it never claims a test passed, it only names what looks broken.
 */
const ANSI_RE = /\u001b\[[0-9;]*m/g
const SUMMARY_RE = /^(?:failing tests?|tests? failed|failed tests?)\s*:?$/i
const DURATION_RE = /^(.*?)\s+\(\d+(?:\.\d+)?\s*(?:ms|s)\)$/

/** Strip the reporter's colours and a trailing "(1.2ms)" duration from a title. */
function cleanTitle(raw) {
  const text = String(raw).replace(ANSI_RE, '').trim()
  const m = DURATION_RE.exec(text)
  return (m ? m[1] : text).trim()
}

export function parseFailures(output) {
  if (!output) return []
  const out = []
  const seen = new Set()
  const lines = output.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(ANSI_RE, '')
    for (const p of FAILURE_PATTERNS) {
      const m = p.re.exec(line)
      if (!m) continue
      const title = cleanTitle(m[2] || m[1] || '')
      if (!title || SUMMARY_RE.test(title)) continue
      const key = title + '|' + p.kind
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ title, kind: p.kind, line: i + 1 })
      break
    }
  }
  return out.slice(0, 20)
}

const MAX_OUTPUT = 200 * 1024

/**
 * Run one test command in the repository root.
 * The command string is executed through the shell, exactly as the user would type it.
 */
/**
 * Kill the whole process tree: with shell:true the child is cmd.exe / sh, so a
 * plain SIGTERM leaves the real test process running and the pipes open.
 */
function killTree(child) {
  if (!child || child.pid == null) return
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
    } else {
      try { process.kill(-child.pid, 'SIGKILL') } catch { try { child.kill('SIGKILL') } catch { /* gone */ } }
    }
  } catch {
    try { child.kill('SIGKILL') } catch { /* gone */ }
  }
}

export function runTests(root, command, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    let output = ''
    let timedOut = false
    let truncated = false
    let settled = false
    let child
    let timer = null
    let graceTimer = null
    const started = Date.now()
    const finish = (code, error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      if (graceTimer) clearTimeout(graceTimer)
      const text = error ? output + String(error) : output
      resolve({
        ok: code === 0 && !timedOut && !error,
        code,
        timedOut,
        output: text,
        failures: parseFailures(text),
        durationMs: Date.now() - started,
        truncated,
      })
    }
    try {
      child = spawn(command, {
        cwd: root,
        shell: true,
        windowsHide: true,
        env: process.env,
        detached: process.platform !== 'win32',
      })
    } catch (err) {
      finish(null, err)
      return
    }
    timer = setTimeout(() => {
      timedOut = true
      killTree(child)
      // Do not wait for 'close': a surviving grandchild can hold the pipes open.
      graceTimer = setTimeout(() => finish(null), 1500)
    }, Math.max(1000, Math.min(timeoutMs, 600000)))
    const collect = (chunk) => {
      const room = MAX_OUTPUT - output.length
      if (room <= 0) { truncated = true; return }
      const text = chunk.toString('utf8')
      if (text.length > room) truncated = true
      output += text.slice(0, room)
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.on('error', (err) => finish(null, err))
    child.on('close', (code) => finish(code))
  })
}

/** Rendered text for the repo_tests tool. */
export function renderTests({ root, changed, tests, command, result, notes }) {
  const lines = []
  lines.push(root)
  if (notes) for (const n of notes) lines.push(n)
  lines.push('')
  lines.push(`changed (${changed.length})`)
  if (!changed.length) lines.push('  none')
  for (const c of changed) lines.push('  ' + c)
  lines.push('')
  lines.push(`impacted tests (${tests.length})`)
  if (!tests.length) lines.push('  none reachable through the import graph')
  for (const t of tests) lines.push(`  ${t.rel}  (depth ${t.depth}${t.via.length ? ', via ' + t.via[t.via.length - 1] : ''})`)
  if (command) {
    lines.push('')
    if (!result) {
      lines.push(`run: ${command}  (not executed)`)
    } else {
      const state = result.timedOut ? 'timed out' : result.ok ? 'passed' : 'failed'
      lines.push(`run: ${command}  ${state}  exit ${result.code}  in ${(result.durationMs / 1000).toFixed(1)}s`)
      if (result.failures.length) {
        lines.push(`failures (${result.failures.length})`)
        for (const f of result.failures) lines.push(`  ${f.title}  [${f.kind}]`)
      }
      if (result.truncated) lines.push('output truncated at 200 KiB')
    }
  }
  return lines.join('\n')
}