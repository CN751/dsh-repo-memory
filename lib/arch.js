import path from 'node:path'

const ENTRY_RE = /(^|\/)(index|main|cli|app|server|setup|__main__|manage|program)(\.[a-z]+)?$/i
const TEST_RE = /(^|\/)(test|tests|__tests__|spec|specs)(\/|$)|(\.|-|_)(test|spec)\.[a-z]+$|(^|\/)(test_|.*_test\.)|^(test|tests|conftest)\.[a-z]+$/i

/** @param {string} rel */
export function isEntryFile(rel) {
  return ENTRY_RE.test(rel)
}

/** @param {string} rel */
export function isTestFile(rel) {
  return TEST_RE.test(rel)
}

/** Aggregate numbers for the graph view. */
export function graphSummary(graph, fileCount) {
  let edgeCount = 0
  for (const tos of graph.edges.values()) edgeCount += tos.length
  return {
    files: fileCount,
    edgeCount,
    importers: graph.reverse.size,
    external: graph.external.length,
    unresolved: graph.unresolved.length,
  }
}

export function topFanIn(graph, limit = 10) {
  const rows = []
  for (const [target, froms] of graph.reverse) rows.push({ rel: target, count: froms.length, froms })
  rows.sort((a, b) => b.count - a.count || a.rel.localeCompare(b.rel))
  return rows.slice(0, limit)
}

export function topFanOut(graph, limit = 10) {
  const rows = []
  for (const [from, tos] of graph.edges) rows.push({ rel: from, count: tos.length, tos })
  rows.sort((a, b) => b.count - a.count || a.rel.localeCompare(b.rel))
  return rows.slice(0, limit)
}

/** Files that nothing imports and that are not entry points, tests or configs. */
export function findOrphans(graph, files, { limit = 40 } = {}) {
  const imported = new Set(graph.reverse.keys())
  const out = []
  for (const f of files) {
    const rel = typeof f === 'string' ? f : f.rel
    if (imported.has(rel)) continue
    if (isEntryFile(rel) || isTestFile(rel)) continue
    if (/\.(config|d)\.(js|ts|mjs|cjs)$/.test(rel)) continue
    if (/(^|\/)(vite|webpack|rollup|jest|vitest|playwright|eslint|prettier|babel|tsconfig|tailwind)\.[a-z.]+$/.test(rel)) continue
    if (/\.(json|md|txt|yml|yaml|toml|lock|svg|png|jpg)$/i.test(rel)) continue
    out.push(rel)
  }
  out.sort()
  return out.slice(0, limit)
}

/**
 * Parse a layer spec such as "ui>service>data" into directory prefixes.
 * Accepts both `ui` and `src/ui`; the string is split on '>'.
 */
export function parseLayers(spec) {
  if (typeof spec !== 'string') return null
  const seen = new Set()
  const layers = []
  for (const part of spec.split('>')) {
    const layer = part.trim().replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/^\/+|\/+$/g, '')
    if (!layer || seen.has(layer)) continue
    seen.add(layer)
    layers.push(layer)
  }
  return layers.length > 1 ? layers : null
}

function layerOf(rel, layers) {
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]
    if (layer.endsWith('/')) {
      if (rel.startsWith(layer)) return i
    } else if (rel === layer || rel.startsWith(layer + '/')) {
      return i
    }
  }
  return -1
}

/**
 * Layers are ordered top to bottom: importing a lower layer is allowed,
 * importing an upper layer back is a violation.
 */
export function layerViolations(graph, layers, { limit = 40 } = {}) {
  const out = []
  for (const [from, tos] of graph.edges) {
    const fi = layerOf(from, layers)
    if (fi < 0) continue
    for (const to of tos) {
      const ti = layerOf(to, layers)
      if (ti < 0 || ti === fi) continue
      if (ti < fi) out.push({ from, to, fromLayer: layers[fi], toLayer: layers[ti] })
    }
  }
  out.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
  return out.slice(0, limit)
}

function short(rel, root) {
  return rel
}

/** Rendered text for the repo_imports tool. */
export function renderImports({ root, summary, file, imports, importers, trace, cycles, limit }) {
  const lines = []
  lines.push(root)
  lines.push(`${summary.files} files, ${summary.edgeCount} internal imports, ${summary.external} external, ${summary.unresolved} unresolved`)
  if (file) {
    lines.push('')
    lines.push(`imports of ${file} (${imports.length})`)
    if (!imports.length) lines.push('  (none)')
    for (const i of imports) {
      lines.push(`  -> ${i.target || '(external) ' + i.spec}${i.target ? '' : ''}`)
    }
    lines.push('')
    lines.push(`importers of ${file} (${importers.length})`)
    if (!importers.length) lines.push('  (none)')
    for (const i of importers) lines.push(`  <- ${i}`)
    if (trace && trace.length) {
      lines.push('')
      lines.push('transitive importers')
      for (const t of trace) lines.push(`  ${'  '.repeat(Math.max(0, t.depth - 1))}${t.rel}  (depth ${t.depth})`)
    }
  }
  if (cycles && cycles.length) {
    lines.push('')
    lines.push(`cycles (${cycles.total ?? cycles.length})`)
    for (const c of cycles) lines.push('  - ' + c.join(' -> ') + ' -> ' + c[0])
  }
  return lines.join('\n')
}

/** Rendered text for the repo_arch tool. */
export function renderArch({ root, summary, cycles, orphans, fanIn, violations, layers }) {
  const lines = []
  lines.push(root)
  lines.push(`${summary.files} files, ${summary.edgeCount} internal imports, ${summary.external} external`)
  lines.push('')
  lines.push(`cycles (${cycles.total ?? cycles.length})`)
  if (!cycles.length) lines.push('  none')
  for (const c of cycles) lines.push('  - ' + c.join(' -> ') + ' -> ' + c[0])
  lines.push('')
  lines.push(`orphans (${orphans.length})  no importers, not an entry point, test or config`)
  if (!orphans.length) lines.push('  none')
  for (const o of orphans) lines.push('  - ' + o)
  lines.push('')
  lines.push('most imported files')
  if (!fanIn.length) lines.push('  none')
  for (const r of fanIn) lines.push(`  ${String(r.count).padStart(4)}  ${r.rel}`)
  if (layers) {
    lines.push('')
    lines.push(`layer violations (${violations.length})  ${layers.join(' > ')}`)
    if (!violations.length) lines.push('  none')
    for (const v of violations) lines.push(`  ${v.from} (${v.fromLayer}) -> ${v.to} (${v.toLayer})`)
  }
  return lines.join('\n')
}