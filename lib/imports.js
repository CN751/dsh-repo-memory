import path from 'node:path'

/** Line comments and doc comments are skipped so commented-out imports do not count. */
const COMMENT_PREFIX = ['//', '#', '*', '/*', '--']

const JS_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts'])
const CODE_EXT = new Set([...JS_EXT, '.py', '.go', '.rs', '.java', '.kt', '.rb', '.php', '.cs', '.swift', '.scala'])

function isComment(line) {
  const t = line.trimStart()
  for (const p of COMMENT_PREFIX) if (t.startsWith(p)) return true
  return false
}

function push(out, spec, kind, line) {
  if (!spec) return
  const last = out[out.length - 1]
  if (last && last.spec === spec && last.line === line) return
  out.push({ spec, kind, line })
}

/**
 * Extract import specifiers from one source file.
 * Heuristic and line based, mirroring the symbol extractor's philosophy.
 * @param {string} source file text
 * @param {string} ext lower-case extension including the dot
 * @returns {{ spec: string, kind: string, line: number }[]}
 */
export function extractImports(source, ext) {
  if (!source || !CODE_EXT.has(ext)) return []
  const out = []
  const lines = source.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (isComment(raw)) continue
    const n = i + 1
    if (JS_EXT.has(ext)) {
      const from = /^\s*(?:import|export)\b[^'"`]*?\bfrom\s*['"]([^'"]+)['"]/.exec(raw)
      if (from) { push(out, from[1], 'static', n); continue }
      const bare = /^\s*import\s*['"]([^'"]+)['"]/.exec(raw)
      if (bare) { push(out, bare[1], 'side-effect', n); continue }
      const req = /\brequire\(\s*['"]([^'"]+)['"]\s*\)/.exec(raw)
      if (req) { push(out, req[1], 'require', n); continue }
      const dyn = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/.exec(raw)
      if (dyn) push(out, dyn[1], 'dynamic', n)
      continue
    }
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
      if (/^\s*import\s+\(/.test(raw)) {
        for (let j = i + 1; j < lines.length; j++) {
          const t = lines[j].trim()
          if (t.startsWith(')')) { i = j; break }
          const m = /^(?:[\w.]+\s+)?"([^"]+)"/.exec(t)
          if (m) push(out, m[1], 'import', j + 1)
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

function toPosix(p) {
  return p.split(path.sep).join('/')
}

const RESOLVE_EXT = ['', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.json', '.py', '.go', '.rs']
const RESOLVE_INDEX = ['index.js', 'index.mjs', 'index.cjs', 'index.ts', 'index.tsx', 'index.jsx', '__init__.py', 'mod.rs', 'lib.rs']

function candidates(base) {
  const list = []
  for (const ext of RESOLVE_EXT) list.push(base + ext)
  for (const idx of RESOLVE_INDEX) list.push(base === '' ? idx : base + '/' + idx)
  return list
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
  const fromDir = path.posix.dirname(fromRel)
  let bases = []
  if (flavour === 'py' && spec.startsWith('.')) {
    const dots = /^\.+/.exec(spec)[0].length
    let up = fromDir
    for (let k = 1; k < dots; k++) up = path.posix.dirname(up)
    const rest = spec.slice(dots).replace(/\./g, '/')
    bases.push(rest ? path.posix.join(up, rest) : up)
  } else if (spec.startsWith('./') || spec.startsWith('../')) {
    bases.push(path.posix.join(fromDir, spec))
  } else if (spec.startsWith('/')) {
    bases.push(spec.replace(/^\/+/, ''))
  } else if (spec.startsWith('@/') || spec.startsWith('~/')) {
    const rest = spec.slice(2)
    bases.push(rest, 'src/' + rest)
  } else if (flavour !== 'js') {
    return null
  } else if (!spec.includes('/')) {
    return null
  } else if (!spec.startsWith('.')) {
    // bare package or alias; try only an exact repository-relative hit
    bases.push(spec.replace(/^\/+/, ''))
  }
  for (const base of bases) {
    const norm = path.posix.normalize(base)
    if (norm.startsWith('..')) continue
    for (const cand of candidates(norm)) {
      if (files.has(cand)) return cand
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

/**
 * Build the import graph for one index.
 * @param {{ rel: string, ext: string, imports?: { spec: string }[] }[]} files
 * @returns {{ edges: Map<string,string[]>, reverse: Map<string,string[]>, external: {from:string,spec:string}[], unresolved: {from:string,spec:string}[], internalCount: number }}
 */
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
      if (target === f.rel) continue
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

function stronglyConnected(nodes, edges) {
  const index = new Map()
  const low = new Map()
  const onStack = new Set()
  const stack = []
  const comps = []
  let counter = 0
  const strong = (v) => {
    index.set(v, counter)
    low.set(v, counter)
    counter++
    stack.push(v)
    onStack.add(v)
    for (const w of edges.get(v) || []) {
      if (!index.has(w)) {
        strong(w)
        low.set(v, Math.min(low.get(v), low.get(w)))
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), index.get(w)))
      }
    }
    if (low.get(v) === index.get(v)) {
      const comp = []
      for (;;) {
        const w = stack.pop()
        onStack.delete(w)
        comp.push(w)
        if (w === v) break
      }
      comps.push(comp)
    }
  }
  for (const v of nodes) if (!index.has(v)) strong(v)
  return comps
}

/** Tarjan SCCs of size > 1, plus self imports. Cycles are listed shortest first. */
export function findCycles(edges, { limit = 20 } = {}) {
  const nodes = new Set()
  for (const [from, tos] of edges) {
    nodes.add(from)
    for (const to of tos) nodes.add(to)
  }
  const comps = stronglyConnected([...nodes].sort(), edges)
  const cycles = comps
    .filter((c) => c.length > 1)
    .map((c) => c.slice().sort())
    .sort((a, b) => a.length - b.length || a[0].localeCompare(b[0]))
  return cycles.slice(0, limit)
}