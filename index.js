/**
 * dsh-repo-memory - codebase memory for DSH.
 *
 * Registers five tools (repo_map, repo_search, repo_symbol, repo_impact,
 * repo_digest) backed by a local symbol index. Ranking lives in ./lib/search.js,
 * index building in ./lib/store.js, git status in ./lib/git.js and body
 * extraction in ./lib/body.js, so all stay testable without a DSH runtime.
 */
import path from 'node:path'
import fs from 'node:fs'
import { getIndex } from './lib/store.js'
import { changedFiles } from './lib/git.js'
import { renderDigest, resolveOut, wrapDigest, mergeDigest, DIGEST_BEGIN, DIGEST_END } from './lib/digest.js'
import { symbolBody } from './lib/body.js'
import { search as searchSymbols, impact as findImpact, renderMap, renderChanged } from './lib/search.js'
import { buildGraph, findCycles } from './lib/imports.js'
import { graphSummary, topFanIn, findOrphans, layerViolations, parseLayers, renderImports, renderArch, isTestFile } from './lib/arch.js'
import { impactedTests, detectTestCommand, runTests, renderTests } from './lib/tests.js'
import { findRel, normalizeRel, relAlternatives } from './lib/rel.js'
import { DEFAULT_MAX_FILES, DEFAULT_MAX_FILE_BYTES, DEFAULT_IGNORE_DIRS } from './lib/walk.js'
import z from '@deepseek-ai/schemastery'

export const inject = ['tools', 'workingDirectory']

export const Config = z.object({
  maxFiles: z.number().default(DEFAULT_MAX_FILES).description('Maximum number of source files to index (1-200000).'),
  maxFileBytes: z.number().default(DEFAULT_MAX_FILE_BYTES).description('Skip files larger than this many bytes (1-67108864).'),
  respectGitignore: z.boolean().default(true).description('In a git repository, use git ls-files so nested .gitignore, .git/info/exclude and global excludes are honored. .dshignore still applies.'),
  extraIgnoreDirs: z.array(z.string()).default([]).description('Extra directory names to skip during traversal, in addition to node_modules, dist, .git and the built-in list.'),
})

/** Read the row config defensively: apply() is also called directly in tests and in hosts without schema validation. */
function readConfig(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {}
  const ignore = Array.isArray(cfg.extraIgnoreDirs)
    ? cfg.extraIgnoreDirs.filter((name) => typeof name === 'string' && name.trim()).map((name) => name.trim())
    : []
  return {
    maxFiles: clamp(cfg.maxFiles, 1, 200000, DEFAULT_MAX_FILES),
    maxFileBytes: clamp(cfg.maxFileBytes, 1, 64 * 1024 * 1024, DEFAULT_MAX_FILE_BYTES),
    respectGitignore: cfg.respectGitignore !== false,
    extraIgnoreDirs: ignore,
  }
}

function clamp(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(n)))
}

function formatSearch(result, root) {
  if (!result.hits.length) return 'No symbol matched. Try a partial name, a path, or repo_map first.'
  const lines = ['root ' + root + '  mode ' + result.mode + '  hits ' + result.hits.length + '/' + result.total]
  for (const hit of result.hits) {
    lines.push(hit.kind + ' ' + hit.name + '  ' + hit.file + ':' + hit.line + '  (' + hit.score + ')')
    if (hit.signature) lines.push('    ' + hit.signature)
  }
  return lines.join('\n')
}

function formatImpact(result) {
  const lines = []
  if (result.error) return 'impact: ' + result.error
  lines.push('symbol ' + result.symbol + '  refs ' + result.totalReferences + '  files ' + result.files + '  scanned ' + result.scanned + (result.skipped ? '  skipped ' + result.skipped : ''))
  if (result.definitions.length) {
    lines.push('definitions:')
    for (const d of result.definitions) lines.push('  ' + d.kind + ' ' + d.file + ':' + d.line)
  } else {
    lines.push('definitions: none indexed (external symbol?)')
  }
  if (result.references.length) {
    lines.push('references:')
    for (const r of result.references) lines.push('  ' + r.file + ':' + r.line + '  ' + r.text)
  }
  if (result.truncated) lines.push('... truncated; narrow the symbol or raise limit')
  return lines.join('\n')
}

function formatSymbol(result) {
  if (result.error) return 'symbol: ' + result.error
  const head = result.file + ':' + result.startLine + '-' + result.endLine + '  ' + result.kind + ' ' + result.symbol
  const lines = [head + (result.truncated ? '  (truncated to ' + result.maxLines + ' lines)' : '')]
  if (result.others && result.others.length) lines.push('other definitions: ' + result.others.join(', '))
  const width = String(result.numbered.length ? result.numbered[result.numbered.length - 1].n : 0).length
  for (const row of result.numbered) lines.push(String(row.n).padStart(width, ' ') + '  ' + row.text)
  return lines.join('\n')
}

/**
 * @param {object} ctx Cordis context with tools and workingDirectory services.
 * @param {{ defineTool?: Function }} [deps] Test injection point.
 */
export function apply(ctx, deps = {}) {
  const config = readConfig(deps)
  const register = async () => {
    const defineTool = deps.defineTool ?? (await import('@deepseek-ai/dsh-tools')).defineTool

    const resolveRoot = async (exec, arg) => {
      let base = process.cwd()
      try {
        if (exec && exec.agent !== undefined && ctx.workingDirectory && typeof ctx.workingDirectory.ensure === 'function') {
          base = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
        }
      } catch {
        /* fall back to the host cwd */
      }
      return path.resolve(base, arg || '.')
    }

    const indexOptions = {
      maxFiles: config.maxFiles,
      maxFileBytes: config.maxFileBytes,
      respectGitignore: config.respectGitignore,
      ignoreDirs: [...DEFAULT_IGNORE_DIRS, ...config.extraIgnoreDirs],
    }

    const loadIndex = async (root) => {
      let stat = null
      try {
        stat = fs.statSync(root)
      } catch {
        throw new Error('repo not found: ' + root)
      }
      if (!stat.isDirectory()) throw new Error('not a directory: ' + root)
      return getIndex(root, indexOptions)
    }

    const tools = [
      defineTool({
        name: 'repo_map',
        description: 'Outline a repository without reading files: directory tree plus the top-level symbols of each file. Use it first when you need to know what is in a project or directory, instead of listing and reading files one by one. Pass changed:true to list only files with git changes, or since:"<ref>" to compare against a ref.',
        parameters: {
          path: { type: 'string', description: 'Directory to outline, absolute or relative to the session working directory. Defaults to the working directory.' },
          scope: { type: 'string', description: 'Only include entries under this repository-relative path.' },
          depth: { type: 'number', description: 'Directory grouping depth, 1-6. Defaults to 2.' },
          max_files: { type: 'number', description: 'Maximum files to list, 1-2000. Defaults to 120.' },
          changed: { type: 'boolean', description: 'Only list files with staged, unstaged or untracked git changes instead of the whole tree.' },
          since: { type: 'string', description: 'Only list files that differ from this git ref (e.g. HEAD~1, main). Implies changed.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args, exec) {
          const root = await resolveRoot(exec, args && args.path)
          const index = await loadIndex(root)
          const maxFiles = clamp(args && args.max_files, 1, 2000, 120)
          if (args && (args.changed === true || args.since)) {
            const status = await changedFiles(root, { since: args.since })
            return renderChanged(index, status, { pathPrefix: args && args.scope, maxFiles })
          }
          return renderMap(index, {
            pathPrefix: args && args.scope,
            depth: args && args.depth,
            maxFiles,
          })
        },
      }),
      defineTool({
        name: 'repo_search',
        description: 'Search the symbol index of a repository by name or signature and get file:line for each hit. Use it instead of grepping for a function, class or type name; it is ranked and path-aware.',
        parameters: {
          query: { type: 'string', description: 'Symbol name or words from a signature, e.g. "parseOptions", "handle request".' },
          path: { type: 'string', description: 'Repository root, absolute or relative to the session working directory. Defaults to the working directory.' },
          scope: { type: 'string', description: 'Only search inside this repository-relative directory.' },
          kind: { type: 'string', description: 'Filter by symbol kind, e.g. function, class, interface, struct.' },
          limit: { type: 'number', description: 'Maximum hits, 1-50. Defaults to 20.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args, exec) {
          const root = await resolveRoot(exec, args && args.path)
          const index = await loadIndex(root)
          const result = searchSymbols(index, (args && args.query) || '', {
            limit: clamp(args && args.limit, 1, 50, 20),
            kind: args && args.kind,
            pathPrefix: args && args.scope,
          })
          return formatSearch(result, root)
        },
      }),
      defineTool({
        name: 'repo_symbol',
        description: 'Read one symbol body (with a few lines of context and line numbers) without opening the whole file. Use it after repo_search or repo_map when you need the implementation, not just where it is. Handles brace-delimited and indentation-delimited languages and reports when the body was truncated.',
        parameters: {
          symbol: { type: 'string', description: 'Exact symbol name as shown by repo_search or repo_map.' },
          path: { type: 'string', description: 'Repository root, absolute or relative to the session working directory. Defaults to the working directory.' },
          file: { type: 'string', description: 'Optional repository-relative file to disambiguate duplicate names.' },
          context: { type: 'number', description: 'Extra lines before and after the body, 0-10. Defaults to 3.' },
          max_lines: { type: 'number', description: 'Maximum body lines before truncation, 1-400. Defaults to 120.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args, exec) {
          const root = await resolveRoot(exec, args && args.path)
          const index = await loadIndex(root)
          const result = await symbolBody(index, {
            symbol: args && args.symbol,
            file: args && args.file,
            context: clamp(args && args.context, 0, 10, 3),
            maxLines: clamp(args && args.max_lines, 1, 400, 120),
          })
          const text = formatSymbol(result)
          const wanted = normalizeRel(args && args.file)
          const alternatives = wanted ? relAlternatives(index.files.map((f) => f.rel), wanted) : []
          if (alternatives.length < 2) return text
          // A bare basename can match several files; say which one was read.
          return text + '\nfile matched ' + alternatives.length + ' paths: ' + alternatives.slice(0, 6).join(', ')
            + (alternatives.length > 6 ? ', ...' : '') + ' (pass the full path to choose)'
        },
      }),
      defineTool({
        name: 'repo_impact',
        description: 'Find where a symbol is defined and which files reference it, with line numbers. Use it before renaming or changing a function, class or constant.',
        parameters: {
          symbol: { type: 'string', description: 'Exact identifier to trace, e.g. "searchReport".' },
          path: { type: 'string', description: 'Repository root, absolute or relative to the session working directory. Defaults to the working directory.' },
          limit: { type: 'number', description: 'Maximum reference lines to list, 1-300. Defaults to 80.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args, exec) {
          const root = await resolveRoot(exec, args && args.path)
          const index = await loadIndex(root)
          const result = await findImpact(index, (args && args.symbol) || '', { limit: clamp(args && args.limit, 1, 300, 80) })
          return formatImpact(result)
        },
      }),
      defineTool({
        name: 'repo_digest',
        description: 'Write a compact Markdown digest of the repository (layout plus top symbols of each file) to AGENTS.md or another file, so later sessions start oriented instead of scanning. New files get repo-memory markers; on an existing file it updates only the marked section and keeps the rest of the file, unless overwrite:true replaces everything.',
        parameters: {
          path: { type: 'string', description: 'Repository root, absolute or relative to the session working directory. Defaults to the working directory.' },
          out: { type: 'string', description: 'Repository-relative output file. Defaults to AGENTS.md.' },
          depth: { type: 'number', description: 'Directory levels in the layout section, 1-6. Defaults to 2.' },
          max_files: { type: 'number', description: 'Maximum files detailed in the digest, 1-2000. Defaults to 150.' },
          max_symbols: { type: 'number', description: 'Maximum symbols listed per file, 1-50. Defaults to 10.' },
          overwrite: { type: 'boolean', description: 'Replace the output file if it already exists. Defaults to false.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args, exec) {
          const root = await resolveRoot(exec, args && args.path)
          let target
          try {
            target = resolveOut(root, args && args.out)
          } catch (error) {
            return 'repo_digest: ' + (error instanceof Error ? error.message : String(error))
          }
          const index = await loadIndex(root)
          const markdown = renderDigest(index, {
            depth: args && args.depth,
            maxFiles: clamp(args && args.max_files, 1, 2000, 150),
            maxSymbols: clamp(args && args.max_symbols, 1, 50, 10),
          })
          const rel = path.relative(root, target) || target
          let output = wrapDigest(markdown)
          let mode = 'created'
          if (fs.existsSync(target)) {
            const existing = fs.readFileSync(target, 'utf8')
            if (args && args.overwrite === true) {
              mode = 'replaced'
            } else {
              const merged = mergeDigest(existing, markdown)
              if (!merged.ok) {
                return 'repo_digest: ' + rel + ' already exists and has no repo-memory marker section; pass overwrite:true to replace it, or add ' + DIGEST_BEGIN + ' and ' + DIGEST_END + ' around the section you want updated'
              }
              output = merged.text
              mode = 'updated'
            }
          }
          fs.mkdirSync(path.dirname(target), { recursive: true })
          fs.writeFileSync(target, output)
          const symbols = index.files.reduce((sum, file) => sum + file.symbols.length, 0)
          return mode + ' ' + rel + '  ' + Buffer.byteLength(output) + ' bytes  files ' + index.files.length + '  symbols ' + symbols
        },
      }),
      defineTool({
        name: 'repo_imports',
        description: 'Show the import graph of a repository: who a file imports, who imports it, and transitive importers or cycles. Use it before moving or deleting a module, to see what depends on it. Pass file to focus on one file, or omit it for the graph overview.',
        parameters: {
          path: { type: 'string', description: 'Repository root, absolute or relative to the session working directory. Defaults to the working directory.' },
          file: { type: 'string', description: 'Repository-relative file to inspect, e.g. src/app.ts. Omit for an overview of the whole graph.' },
          depth: { type: 'number', description: 'Transitive importer depth, 1-4. Defaults to 1 (direct only).' },
          limit: { type: 'number', description: 'Maximum rows per section, 1-200. Defaults to 40.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args, exec) {
          const root = await resolveRoot(exec, args && args.path)
          const index = await loadIndex(root)
          const graph = buildGraph(index.files)
          const summary = graphSummary(graph, index.files.length)
          const limit = clamp(args && args.limit, 1, 200, 40)
          const cycles = findCycles(graph.edges, { limit: 5 })
          const raw = normalizeRel(args && args.file)
          if (!raw) {
            const lines = [root]
            lines.push(`${summary.files} files, ${summary.edgeCount} internal imports, ${summary.external} external, ${summary.unresolved} unresolved`)
            lines.push('')
            lines.push('most imported files')
            const fanIn = topFanIn(graph, limit)
            if (!fanIn.length) lines.push('  none')
            for (const r of fanIn) lines.push(`  ${String(r.count).padStart(4)}  ${r.rel}`)
            lines.push('')
            lines.push(`cycles (${cycles.length})`)
            if (!cycles.length) lines.push('  none')
            for (const c of cycles) lines.push('  - ' + c.join(' -> ') + ' -> ' + c[0])
            return lines.join('\n')
          }
          const rel = findRel(index.files.map((f) => f.rel), raw)
          if (!rel) return 'repo_imports: ' + raw + ' is not in the index. Try repo_map to find the exact path.'
          const depth = clamp(args && args.depth, 1, 4, 1)
          const imports = (graph.edges.get(rel) || []).map((target) => ({ target }))
          for (const e of graph.external) if (e.from === rel) imports.push({ spec: e.spec })
          for (const e of graph.unresolved) if (e.from === rel) imports.push({ spec: e.spec + ' (unresolved)' })
          const importers = (graph.reverse.get(rel) || []).slice(0, limit)
          const trace = []
          if (depth > 1) {
            const seen = new Set([rel])
            let frontier = [rel]
            for (let d = 1; d <= depth && frontier.length && trace.length < limit; d++) {
              const next = []
              for (const cur of frontier) {
                for (const parent of graph.reverse.get(cur) || []) {
                  if (seen.has(parent)) continue
                  seen.add(parent)
                  trace.push({ rel: parent, depth: d })
                  next.push(parent)
                }
              }
              frontier = next
            }
          }
          return renderImports({ root, summary, file: rel, imports, importers, trace, cycles: cycles.filter((c) => c.includes(rel)), limit })
        },
      }),
      defineTool({
        name: 'repo_arch',
        description: 'Audit the architecture of a repository from its import graph: import cycles, orphan modules, the most-imported files, and (with layers) imports that point back up a layer. Use it to review a change or to find dead or tangled modules.',
        parameters: {
          path: { type: 'string', description: 'Repository root, absolute or relative to the session working directory. Defaults to the working directory.' },
          layers: { type: 'string', description: 'Optional layer order, top to bottom, e.g. "src/ui>src/service>src/data". An import that points back up the order is reported as a violation.' },
          limit: { type: 'number', description: 'Maximum rows per section, 1-200. Defaults to 20.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args, exec) {
          const root = await resolveRoot(exec, args && args.path)
          const index = await loadIndex(root)
          const graph = buildGraph(index.files)
          const summary = graphSummary(graph, index.files.length)
          const limit = clamp(args && args.limit, 1, 200, 20)
          const layers = parseLayers(args && args.layers)
          if (args && args.layers && !layers) return 'repo_arch: layers must list at least two directories in top-to-bottom order, e.g. "src/ui>src/service>src/data"'
          return renderArch({
            root,
            summary,
            cycles: findCycles(graph.edges, { limit }),
            orphans: findOrphans(graph, index.files, { limit }),
            fanIn: topFanIn(graph, limit),
            violations: layers ? layerViolations(graph, layers, { limit }) : [],
            layers,
          })
        },
      }),
      defineTool({
        name: 'repo_tests',
        description: 'Work out which tests a change can break: takes the git-changed files (or a file list), walks the reverse import graph to the test files that reach them, and can run the project test command and report failures. Use it after editing code, instead of guessing which tests to run.',
        parameters: {
          path: { type: 'string', description: 'Repository root, absolute or relative to the session working directory. Defaults to the working directory.' },
          files: { type: 'string', description: 'Comma-separated repository-relative files to use instead of git changes.' },
          changed: { type: 'boolean', description: 'Use git-changed files as the input. Defaults to true; set false to skip and only run the test command.' },
          run: { type: 'boolean', description: 'Actually run the detected test command and report failures. Defaults to false (selection only).' },
          command: { type: 'string', description: 'Test command to run instead of the detected one, e.g. "npx vitest run" or "python -m pytest -q".' },
          timeout_ms: { type: 'number', description: 'Test run timeout in milliseconds, 1000-600000. Defaults to 120000.' },
          limit: { type: 'number', description: 'Maximum impacted tests to list, 1-200. Defaults to 40.' },
        },
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute(args, exec) {
          const root = await resolveRoot(exec, args && args.path)
          const index = await loadIndex(root)
          const graph = buildGraph(index.files)
          const notes = []
          let changed = []
          const explicit = String((args && args.files) || '').split(',').map((s) => s.trim()).filter(Boolean)
          if (explicit.length) {
            const rels = index.files.map((f) => f.rel)
            const missing = []
            for (const item of explicit) {
              const matched = findRel(rels, item)
              if (matched) changed.push(matched)
              else missing.push(normalizeRel(item))
            }
            if (missing.length) notes.push('not in the index (ignored): ' + missing.join(', '))
          } else if (!args || args.changed !== false) {
            const status = await changedFiles(root)
            if (!status.ok) notes.push('git: ' + (status.error || 'not a repository') + ' (pass files:[...] to select explicitly)')
            changed = status.files.map((f) => f.rel)
          }
          changed = changed.slice(0, 200)
          const known = new Set(index.files.map((f) => f.rel))
          const tests = changed.length ? impactedTests(graph, changed, { known, limit: clamp(args && args.limit, 1, 200, 40) }) : []
          const testFiles = index.files.filter((f) => isTestFile(f.rel)).length
          notes.push(`${index.files.length} files indexed, ${testFiles} test files`)
          const command = (args && args.command) || detectTestCommand(root)
          if (!command) notes.push('no test command detected; pass command to run one')
          let result = null
          if (args && args.run === true && command && changed.length) {
            result = await runTests(root, command, { timeoutMs: clamp(args && args.timeout_ms, 1000, 600000, 120000) })
          } else if (args && args.run === true && !changed.length) {
            notes.push('no changed files to justify a run; pass files:[...] to force selection')
          }
          return renderTests({ root, changed, tests, command, result, notes })
        },
      }),
    ]

    // Tool errors become text instead of exceptions: a wrong path or a bad
    // argument should read as a message the model can act on, not as a crash.
    const guard = (tool) => ({
      ...tool,
      async execute(args, exec) {
        try {
          return await tool.execute(args, exec)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return tool.name + ': ' + message
        }
      },
    })
    for (const tool of tools) ctx.tools.register(guard(tool))
  }
  return register().catch((error) => {
    ctx.logger?.debug?.('[repo-memory] tool registration skipped: ' + (error instanceof Error ? error.message : String(error)))
  })
}

export default { name: 'dsh-repo-memory', inject, apply }
