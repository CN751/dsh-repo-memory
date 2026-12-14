/**
 * dsh-repo-memory - filesystem walker.
 * Zero dependencies: only node: built-in modules are used.
 *
 * Contract: CONTRACT.md, section lib/walk.js.
 * Ignore handling is a practical subset of gitignore:
 *   - blank lines and lines starting with '#' are skipped; a leading '#' or '!'
 *     can be escaped with a backslash
 *   - '!pattern' re-includes a path, the last matching rule wins
 *   - a trailing '/' makes a rule directory-only
 *   - a leading '/' (or a '/' inside the pattern) anchors the rule to root,
 *     otherwise the rule matches the basename at any depth
 *   - '*' stays inside one path segment, '**' crosses segments, '?' and '[a-z]'
 *     follow glob conventions
 *   - a directory rule also covers that directory's descendants, while a
 *     negation rule covers only its exact path (git semantics: files below an
 *     excluded directory cannot be re-included)
 */
import fs from 'node:fs';
import path from 'node:path';
import { listFiles as gitListFiles } from './git.js';

/** Source extensions indexed by the codebase-memory plugin. */
export const DEFAULT_EXTENSIONS = Object.freeze([
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.cs',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.rb',
  '.php',
  '.swift',
  '.scala',
  '.lua',
  '.sh',
  '.sql',
  '.vue',
  '.svelte',
]);

/** Directory names skipped by default during traversal. */
export const DEFAULT_IGNORE_DIRS = Object.freeze([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  'coverage',
  'vendor',
  'target',
  '.venv',
  '__pycache__',
  '.cache',
]);

/** Default cap on the number of files returned by collectFiles(). */
export const DEFAULT_MAX_FILES = 20000;

/** Default per-file size cap; larger files are skipped. */
export const DEFAULT_MAX_FILE_BYTES = 512 * 1024;

const IGNORE_FILE_NAMES = Object.freeze(['.gitignore', '.dshignore']);
const PROBE_CONCURRENCY = 32;
const MAX_SNIFF_BYTES = 8 * 1024;

/**
 * Recursively collect indexable files below root.
 *
 * @param {string} root Repository root (absolute, or relative to the process cwd).
 * @param {{ maxFiles?: number, maxFileBytes?: number, extensions?: string[] | null,
 *   respectGitignore?: boolean, ignoreDirs?: string[] }} [opts]
 *   - maxFiles: cap applied after sorting (default 20000; Infinity disables it).
 *   - maxFileBytes: files larger than this are skipped (default 512 KiB;
 *     Infinity or a negative value disables the cap).
 *   - extensions: extensions to keep, with or without the leading dot
 *     (default DEFAULT_EXTENSIONS; null keeps every extension).
 *   - respectGitignore: honor root/.gitignore and root/.dshignore (default true).
 *   - ignoreDirs: directory names to skip (default DEFAULT_IGNORE_DIRS; an
 *     explicit list replaces the default set).
 * @returns {Promise<Array<{ rel: string, abs: string, size: number,
 *   mtimeMs: number, ext: string }>>} Files sorted by rel; rel always uses '/'
 *   and ext contains the leading dot, lowercased.
 */
export async function collectFiles(root, opts) {
  if (typeof root !== 'string' || root === '') {
    throw new TypeError('collectFiles: root must be a non-empty string');
  }
  const options = opts && typeof opts === 'object' ? opts : {};
  const maxFiles = options.maxFiles === undefined ? DEFAULT_MAX_FILES : Number(options.maxFiles);
  const maxFileBytes = options.maxFileBytes === undefined
    ? DEFAULT_MAX_FILE_BYTES
    : Number(options.maxFileBytes);
  const extensions = options.extensions === undefined ? DEFAULT_EXTENSIONS : options.extensions;
  const respectGitignore = options.respectGitignore !== false;
  const ignoreDirs = options.ignoreDirs === undefined ? DEFAULT_IGNORE_DIRS : options.ignoreDirs;

  const rootAbs = path.resolve(root);
  const rootStat = await statOrNull(rootAbs);
  if (!rootStat || !rootStat.isDirectory()) {
    throw new Error('collectFiles: not a directory: ' + rootAbs);
  }

  const extSet = extensions === null
    ? null
    : new Set(Array.from(extensions || [], normalizeExtension));
  const ignoredDirs = new Set(
    Array.from(ignoreDirs || [], normalizeDirName).filter((name) => name !== ''),
  );
  const isIgnored = respectGitignore ? createIgnoreMatcher(rootAbs) : () => false;

  // In a git working tree, git already knows every file that is not ignored,
  // including nested .gitignore files, .git/info/exclude and global excludes.
  // Use that list and keep only the plugin's own .dshignore on top of it.
  if (respectGitignore) {
    const listed = await gitListFiles(rootAbs);
    if (listed.ok) {
      let dshPatterns = null;
      try {
        dshPatterns = fs.readFileSync(path.join(rootAbs, '.dshignore'), 'utf8');
      } catch {
        dshPatterns = null;
      }
      const isDshIgnored = dshPatterns ? createIgnoreMatcher(rootAbs, [dshPatterns]) : () => false;
      const picked = [];
      for (const rel of listed.files) {
        if (picked.length >= maxFiles) break;
        const ext = path.extname(rel).toLowerCase();
        if (extSet && !extSet.has(ext)) continue;
        const segments = rel.split('/');
        if (segments.slice(0, -1).some((name) => ignoredDirs.has(name.toLowerCase()))) continue;
        if (isDshIgnored(rel)) continue;
        const abs = path.join(rootAbs, ...segments);
        const fileStat = await statOrNull(abs);
        if (!fileStat || !fileStat.isFile()) continue;
        if (maxFileBytes > 0 && fileStat.size > maxFileBytes) continue;
        // Same binary filter as the plain walker: a UTF-16 or NUL-bearing file
        // must not be indexed just because git tracks it.
        let head = null
        try {
          head = Buffer.allocUnsafe(Math.min(fileStat.size, MAX_SNIFF_BYTES))
          const handle = await fs.promises.open(abs, 'r')
          try {
            const read = await handle.read(head, 0, head.length, 0)
            head = head.subarray(0, read.bytesRead)
          } finally {
            await handle.close()
          }
        } catch {
          head = null
        }
        if (head && isBinaryBuffer(head)) continue
        picked.push({ rel, abs, size: fileStat.size, mtimeMs: fileStat.mtimeMs, ext });
      }
      return picked;
    }
  }

  const visited = new Set();
  const candidates = [];

  const walk = async (relDir) => {
    const absDir = relDir === '' ? rootAbs : path.join(rootAbs, ...relDir.split('/'));
    let realDir;
    try {
      realDir = await fs.promises.realpath(absDir);
    } catch {
      return;
    }
    if (visited.has(realDir)) return;
    visited.add(realDir);
    if (relDir !== '') {
      let dirStat;
      try {
        dirStat = await fs.promises.lstat(absDir);
      } catch {
        return;
      }
      if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return;
    }

    let entries;
    try {
      entries = await fs.promises.readdir(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => compareStrings(left.name, right.name));

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const name = entry.name;
      const rel = relDir === '' ? name : relDir + '/' + name;
      if (entry.isDirectory()) {
        if (isIgnoredDir(rel, name, ignoredDirs)) continue;
        if (isIgnored(rel, true)) continue;
        await walk(rel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (isIgnored(rel, false)) continue;
      const ext = path.extname(name).toLowerCase();
      if (extSet !== null && !extSet.has(ext)) continue;
      candidates.push({ rel, abs: path.join(absDir, name), ext });
    }
  };

  await walk('');

  const probed = await mapLimit(candidates, PROBE_CONCURRENCY, async (candidate) => {
    let stat;
    try {
      stat = await fs.promises.lstat(candidate.abs);
    } catch {
      return null;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    if (Number.isFinite(maxFileBytes) && maxFileBytes >= 0 && stat.size > maxFileBytes) {
      return null;
    }
    if (stat.size > 0 && (await readLooksBinary(candidate.abs, stat.size))) return null;
    return {
      rel: candidate.rel,
      abs: candidate.abs,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      ext: candidate.ext,
    };
  });

  const files = [];
  for (const file of probed) {
    if (file !== null) files.push(file);
  }
  files.sort((left, right) => compareStrings(left.rel, right.rel));

  if (maxFiles === Infinity) return files;
  const limit = Number.isFinite(maxFiles) ? Math.max(0, Math.floor(maxFiles)) : DEFAULT_MAX_FILES;
  return files.slice(0, limit);
}

/**
 * Build a gitignore-style matcher.
 *
 * @param {string} root Repository root used to read .gitignore/.dshignore when
 *   patterns is omitted.
 * @param {string[] | string} [patterns] Optional patterns; when omitted, the
 *   contents of root/.gitignore followed by root/.dshignore are used.
 * @returns {(relPath: string, isDir?: boolean) => boolean} true when the path
 *   should be ignored.
 */
export function createIgnoreMatcher(root, patterns) {
  let source;
  if (patterns === undefined || patterns === null) {
    source = readIgnoreFiles(root);
  } else if (Array.isArray(patterns)) {
    source = patterns.map((entry) => String(entry)).join('\n');
  } else {
    source = String(patterns);
  }
  const rules = compileIgnoreRules(source);
  return (relPath, isDir = false) => isIgnoredByRules(rules, relPath, isDir);
}

/**
 * Detect binary content: a NUL byte within the first 8 KiB marks the buffer as
 * binary.
 *
 * @param {Uint8Array | Buffer} buf
 * @returns {boolean}
 */
export function isBinaryBuffer(buf) {
  if (!buf || typeof buf.length !== 'number') return false;
  const length = Math.min(buf.length, MAX_SNIFF_BYTES);
  for (let index = 0; index < length; index += 1) {
    if (buf[index] === 0) return true;
  }
  return false;
}

async function statOrNull(target) {
  try {
    return await fs.promises.stat(target);
  } catch {
    return null;
  }
}

function compareStrings(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function normalizeExtension(extension) {
  const value = String(extension).trim().toLowerCase();
  if (value === '') return '';
  return value.startsWith('.') ? value : '.' + value;
}

function normalizeDirName(name) {
  return String(name)
    .trim()
    .replace(/^[\\/]+|[\\/]+$/g, '')
    .toLowerCase();
}

function isIgnoredDir(rel, name, ignoredDirs) {
  if (ignoredDirs.size === 0) return false;
  return ignoredDirs.has(name.toLowerCase()) || ignoredDirs.has(rel.toLowerCase());
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  const workerCount = Math.max(1, Math.min(limit, items.length || 1));
  let nextIndex = 0;
  const workers = [];
  for (let worker = 0; worker < workerCount; worker += 1) {
    workers.push(
      (async () => {
        while (nextIndex < items.length) {
          const index = nextIndex;
          nextIndex += 1;
          results[index] = await mapper(items[index], index);
        }
      })(),
    );
  }
  await Promise.all(workers);
  return results;
}

async function readLooksBinary(abs, size) {
  const length = Math.min(size, MAX_SNIFF_BYTES);
  let handle = null;
  try {
    handle = await fs.promises.open(abs, 'r');
    const buffer = Buffer.allocUnsafe(length);
    const result = await handle.read(buffer, 0, length, 0);
    return isBinaryBuffer(buffer.subarray(0, result.bytesRead));
  } catch {
    return false;
  } finally {
    if (handle !== null) {
      try {
        await handle.close();
      } catch {
        // ignore close failures
      }
    }
  }
}

function readIgnoreFiles(root) {
  if (typeof root !== 'string' || root === '') return '';
  const chunks = [];
  for (const name of IGNORE_FILE_NAMES) {
    try {
      chunks.push(fs.readFileSync(path.join(root, name), 'utf8'));
    } catch {
      // A missing ignore file is not an error.
    }
  }
  return chunks.join('\n');
}

function compileIgnoreRules(text) {
  const source = String(text || '').replace(/^\uFEFF/, '');
  const rules = [];
  for (const rawLine of source.split(/\r?\n/)) {
    const line = stripTrailingSpaces(rawLine);
    if (line === '') continue;
    let pattern = line;
    let negated = false;
    if (pattern.startsWith('\\#') || pattern.startsWith('\\!')) {
      pattern = pattern.slice(1);
    } else if (pattern.startsWith('#')) {
      continue;
    } else if (pattern.startsWith('!')) {
      negated = true;
      pattern = pattern.slice(1);
    }
    if (pattern === '') continue;
    let dirOnly = false;
    if (pattern.endsWith('/')) {
      dirOnly = true;
      pattern = pattern.replace(/\/+$/, '');
    }
    if (pattern === '') continue;
    let anchored = false;
    if (pattern.startsWith('/')) {
      anchored = true;
      pattern = pattern.replace(/^\/+/, '');
    }
    if (pattern.startsWith('./')) {
      anchored = true;
      pattern = pattern.slice(2);
    }
    if (pattern === '') continue;
    const hasSlash = pattern.includes('/')
    let regexp
    try {
      regexp = new RegExp('^' + globToRegExpSource(pattern) + '$')
    } catch {
      // git tolerates patterns whose character class cannot compile; skipping
      // the rule beats failing every scan of the repository.
      continue
    }
    rules.push({ negated, dirOnly, anchored, hasSlash, regexp })
  }
  return rules;
}

/** Trailing spaces are ignored unless escaped, exactly like gitignore. */
function stripTrailingSpaces(line) {
  let end = line.length
  while (end > 0) {
    const ch = line[end - 1]
    if (ch !== ' ' && ch !== '\t') break
    let slashes = 0
    for (let k = end - 2; k >= 0 && line[k] === '\\'; k--) slashes++
    if (slashes % 2 === 1) break
    end--
  }
  return line.slice(0, end)
}

function globToRegExpSource(pattern) {
  let out = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index += 1;
        while (pattern[index + 1] === '*') index += 1;
        if (pattern[index + 1] === '/') {
          index += 1;
          out += '(?:[^/]+/)*';
        } else {
          out += '.*';
        }
      } else {
        out += '[^/]*';
      }
      continue;
    }
    if (char === '?') {
      out += '[^/]';
      continue;
    }
    if (char === '[') {
      const charClass = readCharClass(pattern, index);
      if (charClass === null) {
        out += '\\[';
      } else {
        out += charClass.source;
        index = charClass.end;
      }
      continue;
    }
    if (char === '\\' && index + 1 < pattern.length) {
      index += 1;
      out += escapeRegExpChar(pattern[index]);
      continue;
    }
    out += escapeRegExpChar(char);
  }
  return out;
}

function readCharClass(pattern, start) {
  let index = start + 1;
  let body = '';
  if (pattern[index] === '!' || pattern[index] === '^') {
    body += '^';
    index += 1;
  }
  if (pattern[index] === ']') {
    body += '\\]';
    index += 1;
  }
  while (index < pattern.length && pattern[index] !== ']') {
    const char = pattern[index];
    body += char === '\\' || char === '^' ? '\\' + char : char;
    index += 1;
  }
  if (index >= pattern.length) return null;
  return { source: '[' + body + ']', end: index };
}

function escapeRegExpChar(char) {
  return /[.*+?^${}()|[\]\\]/.test(char) ? '\\' + char : char;
}

function normalizeRelPath(value) {
  return String(value)
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
}

function ruleMatches(rule, relPath, isDir) {
  if (rule.dirOnly && !isDir) return false;
  if (rule.anchored || rule.hasSlash) return rule.regexp.test(relPath);
  const slash = relPath.lastIndexOf('/');
  const base = slash === -1 ? relPath : relPath.slice(slash + 1);
  return rule.regexp.test(base);
}

function isIgnoredByRules(rules, relPath, isDir) {
  const rel = normalizeRelPath(relPath);
  if (rel === '') return false;
  const segments = rel.split('/');
  const ancestors = [];
  for (let count = 1; count < segments.length; count += 1) {
    ancestors.push(segments.slice(0, count).join('/'));
  }
  let ignored = false;
  for (const rule of rules) {
    let matched = ruleMatches(rule, rel, isDir);
    if (!matched && !isDir && !rule.negated) {
      for (const ancestor of ancestors) {
        if (ruleMatches(rule, ancestor, true)) {
          matched = true;
          break;
        }
      }
    }
    if (matched) ignored = !rule.negated;
  }
  return ignored;
}
