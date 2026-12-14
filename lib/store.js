/**
 * dsh-repo-memory / lib/store.js
 * Walks a repository, extracts symbols, and keeps a JSON cache so later
 * calls only re-parse files whose mtime/size changed.
 */
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import fs from 'node:fs/promises'
import path from 'node:path'
import { collectFiles } from './walk.js'
import { extractSymbols } from './symbols.js'
import { extractImports } from './imports.js'

// Bump whenever extraction or import parsing changes what a cached entry means:
// 4 — Unicode identifiers in JS/TS/Python (v0.5.0).
export const CACHE_VERSION = 4

export function dshHome() {
  return process.env.DSH_HOME || path.join(homedir(), '.dsh')
}

export function rootKey(root) {
  const abs = path.resolve(root)
  const key = process.platform === 'win32' ? abs.toLowerCase() : abs
  return createHash('sha1').update(key).digest('hex').slice(0, 16)
}

export function cachePath(root) {
  return path.join(dshHome(), 'cache', 'repo-index', rootKey(root) + '.json')
}

async function pool(items, limit, worker) {
  let next = 0
  const size = Math.max(1, Math.min(limit, items.length))
  const runners = []
  for (let r = 0; r < size; r++) {
    runners.push((async () => {
      for (;;) {
        const i = next++
        if (i >= items.length) return
        await worker(items[i], i)
      }
    })())
  }
  await Promise.all(runners)
}

async function loadCached(root) {
  try {
    const raw = await fs.readFile(cachePath(root), 'utf8')
    const data = JSON.parse(raw)
    if (data && data.version === CACHE_VERSION && Array.isArray(data.files)) return data
  } catch {
    /* no usable cache */
  }
  return null
}

async function saveCache(root, data) {
  const file = cachePath(root)
  try {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const tmp = file + '.tmp'
    await fs.writeFile(tmp, JSON.stringify(data), 'utf8')
    await fs.rename(tmp, file)
  } catch {
    /* cache is best effort */
  }
}

const inflight = new Map()

/**
 * Build (or refresh) the symbol index for one root directory.
 * @param {string} root absolute directory
 * @param {{ maxFiles?: number, maxFileBytes?: number, respectGitignore?: boolean, ignoreDirs?: string[], force?: boolean }} [opts]
 */
export async function buildIndex(root, opts = {}) {
  const abs = path.resolve(root)
  const started = Date.now()
  const entries = await collectFiles(abs, {
    maxFiles: opts.maxFiles,
    maxFileBytes: opts.maxFileBytes,
    respectGitignore: opts.respectGitignore,
    ignoreDirs: opts.ignoreDirs,
  })
  const cached = opts.force ? null : await loadCached(abs)
  const prev = new Map()
  if (cached) for (const f of cached.files) prev.set(f.rel, f)

  const files = new Array(entries.length)
  let parsed = 0
  let reused = 0
  let bytes = 0

  await pool(entries, 16, async (entry, i) => {
    const old = prev.get(entry.rel)
    if (old && !old.unreadable && old.mtimeMs === entry.mtimeMs && old.size === entry.size && Array.isArray(old.symbols) && Array.isArray(old.imports)) {
      files[i] = old
      reused++
      return
    }
    let text = null
    let unreadable = false
    try {
      text = await fs.readFile(entry.abs, 'utf8')
    } catch {
      // A transient EBUSY/EPERM/EMFILE must not be cached as an empty file:
      // the record keeps the real size and mtime, so a later build would reuse
      // it forever. Mark it and retry on the next build.
      unreadable = true
    }
    bytes += entry.size
    const record = {
      rel: entry.rel,
      ext: entry.ext,
      size: entry.size,
      mtimeMs: entry.mtimeMs,
      lines: text ? text.split('\n').length : 0,
      symbols: text ? extractSymbols(text, entry.ext).filter((s) => s.name.length > 1) : [],
      imports: text ? extractImports(text, entry.ext) : [],
    }
    if (unreadable) record.unreadable = true
    files[i] = record
    parsed++
  })

  const kept = files.filter(Boolean)
  let symbols = 0
  for (const f of kept) symbols += f.symbols.length
  const index = {
    version: CACHE_VERSION,
    root: abs,
    builtAt: new Date().toISOString(),
    stats: {
      files: kept.length,
      symbols,
      parsed,
      reused,
      parsedBytes: bytes,
      fileCount: entries.length,
      truncated: Number(opts.maxFiles) > 0 && entries.length >= Number(opts.maxFiles),
      durationMs: Date.now() - started,
    },
    files: kept,
  }
  await saveCache(abs, index)
  return index
}

/** Cached build with in-flight de-duplication for concurrent tool calls. */
export function getIndex(root, opts = {}) {
  const abs = path.resolve(root)
  const key = abs + '|' + (opts.maxFiles || 0) + '|' + (opts.maxFileBytes || 0) + '|' + (opts.respectGitignore === false ? 0 : 1)
    + '|' + (Array.isArray(opts.ignoreDirs) ? opts.ignoreDirs.join(',') : '') + '|' + (opts.force ? 1 : 0)
  const running = inflight.get(key)
  if (running) return running
  const job = buildIndex(abs, opts).finally(() => inflight.delete(key))
  inflight.set(key, job)
  return job
}
