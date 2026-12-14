/**
 * Working-tree status through the git CLI, kept separate from index building so
 * the changed-files view needs no full scan and stays testable without a DSH
 * runtime.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const MAX_BUFFER = 64 * 1024 * 1024

async function git(root, args) {
  const { stdout } = await run('git', ['-C', root, ...args], { windowsHide: true, maxBuffer: MAX_BUFFER })
  return stdout
}

/** Turn a spawn failure into text that says what is actually wrong. */
function gitError(error, prefix) {
  if (error && (error.code === 'ENOENT' || error.code === 'EACCES')) {
    return prefix + ': git is not installed or not on PATH'
  }
  const stderr = error && error.stderr ? String(error.stderr).trim() : ''
  return prefix + ': ' + (stderr || (error instanceof Error ? error.message : String(error)))
}

function splitZ(text) {
  return String(text || '').split('\0').filter((part) => part.length > 0)
}

/** `git diff --name-status -z`: status, then one path, or old then new for renames. */
function parseNameStatus(text) {
  const parts = splitZ(text)
  const files = []
  for (let i = 0; i < parts.length; i++) {
    const status = parts[i][0]
    if (status === 'R' || status === 'C') {
      const from = parts[++i]
      const rel = parts[++i]
      if (rel) files.push({ rel, status, from })
    } else {
      const rel = parts[++i]
      if (rel) files.push({ rel, status })
    }
  }
  return files
}

/** `git status --porcelain -z`: XY<space>path, then the old path for renames. */
function parseStatus(text) {
  const parts = splitZ(text)
  const files = []
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]
    if (entry.length < 4) continue
    const x = entry[0]
    const y = entry[1]
    let status = x !== ' ' ? x : y
    const rel = entry.slice(3)
    if (!rel) continue
    if (status === 'R' || status === 'C') {
      const from = parts[++i]
      files.push({ rel, status, from })
    } else {
      if (status === '?') status = 'A'
      files.push({ rel, status })
    }
  }
  return files
}

/**
 * Files with staged, unstaged or untracked changes, or files that differ from a
 * git ref. Returns { ok, base, files: [{ rel, status, from? }], error }.
 */
export async function changedFiles(root, opts = {}) {
  const since = opts.since ? String(opts.since) : ''
  try {
    const inside = await git(root, ['rev-parse', '--is-inside-work-tree'])
    if (inside.trim() !== 'true') return { ok: false, base: since || 'HEAD', files: [], error: 'not a git working tree: ' + root }
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: false, base: since || 'HEAD', files: [], error: 'git is not installed or not on PATH' }
    return { ok: false, base: since || 'HEAD', files: [], error: 'not a git repository: ' + root }
  }

  let base = since || 'HEAD'
  let files = []
  try {
    if (since) {
      files = parseNameStatus(await git(root, ['diff', '--name-status', '-z', since, '--']))
      const untracked = await git(root, ['ls-files', '--others', '--exclude-standard', '-z'])
      const known = new Set(files.map((file) => file.rel))
      for (const rel of splitZ(untracked)) if (!known.has(rel)) files.push({ rel, status: 'A' })
    } else {
      files = parseStatus(await git(root, ['status', '--porcelain', '-z']))
    }
  } catch (error) {
    const stderr = error && error.stderr ? String(error.stderr).trim() : ''
    const message = stderr || (error instanceof Error ? error.message : String(error))
    return { ok: false, base, files: [], error: 'git failed: ' + message }
  }

  const seen = new Map()
  for (const file of files) if (file.rel && !seen.has(file.rel)) seen.set(file.rel, file)
  return { ok: true, base, files: [...seen.values()].sort((a, b) => a.rel.localeCompare(b.rel)), error: null }
}

/**
 * Every file git considers part of the working tree: tracked files plus
 * untracked files that are not ignored, with git's own ignore semantics
 * (nested .gitignore, .git/info/exclude, global excludes). Returns
 * { ok, files: [rel], error }.
 */
export async function listFiles(root) {
  try {
    const inside = await git(root, ['rev-parse', '--is-inside-work-tree'])
    if (inside.trim() !== 'true') return { ok: false, files: [], error: 'not a git working tree: ' + root }
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: false, files: [], error: 'git is not installed or not on PATH' }
    return { ok: false, files: [], error: 'not a git repository: ' + root }
  }
  try {
    const listed = splitZ(await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']))
    return { ok: true, files: listed.filter(Boolean).sort((a, b) => a.localeCompare(b)), error: null }
  } catch (error) {
    return { ok: false, files: [], error: gitError(error, 'git ls-files failed') }
  }
}