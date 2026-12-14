# Changelog

All notable changes to `dsh-repo-memory` are recorded here. Versions follow [semantic versioning](https://semver.org/).

## [0.5.0] — 2026-12-14

### Added

- `Config` schema (validated by the host, all fields optional): `maxFiles` (default 20000, up to 200000), `maxFileBytes` (default 512 KiB, up to 64 MiB), `respectGitignore` (default true), and `extraIgnoreDirs` (extra directory names to skip on top of the built-in list). Options flow into the indexer and are part of the in-flight de-duplication key, so different settings never share a result.
- Unicode identifiers for the JavaScript/TypeScript and Python symbol extractors: names such as `处理数据`, `用户服务`, `café` are indexed in full instead of being skipped or truncated. Symbol search, fuzzy matching and reference scanning are Unicode-aware; the other language extractors stay ASCII-only.
- Continuous integration (`.github/workflows/ci.yml`): `npm run check`, `npm test` and `npm run verify` on Ubuntu and Windows with Node 20, 22 and 24.
- `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, `ROADMAP.md`, GitHub issue forms and a pull-request template.

### Changed

- Runtime dependency `@deepseek-ai/schemastery` (the schema library ships with DSH) for declaring `Config`; the plugin still has no build step and makes no network requests.
- Index cache version bumped from 3 to 4: indexes built by earlier versions are discarded and rebuilt once, so files with Unicode identifiers are re-extracted instead of keeping their old empty symbol lists.
- Locale descriptions, README and `docs/DETAIL.md` document the configuration fields and the exact scope of Unicode support.
- Tests: 133 passing (was 121), including a regression test that a version-3 cache is discarded and Unicode identifiers are re-extracted.

## [0.4.1] — 2026-12-14

### Fixed

- Import graph: multi-line `import { … } from` statements are merged; `require`/`import()` inside strings, templates, trailing comments and block comments no longer create phantom edges; Go single-line grouped imports parse; self-imports are kept; specifiers with query strings, trailing slashes and Windows casing resolve.
- Cycle detection is iterative (no stack overflow on very deep graphs) and reports the real cycle order instead of a sorted approximation; `.total` is preserved when cycles are sliced.
- Test runner: timeout kills the whole process tree (and resolves after a bounded grace period), output is capped at 200 KiB without being exceeded or mis-reported, failure titles are stripped of ANSI codes and durations, the `failing tests:` summary line is skipped, and a UTF-8 BOM in `package.json` no longer disables command detection.
- Indexer: files that fail to read (EBUSY/EPERM) are no longer cached as empty forever; `getIndex` keys include `maxFileBytes`; root cache keys are case-insensitive on Windows; `truncated` is a real boolean next to `fileCount`.
- File walking: invalid ignore patterns such as `[z-a]` are skipped instead of throwing; escaped trailing spaces follow gitignore semantics; git and non-git paths apply the same binary sniffing.
- Symbol bodies and extraction no longer mis-handle `/…/` regular-expression literals containing braces or quotes.
- Paths: `repo_symbol` reports when a bare file name matches several files, `repo_search` tolerates a missing query, and git ENOENT is reported as git missing instead of 'not a git repository'.
- Tests: 121 passing.

## [0.4.0] — 2026-12-14

### Added

- `repo_imports`: import graph overview, single-file imports/importers, transitive importers.
- `repo_arch`: cycles, orphan modules, most-imported files, and optional layer violations.
- `repo_tests`: pick tests affected by changed or listed files through the reverse import graph; optionally run the detected test command (`run: true`).

### Fixed

- `impactedTests` includes directly changed test files (depth 0).

## [0.3.0] — 2026-12-13

### Added

- `repo_symbol`: read one symbol body with line numbers, context and truncation reporting.
- `repo_digest`: merges into a marked section of an existing `AGENTS.md` and keeps hand-written text outside the markers.
- Git-backed file listing (`git ls-files`) so nested `.gitignore`, `.git/info/exclude` and global excludes are honored.

## [0.2.0] — 2026-12-13

### Added

- `repo_map` git change mode (`changed: true`, `since: "<ref>"`).
- `repo_digest`: export the symbol index as an `AGENTS.md` digest.
- Plugin icon (`icon.svg`) and marketplace artwork.

## [0.1.0] — 2026-12-13

### Added

- Initial release: local symbol index with cache (`repo_map`, `repo_search`, `repo_impact`) and `AGENTS.md`-ready documentation.
