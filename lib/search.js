/**
 * dsh-repo-memory / lib/search.js
 * Pure functions over an index produced by lib/store.js:
 * ranked symbol search (BM25 + name boosts), reference lookup, outline rendering.
 */
import fs from 'node:fs/promises'
import path from 'node:path'

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'or', 'to', 'in', 'is', 'for', 'on', 'with', 'return', 'const', 'let', 'var', 'function', 'def', 'class', 'public', 'private'])
const KIND_WEIGHT = { class: 3, interface: 3, struct: 3, trait: 3, enum: 3, function: 2, method: 2, impl: 1, type: 1, const: 1, var: 1, mod: 1, macro: 1, other: 0 }
const KIND_ORDER = ['class', 'interface', 'struct', 'trait', 'enum', 'function', 'method', 'impl', 'type', 'const', 'var', 'mod', 'macro', 'other']

export function tokenize(name) {
  if (!name) return []
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((t) => t.toLowerCase())
}

function pathTokens(rel) {
  const out = []
  for (const part of rel.split('/')) {
    const base = part.replace(/\.[A-Za-z0-9]+$/, '')
    for (const t of tokenize(base)) if (t.length > 1) out.push(t)
  }
  return out
}

export function prepare(index) {
  if (index.__search) return index.__search
  const docs = []
  const df = new Map()
  let total = 0
  for (let fi = 0; fi < index.files.length; fi++) {
    const file = index.files[fi]
    const pt = pathTokens(file.rel)
    for (let si = 0; si < file.symbols.length; si++) {
      const sym = file.symbols[si]
      const tf = new Map()
      for (const t of tokenize(sym.name)) tf.set(t, (tf.get(t) || 0) + 3)
      for (const t of tokenize(sym.signature || '')) if (!STOP.has(t)) tf.set(t, (tf.get(t) || 0) + 1)
      for (const t of pt) tf.set(t, (tf.get(t) || 0) + 1)
      let len = 0
      for (const v of tf.values()) len += v
      docs.push({ fi, si, sym, tf, len })
      total += len
      for (const t of tf.keys()) df.set(t, (df.get(t) || 0) + 1)
    }
  }
  index.__search = { docs, df, avgLen: docs.length ? total / docs.length : 0 }
  return index.__search
}

function fuzzyHit(query, name) {
  const q = query.toLowerCase()
  const n = name.toLowerCase()
  let i = 0
  for (const ch of n) {
    if (ch === q[i]) i++
    if (i === q.length) return true
  }
  return q.length === 0
}

export function search(index, query, opts = {}) {
  const limit = Math.max(1, Math.min(50, opts.limit == null ? 20 : opts.limit))
  const terms = [...new Set(tokenize(query))]
  const kind = opts.kind
  const prefix = (opts.pathPrefix || '').replace(/\\/g, '/')
  if (!terms.length && !query.trim()) return { hits: [], total: 0, mode: 'bm25' }

  const { docs, df, avgLen } = prepare(index)
  const N = docs.length || 1
  const k1 = 1.2
  const b = 0.75
  const q = String(query).trim().toLowerCase()
  let scored = []

  for (const d of docs) {
    if (kind && d.sym.kind !== kind) continue
    if (prefix && !(index.files[d.fi].rel === prefix || index.files[d.fi].rel.startsWith(prefix + '/'))) continue
    let score = 0
    let hit = 0
    for (const t of terms) {
      const f = d.tf.get(t)
      if (!f) continue
      hit++
      const n = df.get(t) || 0
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5))
      score += (idf * (f * (k1 + 1))) / (f + k1 * (1 - b + (b * d.len) / (avgLen || 1)))
    }
    if (!hit) continue
    const nameTokens = new Set(tokenize(d.sym.name))
    let nameHit = 0
    for (const t of terms) if (nameTokens.has(t)) nameHit++
    const nameCoverage = nameHit / terms.length
    if (terms.length > 1 && nameCoverage === 0 && hit / terms.length < 0.6) continue
    score *= 0.35
    if (nameCoverage > 0) score += nameCoverage * 14
    const name = d.sym.name.toLowerCase()
    if (name === q) score += 60
    else if (name.startsWith(q)) score += 12
    else if (name.includes(q)) score += 6
    score += (KIND_WEIGHT[d.sym.kind] || 0) * 1.5
    scored.push({ score, d })
  }

  let mode = 'bm25'
  if (!scored.length && q.length >= 3) {
    mode = 'fuzzy'
    for (const d of docs) {
      if (kind && d.sym.kind !== kind) continue
      if (prefix && !(index.files[d.fi].rel === prefix || index.files[d.fi].rel.startsWith(prefix + '/'))) continue
      if (!fuzzyHit(q, d.sym.name)) continue
      scored.push({ score: 100 / (1 + d.sym.name.length), d })
    }
  }

  scored.sort((a, b2) => b2.score - a.score || a.d.sym.name.localeCompare(b2.d.sym.name))
  // Exact-name hit: drop the long tail of partial-token matches, e.g. every `const files`
  // when the query is `collectFiles`. Scores below 30% of the exact hit are noise.
  if (scored.length > 4 && scored[0].d.sym.name.toLowerCase() === q) {
    const floor = scored[0].score * 0.3
    scored = scored.filter((entry) => entry.score >= floor)
  }
  const hits = scored.slice(0, limit).map(({ score, d }) => ({
    name: d.sym.name,
    kind: d.sym.kind,
    file: index.files[d.fi].rel,
    line: d.sym.line,
    signature: d.sym.signature,
    score: Math.round(score * 10) / 10,
  }))
  return { hits, total: scored.length, mode }
}

export async function impact(index, symbol, opts = {}) {
  const name = String(symbol || '').trim()
  if (!name) return { symbol: name, error: 'symbol is empty' }
  const budget = opts.maxBytes == null ? 24 * 1024 * 1024 : opts.maxBytes
  const limit = opts.limit == null ? 80 : opts.limit
  const definitions = []
  for (const f of index.files) {
    for (const s of f.symbols) {
      if (s.name === name) definitions.push({ file: f.rel, line: s.line, kind: s.kind })
    }
  }
  const defSet = new Set(definitions.map((d) => d.file + ':' + d.line))
  const refs = []
  let scanned = 0
  let skipped = 0
  let bytes = 0

  for (const f of index.files) {
    if (bytes >= budget) {
      skipped++
      continue
    }
    let text = ''
    try {
      text = await fs.readFile(path.join(index.root, f.rel), 'utf8')
    } catch {
      continue
    }
    scanned++
    bytes += Buffer.byteLength(text)
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (!line.includes(name)) continue
      if (line.length > 4000) continue
      const tokens = line.split(/[^A-Za-z0-9_$]+/)
      if (tokens.indexOf(name) === -1) continue
      const key = f.rel + ':' + (i + 1)
      if (defSet.has(key)) continue
      refs.push({ file: f.rel, line: i + 1, text: line.trim().slice(0, 160) })
    }
  }

  refs.sort((a, b2) => (a.file === b2.file ? a.line - b2.line : a.file.localeCompare(b2.file)))
  const fileSet = new Set(refs.map((r) => r.file))
  return {
    symbol: name,
    definitions,
    references: refs.slice(0, limit),
    totalReferences: refs.length,
    files: fileSet.size,
    scanned,
    skipped,
    truncated: refs.length > limit || skipped > 0,
  }
}

export function renderMap(index, opts = {}) {
  const prefix = (opts.pathPrefix || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')
  const depth = Math.max(1, Math.min(6, opts.depth == null ? 2 : opts.depth))
  const maxFiles = opts.maxFiles == null ? 120 : opts.maxFiles
  const maxSymbols = opts.maxSymbols == null ? 6 : opts.maxSymbols
  const maxChars = opts.maxChars == null ? 14000 : opts.maxChars

  const files = index.files.filter((f) => !prefix || f.rel === prefix || f.rel.startsWith(prefix + '/'))
  const groups = new Map()
  for (const f of files) {
    const parts = f.rel.split('/')
    const dirParts = parts.slice(0, Math.max(1, Math.min(depth, parts.length - 1)))
    const dir = parts.length > 1 ? dirParts.join('/') : '.'
    if (!groups.has(dir)) groups.set(dir, [])
    groups.get(dir).push(f)
  }

  const out = []
  out.push('root ' + index.root)
  out.push('files ' + index.files.length + '  symbols ' + (index.stats ? index.stats.symbols : '?') + '  built ' + (index.builtAt || '?'))
  if (prefix) out.push('scope ' + prefix)
  out.push('')

  let shown = 0
  let chars = 0
  const dirs = [...groups.keys()].sort()
  for (const dir of dirs) {
    const heading = dir === '.' ? './' : dir + '/'
    const group = groups.get(dir).slice().sort((a, b2) => a.rel.localeCompare(b2.rel))
    const header = heading + '  (' + group.length + ' files)'
    if (chars + header.length > maxChars || shown >= maxFiles) break
    out.push(header)
    chars += header.length
    for (const f of group) {
      if (shown >= maxFiles || chars > maxChars) break
      const base = f.rel.slice(f.rel.lastIndexOf('/') + 1)
      const line = '  ' + base + '  [' + f.symbols.length + ' syms]'
      out.push(line)
      chars += line.length
      shown++
      const syms = f.symbols
        .slice()
        .sort((a, b2) => (KIND_ORDER.indexOf(a.kind) === -1 ? 99 : KIND_ORDER.indexOf(a.kind)) - (KIND_ORDER.indexOf(b2.kind) === -1 ? 99 : KIND_ORDER.indexOf(b2.kind)) || a.line - b2.line)
        .slice(0, maxSymbols)
      for (const s of syms) {
        if (chars > maxChars) break
        const sline = '    L' + s.line + ' ' + s.kind + ' ' + s.name + (s.signature ? '  ' + s.signature.slice(0, 90) : '')
        out.push(sline)
        chars += sline.length
      }
    }
  }
  if (shown < files.length) {
    out.push('')
    out.push('... truncated: showing ' + shown + ' of ' + files.length + ' files; narrow with path or raise max_files')
  }
  return out.join('\n')
}

/**
 * Flat view of the working tree: one line per changed file, annotated with the
 * symbols the index knows for it. Deleted files are listed without symbols.
 */
export function renderChanged(index, changed, opts = {}) {
  if (!changed || !changed.ok) return 'repo_map changed: ' + ((changed && changed.error) || 'could not read git status')
  const prefix = String(opts.pathPrefix || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')
  const maxFiles = opts.maxFiles == null ? 200 : opts.maxFiles
  const maxSymbols = opts.maxSymbols == null ? 6 : opts.maxSymbols
  const byRel = new Map(index.files.map((file) => [file.rel, file]))
  const files = changed.files.filter((file) => !prefix || file.rel === prefix || file.rel.startsWith(prefix + '/'))

  const out = []
  out.push('root ' + index.root + '  changed vs ' + changed.base + '  ' + files.length + ' file' + (files.length === 1 ? '' : 's'))
  if (!files.length) {
    out.push('working tree clean: no staged, unstaged or untracked changes')
    return out.join('\n')
  }

  let shown = 0
  for (const file of files) {
    if (shown >= maxFiles) {
      out.push('... truncated; raise max_files for the rest')
      break
    }
    shown++
    const entry = byRel.get(file.rel)
    const rename = file.from ? '  (from ' + file.from + ')' : ''
    const tag = file.status === 'D' ? '  [deleted]' : entry ? '  [' + entry.symbols.length + ' syms]' : '  [not indexed]'
    out.push(file.status + '  ' + file.rel + rename + tag)
    if (!entry || file.status === 'D') continue
    const symbols = entry.symbols
      .slice()
      .sort((a, b) => (KIND_ORDER.indexOf(a.kind) === -1 ? 99 : KIND_ORDER.indexOf(a.kind)) - (KIND_ORDER.indexOf(b.kind) === -1 ? 99 : KIND_ORDER.indexOf(b.kind)) || a.line - b.line)
      .slice(0, maxSymbols)
    for (const symbol of symbols) {
      out.push('    L' + symbol.line + ' ' + symbol.kind + ' ' + symbol.name + (symbol.signature ? '  ' + symbol.signature.slice(0, 90) : ''))
    }
  }
  return out.join('\n')
}
