import path from 'node:path'

/**
 * Import extraction is a character scanner, not a parser: comments are blanked
 * and string spans remembered so `require('./x')` quoted inside a string or a
 * comment never becomes a graph edge. Statements that Prettier wraps across
 * lines (import / export lists) are joined before matching.
 */

const JS_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts'])
const CODE_EXT = new Set([...JS_EXT, '.py', '.go', '.rs', '.java', '.kt', '.rb', '.php', '.cs', '.swift', '.scala'])
const HASH_COMMENT_EXT = new Set(['.py', '.rb', '.sh', '.php', '.yaml', '.yml'])
const DASH_COMMENT_EXT = new Set(['.sql', '.lua'])

function isCommentLine(ext, line) {
  const t = line.trimStart()
  if (t.startsWith('//') || t.startsWith('/*') || t.startsWith('*')) return true
  if (HASH_COMMENT_EXT.has(ext) && t.startsWith('#')) return true
  if (DASH_COMMENT_EXT.has(ext) && t.startsWith('--')) return true
  return false
}

function push(out, spec, kind, line) {
  if (!spec) return
  const last = out[out.length - 1]
  if (last && last.spec === spec && last.line === line) return
  out.push({ spec, kind, line })
}

/**
 * Blank comments and remember which characters sit inside a string literal.
 * Returns the rewritten text plus a Uint8Array mask (1 = string contents).
 */
function scanSource(source, ext) {
  const out = source.split('')
  const inString = new Uint8Array(source.length)
  const hash = HASH_COMMENT_EXT.has(ext)
  const dash = DASH_COMMENT_EXT.has(ext)
  let state = 'code'
  let quote = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    const next = source[i + 1]
    if (state === 'code') {
      if (ch === '/' && next === '/') { state = 'line'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue }
      if (ch === '/' && next === '*') { state = 'block'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue }
      if (hash && ch === '#') { state = 'line'; out[i] = ' '; i += 1; continue }
      if (dash && ch === '-' && next === '-') { state = 'line'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue }
      if (ch === '"' || ch === "'" || ch === '`') { state = 'string'; quote = ch; i += 1; continue }
      i += 1
      continue
    }
    if (state === 'line') {
      if (ch === '\n') { state = 'code'; i += 1; continue }
      out[i] = ' '; i += 1; continue
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') { state = 'code'; out[i] = ' '; out[i + 1] = ' '; i += 2; continue }
      if (ch !== '\n') out[i] = ' '
      i += 1; continue
    }
    // string state
    if (ch === '\\') { inString[i] = 1; if (i + 1 < source.length) inString[i + 1] = 1; i += 2; continue }
    if (ch === quote) { state = 'code'; i += 1; continue }
    inString[i] = 1
    i += 1
  }
  return { text: out.join(''), inString }
}

/** Join import/export statements that a formatter wrapped across lines. */
function statements(ext, text) {
  const lines = text.split('\n')
  const out = []
  let buf = null
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const t = raw.trim()
    if (buf) {
      buf.text += ' ' + t
      buf.extra += 1
      if (/from\s*['"]/.test(buf.text) || buf.extra > 40) { out.push(buf); buf = null }
      continue
    }
    if (JS_EXT.has(ext) && /^(import|export)\b/.test(t) && !/from\s*['"]/.test(t) && /[{,]\s*$/.test(t)) {
      buf = { text: t, line: i + 1, extra: 0 }
      continue
    }
    out.push({ text: raw, line: i + 1, extra: 0 })
  }
  if (buf) out.push(buf)
  return out
}

/**
 * Extract import specifiers from one source file.
 * @param {string} source file text
 * @param {string} ext lower-case extension including the dot
 * @returns {{ spec: string, kind: string, line: number }[]}
 */
export function extractImports(source, ext) {
  if (!source || !CODE_EXT.has(ext)) return []
  const { text, inString } = scanSource(source, ext)
  const out = []
  const codeAt = (offset) => offset >= 0 && offset < text.length && inString[offset] === 0

  if (JS_EXT.has(ext)) {
    for (const stmt of statements(ext, text)) {
      const lineText = stmt.text
      const from = /^(?:import|export)\b[^'"`]*?\bfrom\s*['"]([^'"]+)['"]/.exec(lineText)
      if (from) { push(out, from[1], 'static', stmt.line); continue }
      const bare = /^import\s*['"]([^'"]+)['"]/.exec(lineText)
      if (bare) { push(out, bare[1], 'side-effect', stmt.line); continue }
    }
    // require()/import() are found on single lines but only when the keyword
    // itself is code, so a string or comment mentioning them is ignored.
    const lines = text.split('\n')
    let offset = 0
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i]
      const req = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g
      let m
      while ((m = req.exec(raw))) {
        if (codeAt(offset + m.index)) push(out, m[1], 'require', i + 1)
      }
      const dyn = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g
      while ((m = dyn.exec(raw))) {
        if (codeAt(offset + m.index)) push(out, m[1], 'dynamic', i + 1)
      }
      offset += raw.length + 1
    }
    out.sort((a, b) => a.line - b.line)
    return out
  }

  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (isCommentLine(ext, raw)) continue
    const n = i + 1
    if (ext === '.py') {
      const fromPy = /^\s*from\s+(\.*[\w.]*)\s+import\b/.exec(raw)
      if (fromPy && fromPy[1]) { push(out, fromPy[1], 'from', n); continue }
      const impPy = /^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/.exec(raw)
      if (impPy) {
        for (const part of impPy[1].split(',')) push(out, part.trim(), 'import', n)
      }
      continue
    }
    if (ext === '.go') {
      const block = /^\s*import\s*\(/.exec(raw)
      if (block) {
        const rest = raw.slice(block[0].length)
        const close = rest.indexOf(')')
        const first = close === -1 ? rest : rest.slice(0, close)
        for (const m of first.matchAll(/"([^"]+)"/g)) push(out, m[1], 'import', n)
        if (close !== -1) continue
        for (let j = i + 1; j < lines.length; j++) {
          const t = lines[j].trim()
          if (t.startsWith(')')) { i = j; break }
          const body = t.replace(/\)\s*$/, '')
          for (const m of body.matchAll(/"([^"]+)"/g)) push(out, m[1], 'import', j + 1)
          if (t.endsWith(')')) { i = j; break }
        }
        continue
      }
      const one = /^\s*import\s+(?:[\w.]+\s+)?"([^"]+)"/.exec(raw)
      if (one) push(out, one[1], 'import', n)
      continue
    }
    if (ext === '.rs') {
      const useRs = /^\s*(?:pub\s+)?use\s+([\w:{}*, ]+);/.exec(raw)
      if (useRs) push(out, useRs[1].replace(/[{}*]/g, '').replace(/\s+/g, ''), 'use', n)
      const modRs = /^\s*(?:pub\s+)?mod\s+(\w+)\s*;/.exec(raw)
      if (modRs) push(out, './' + modRs[1], 'mod', n)
      continue
    }
    const reqGeneric = /\b(?:require|require_once|include|import)\s*\(?\s*['"]([^'"]+)['"]/.exec(raw)
    if (reqGeneric) push(out, reqGeneric[1], 'include', n)
  }
  return out
}

const RESOLVE_EXT = ['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.json', '.py', '.go', '.rs']
const RESOLVE_INDEX = ['index.js', 'index.mjs', 'index.cjs', 'index.ts', 'index.tsx', 'index.jsx', '__init__.py', 'mod.rs', 'lib.rs']
const LOWER_CACHE = new WeakMap()

function candidates(base) {
  const list = []
  for (const ext of RESOLVE_EXT) list.push(base + ext)
  for (const idx of RESOLVE_INDEX) list.push(base === '' ? idx : base + '/' + idx)
  return list
}

function lowerMap(files) {
  let map = LOWER_CACHE.get(files)
  if (!map) {
    map = new Map()
    for (const rel of files) map.set(rel.toLowerCase(), rel)
    LOWER_CACHE.set(files, map)
  }
  return map
}

function lookup(files, candidate) {
  if (files.has(candidate)) return candidate
  if (process.platform === 'win32') return lowerMap(files).get(candidate.toLowerCase()) || null
  return null
}

/**
 * Resolve one specifier to a repository-relative file path.
 * Returns null for bare package names, standard library modules and unresolvable paths.
 * @param {string} fromRel importing file, repository relative
 * @param {string} spec raw specifier
 * @param {Set<string>} files known repository-relative paths
 * @param {'js'|'py'|'rust'|'other'} [flavour]
 */
export function resolveSpecifier(fromRel, spec, files, flavour = 'js') {
  if (!spec) return null
  const clean = String(spec).split(/[?#]/)[0].trim()
  if (!clean) return null
  const fromDir = path.posix.dirname(fromRel)
  const bases = []
  if (flavour === 'py' && clean.startsWith('.')) {
    const dots = /^\.+/.exec(clean)[0].length
    let up = fromDir
    for (let k = 1; k < dots; k++) up = path.posix.dirname(up)
    const rest = clean.slice(dots).replace(/\./g, '/')
    bases.push(rest ? path.posix.join(up, rest) : up)
  } else if (clean.startsWith('./') || clean.startsWith('../')) {
    bases.push(path.posix.join(fromDir, clean))
  } else if (clean.startsWith('/')) {
    bases.push(clean.replace(/^\/+/, ''))
  } else if (clean.startsWith('@/') || clean.startsWith('~/')) {
    const rest = clean.slice(2)
    bases.push(rest, 'src/' + rest)
  } else if (flavour !== 'js') {
    return null
  } else if (!clean.includes('/')) {
    return null
  } else if (!clean.startsWith('.')) {
    bases.push(clean.replace(/^\/+/, ''))
  }
  for (const base of bases) {
    const norm = path.posix.normalize(base).replace(/\/+$/, '')
    if (norm.startsWith('..')) continue
    for (const cand of candidates(norm)) {
      const hit = lookup(files, cand)
      if (hit) return hit
    }
  }
  return null
}

function flavourOf(ext) {
  if (ext === '.py') return 'py'
  if (ext === '.rs') return 'rust'
  if (JS_EXT.has(ext)) return 'js'
  return 'other'
}

/** Build the import graph for one index. */
export function buildGraph(files) {
  const known = new Set(files.map((f) => f.rel))
  const edges = new Map()
  const reverse = new Map()
  const external = []
  const unresolved = []
  let internalCount = 0
  for (const f of files) {
    const list = []
    for (const imp of f.imports || []) {
      const spec = String(imp.spec || '').trim()
      if (!spec) continue
      const target = resolveSpecifier(f.rel, spec, known, flavourOf(f.ext))
      if (!target) {
        if (spec.startsWith('.') || spec.startsWith('/') || spec.startsWith('@/')) unresolved.push({ from: f.rel, spec })
        else external.push({ from: f.rel, spec })
        continue
      }
      if (list.includes(target)) continue
      list.push(target)
      internalCount++
      const rev = reverse.get(target)
      if (rev) rev.push(f.rel)
      else reverse.set(target, [f.rel])
    }
    if (list.length) edges.set(f.rel, list)
  }
  return { edges, reverse, external, unresolved, internalCount }
}

/** Iterative Tarjan: recursion depth must not depend on the dependency chain. */
function stronglyConnected(nodes, edges) {
  const index = new Map()
  const low = new Map()
  const onStack = new Set()
  const stack = []
  const comps = []
  let counter = 0
  for (const root of nodes) {
    if (index.has(root)) continue
    index.set(root, counter)
    low.set(root, counter)
    counter++
    stack.push(root)
    onStack.add(root)
    const work = [{ v: root, i: 0, next: edges.get(root) || [] }]
    while (work.length) {
      const frame = work[work.length - 1]
      if (frame.i < frame.next.length) {
        const w = frame.next[frame.i++]
        if (!index.has(w)) {
          index.set(w, counter)
          low.set(w, counter)
          counter++
          stack.push(w)
          onStack.add(w)
          work.push({ v: w, i: 0, next: edges.get(w) || [] })
        } else if (onStack.has(w)) {
          low.set(frame.v, Math.min(low.get(frame.v), index.get(w)))
        }
        continue
      }
      work.pop()
      if (work.length) {
        const parent = work[work.length - 1].v
        low.set(parent, Math.min(low.get(parent), low.get(frame.v)))
      }
      if (low.get(frame.v) === index.get(frame.v)) {
        const comp = []
        for (;;) {
          const w = stack.pop()
          onStack.delete(w)
          comp.push(w)
          if (w === frame.v) break
        }
        comps.push(comp)
      }
    }
  }
  return comps
}

/** Follow real edges inside one component so the rendered path is a true cycle. */
function cyclePath(component, edges) {
  const members = new Set(component)
  const start = component[0]
  if (component.length === 1) return (edges.get(start) || []).includes(start) ? [start] : null
  const seen = new Set([start])
  const path = [start]
  let v = start
  for (let step = 0; step < component.length; step++) {
    const outs = edges.get(v) || []
    const back = path.length > 1 && outs.includes(start) ? start : null
    if (back) { path.push(start); return path.slice(0, -1) }
    const next = outs.find((w) => members.has(w) && !seen.has(w))
    if (!next) return null
    path.push(next)
    seen.add(next)
    v = next
  }
  return null
}

function rotateToMin(path) {
  let min = 0
  for (let i = 1; i < path.length; i++) if (path[i].localeCompare(path[min]) < 0) min = i
  return path.slice(min).concat(path.slice(0, min))
}

/** Tarjan SCCs of size > 1, plus self imports. Cycles are listed shortest first. */
export function findCycles(edges, { limit = 20 } = {}) {
  const nodes = new Set()
  for (const [from, tos] of edges) {
    nodes.add(from)
    for (const to of tos) nodes.add(to)
  }
  const comps = stronglyConnected([...nodes].sort(), edges)
  const cycles = []
  for (const comp of comps) {
    const path = cyclePath(comp.slice().sort(), edges)
    if (path) cycles.push(rotateToMin(path))
  }
  cycles.sort((a, b) => a.length - b.length || a[0].localeCompare(b[0]))
  const limited = cycles.slice(0, limit)
  Object.defineProperty(limited, 'total', { value: cycles.length, enumerable: false })
  return limited
}