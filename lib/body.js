/**
 * Read one symbol's body from the indexed repository. Locates the definition,
 * estimates where it ends (brace balance, or indentation for Python-like
 * languages) and returns numbered lines with a little context, so the caller
 * does not have to read the whole file.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { search } from './search.js'
import { findRel, normalizeRel } from './rel.js'

const INDENT_EXTS = new Set(['.py', '.rb', '.yaml', '.yml', '.toml', '.coffee', '.ex', '.exs', '.nim'])
const MAX_LINES = 400

function indentOf(line) {
  const match = /^[ \t]*/.exec(line)
  return match ? match[0].length : 0
}

/** Index of the closing slash of a regex literal on one line, or -1. */
function regexEnd(line, start) {
  let inClass = false
  for (let k = start + 1; k < line.length; k++) {
    const c = line[k]
    if (c === '\\') { k++; continue }
    if (c === '[') { inClass = true; continue }
    if (c === ']') { inClass = false; continue }
    if (c === '/' && !inClass) return k
  }
  return -1
}

/** End of a brace-delimited body, starting at startIdx. -1 means never closed. */
function braceEnd(lines, startIdx) {
  let depth = 0
  let paren = 0
  let opened = false
  let mode = 'code'
  let quote = ''
  let lastSig = ''
  for (let i = startIdx; i < lines.length; i++) {
    const line = lines[i]
    for (let j = 0; j < line.length; j++) {
      const ch = line[j]
      const next = line[j + 1]
      if (mode === 'string') {
        if (ch === '\\') { j++; continue }
        if (ch === quote) { mode = 'code'; lastSig = quote }
        continue
      }
      if (mode === 'block') {
        if (ch === '*' && next === '/') { mode = 'code'; j++ }
        continue
      }
      if (ch === '/' && next === '/') break
      if (ch === '/' && next === '*') { mode = 'block'; j++; continue }
      if (ch === '/') {
        // A /.../ literal is not code: braces and quotes inside it must not
        // affect the balance. Only a slash in operand position can start one.
        const operand = lastSig === '' || /[=(:,![&|?{};+\-*%<>~^]/.test(lastSig)
        const end = operand ? regexEnd(line, j) : -1
        if (end !== -1) { j = end; lastSig = '/'; continue }
      }
      if (ch === '"' || ch === "'" || ch === '`') { mode = 'string'; quote = ch; continue }
      if (ch === '(') { paren++; lastSig = ch; continue }
      if (ch === ')') { if (paren > 0) paren--; lastSig = ch; continue }
      if (ch === '{') {
        // A brace inside the parameter list is a default value, not the body.
        if (!opened && paren > 0) { lastSig = ch; continue }
        depth++
        opened = true
        lastSig = ch
        continue
      }
      if (ch === '}') {
        if (!opened) continue
        depth--
        if (depth <= 0) return i
        continue
      }
      if (ch !== ' ' && ch !== '\t' && ch !== '\r') lastSig = ch
    }
  }
  return opened ? -1 : startIdx
}

/** End of an indentation-delimited body (Python, Ruby, YAML...). */
function indentEnd(lines, startIdx) {
  const base = indentOf(lines[startIdx])
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) continue
    if (indentOf(line) <= base) {
      let end = i - 1
      while (end > startIdx && !lines[end].trim()) end--
      return end
    }
  }
  let end = lines.length - 1
  while (end > startIdx && !lines[end].trim()) end--
  return end
}

function pickSymbol(index, name, file) {
  const matches = []
  for (const f of index.files) {
    for (const s of f.symbols) {
      if (s.name !== name) continue
      if (file && f.rel !== file) continue
      matches.push({ symbol: s, file: f.rel })
    }
  }
  matches.sort((a, b) => a.file.localeCompare(b.file) || a.symbol.line - b.symbol.line)
  return matches
}

/**
 * @param {object} index Built symbol index.
 * @param {{ symbol?: string, file?: string, context?: number, maxLines?: number }} [opts]
 * @returns {Promise<object>} { error } or the located body.
 */
export async function symbolBody(index, opts = {}) {
  const name = String(opts.symbol || '').trim()
  if (!name) return { error: 'symbol is empty' }
  const wanted = normalizeRel(opts.file)
  const file = wanted ? findRel(index.files.map((f) => f.rel), wanted) || wanted : ''
  const context = Math.max(0, Math.min(10, Number(opts.context == null ? 3 : opts.context) || 0))
  const maxLines = Math.max(1, Math.min(MAX_LINES, Number(opts.maxLines == null ? 120 : opts.maxLines) || 120))

  let matches = pickSymbol(index, name, file)
  if (!matches.length) {
    const near = search(index, name, { limit: 5 })
    const names = [...new Set(near.hits.map((hit) => hit.name))]
    return {
      error: 'symbol not found: ' + name + (file ? ' in ' + file : '') + (names.length ? ' (closest: ' + names.join(', ') + ')' : ''),
    }
  }

  const target = matches[0]
  const abs = path.join(index.root, ...target.file.split('/'))
  let text
  try {
    text = await fs.readFile(abs, 'utf8')
  } catch (error) {
    return { error: 'cannot read ' + target.file + ': ' + (error instanceof Error ? error.message : String(error)) }
  }
  const lines = text.split(/\r?\n/)
  const startIdx = Math.max(0, target.symbol.line - 1)
  if (startIdx >= lines.length) return { error: 'line ' + target.symbol.line + ' is outside ' + target.file }
  const ext = path.extname(target.file).toLowerCase()
  let endIdx
  if (INDENT_EXTS.has(ext)) {
    endIdx = indentEnd(lines, startIdx)
  } else {
    endIdx = braceEnd(lines, startIdx)
    if (endIdx === -1) endIdx = indentEnd(lines, startIdx)
  }
  if (endIdx < startIdx) endIdx = startIdx

  const naturalEnd = endIdx
  const bodyEnd = Math.min(naturalEnd, startIdx + maxLines - 1)
  const first = Math.max(0, startIdx - context)
  const last = Math.min(lines.length - 1, bodyEnd + context)
  const numbered = []
  for (let i = first; i <= last; i++) numbered.push({ n: i + 1, text: lines[i] })

  return {
    symbol: name,
    file: target.file,
    kind: target.symbol.kind,
    signature: target.symbol.signature,
    startLine: startIdx + 1,
    endLine: naturalEnd + 1,
    truncated: naturalEnd > bodyEnd,
    maxLines,
    context,
    others: matches.slice(1, 6).map((m) => m.file + ':' + m.symbol.line),
    numbered,
  }
}
