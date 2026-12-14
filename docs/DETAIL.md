# 代码库记忆 · 实现细节

本文说明 `dsh-repo-memory` 的内部结构、缓存格式与失败行为。面向维护者；使用说明见 [README](../README.md)。

## 架构

```
repo_map ──────┐
repo_search ───┤
repo_symbol ───┤
repo_impact ───┼─> lib/store.js ──> lib/walk.js      收集文件
repo_imports ──┤        │           lib/symbols.js   提取符号
repo_arch ─────┤        │           lib/imports.js   提取导入
repo_tests ────┤        │
repo_digest ───┘        ├─> JSON 缓存（DSH_HOME/cache/repo-index）
                        ├─> lib/rel.js      路径归一化与匹配（所有工具共用）
                        ├─> lib/search.js   纯函数：BM25 / impact / renderMap / renderChanged
                        ├─> lib/git.js      git status / diff / ls-files
                        ├─> lib/body.js     符号体定位
                        ├─> lib/imports.js  导入提取 / 说明符解析 / 图与环（findCycles）
                        ├─> lib/arch.js     循环 / 孤儿 / fan-in 排行 / 分层越界
                        ├─> lib/tests.js    受影响测试、测试命令识别、失败解析、执行
                        └─> lib/digest.js   Markdown 摘要与标记合并
```

| 层 | 文件 | 职责 | 依赖 |
| --- | --- | --- | --- |
| 工具注册 | `index.js` | 导出 `Config` schema、定义八个工具、解析仓库根、格式化文本输出；统一捕获异常并转成文本 | `@deepseek-ai/dsh-tools`、`@deepseek-ai/schemastery`、`node:fs`、`node:path`、`lib/rel.js`、`lib/walk.js`（默认常量） |
| 路径 | `lib/rel.js` | `normalizeRel` 归一化、`findRel` 后缀/大小写匹配、`relInPrefix` 目录前缀判断 | 无 |
| 收集 | `lib/walk.js` | 遍历目录、过滤扩展名/忽略目录/二进制、稳定截断 | `node:fs` |
| 提取 | `lib/symbols.js` | 按语言用正则提取顶层符号 | 无 |
| 导入 | `lib/imports.js` | 注释/字符串感知地提取 import/require/use（多行语句合并、正则字面量不参与），解析说明符到仓库内文件，构图与找环 | `node:path` |
| 存储 | `lib/store.js` | 增量构建并读写 JSON 缓存（符号 + 导入） | `lib/walk.js`、`lib/symbols.js`、`lib/imports.js`、`node:crypto`、`node:os` |
| 检索 | `lib/search.js` | 对索引做 BM25 搜索、引用扫描、结构树与变更视图渲染 | `node:fs`、`node:path` |
| 变更视图 | `lib/git.js` | 调用 git 取工作区状态、与 ref 的差异，以及工作区文件清单 | `node:child_process` |
| 符号体 | `lib/body.js` | 定位符号定义并推断函数体结束行 | `node:fs`、`node:path`、`lib/search.js` |
| 架构 | `lib/arch.js` | 循环/孤儿/fan-in/分层越界报告与渲染 | `lib/imports.js`、`node:path` |
| 测试选择 | `lib/tests.js` | 反向图选测试、识别测试命令、解析失败输出、限时执行 | `lib/imports.js`、`lib/arch.js`、`node:child_process`、`node:fs` |
| 摘要导出 | `lib/digest.js` | 生成 Markdown 布局与符号清单，校验输出路径，按标记合并 | `node:path` |

`lib/search.js` 与 `lib/symbols.js` 是纯函数，`lib/store.js` 只依赖 `node:fs`，因此 `node:test` 不需要启动 DSH 运行时。

## 配置

`index.js` 导出 `Config = z.object({...})`（`@deepseek-ai/schemastery`；宿主自带同一套校验库，插件在 `dependencies` 里声明它，以便脱离宿主直接运行测试）：

| 字段 | 默认 | 约束（`readConfig` 会再夹取一次） | 去向 |
| --- | --- | --- | --- |
| `maxFiles` | 20000 | 1–200000 | `getIndex(root, indexOptions)` → `collectFiles.maxFiles` |
| `maxFileBytes` | 524288 | 1–67108864 | `collectFiles.maxFileBytes`（git 清单与回落到目录遍历两条路径一致） |
| `respectGitignore` | `true` | 布尔 | `collectFiles.respectGitignore`；设为 `false` 时走目录遍历，只跳过忽略目录，不再读取 `.gitignore`/`.dshignore` |
| `extraIgnoreDirs` | `[]` | 字符串数组，去空白后忽略大小写匹配目录名 | 追加到 `DEFAULT_IGNORE_DIRS` 后作为 `collectFiles.ignoreDirs` |

`apply(ctx, deps)` 的第二参在真实宿主里是校验后的 config，在直接调用（测试、`scripts/verify-plugin.mjs`）里是注入对象（含 `defineTool`）；`readConfig(raw)` 对两者做同样的防御式归一，缺失或非法值回落默认值。`getIndex` 的 in-flight 键包含 `maxFiles`、`maxFileBytes`、`respectGitignore` 与 `ignoreDirs`，因此同一仓库用不同配置并发请求不会串结果；缓存文件仍按仓库路径哈希共享，旧条目只按当前 `rel` 清单复用，被新忽略规则排除的文件自然从索引里消失。

## 索引流水线

### 1. walk：收集文件

`collectFiles(root, opts)` 深度优先遍历仓库，返回 `{ rel, abs, size, mtimeMs, ext }`：

- `rel` 统一用 `/` 分隔并相对 `root`，`ext` 含点且小写。
- 跳过 `.git`、`node_modules`、`dist`、`build`、`out`、`.next`、`coverage`、`vendor`、`target`、`.venv`、`__pycache__`、`.cache` 等目录。
- 只保留 `DEFAULT_EXTENSIONS` 中的源码扩展名（js/jsx/mjs/cjs/ts/tsx/py/go/rs/java/kt/cs/c/h/cpp/hpp/rb/php/swift/scala/lua/sh/sql/vue/svelte）。
- git 工作区优先用 `git ls-files --cached --others --exclude-standard -z` 取文件清单，忽略规则（嵌套 `.gitignore`、`.git/info/exclude`、全局 excludes）完全交给 git；随后再套用 `.dshignore` 匹配器、扩展名、忽略目录与大小上限。
- 非 git 目录（或 git 不可用 / 命令失败）回落到目录遍历：`createIgnoreMatcher(root, patterns)` 只读取仓库根的 `.gitignore` 与 `.dshignore`。
- `isBinaryBuffer(buf)` 在前 8KB 内发现 `0x00` 即判定为二进制并跳过；git 与非 git 两条路径都做同样过滤（UTF-16 文件不会因为被 git 跟踪就被索引）。
- 无法编译的忽略规则（例如 git 能容忍的 `[z-a]` 反向字符范围）会被跳过，而不是让整次扫描抛出异常；反斜杠转义的尾部空格按 gitignore 语义保留。
- 结果按仓库相对路径字典序排序后再截断到 `maxFiles`，因此同样的输入总是得到同样的子集。

### 2. symbols：提取符号

`extractSymbols(source, ext)` 逐行匹配语言专属正则，返回 `{ name, kind, line, signature }`：

- `line` 从 1 开始；`signature` 折叠多余空白后截断到 200 字符。
- `kind` 取 `function | class | method | interface | type | enum | const | struct | trait | impl | mod | macro | var | other`。
- 每个文件最多 500 个符号；未知扩展名返回空数组。
- 只认源码行，不解析注释、不建 AST，因此精度是启发式的。

### 3. store：增量构建

`buildIndex(root, { maxFiles, maxFileBytes, force })`：

1. `collectFiles` 得到当前文件清单（工具固定传 `maxFiles = 20000`）。
2. 读取缓存；只有 `version === 3` 且 `files` 是数组时才算可用。
3. 以 `rel` 为键建立上一版映射。
4. 用 16 路并发池处理文件：`rel`、`mtimeMs`、`size` 都与旧记录相同、`imports` 是数组且记录未被标记 `unreadable` 时直接复用 `symbols` 与 `imports`；否则按 UTF-8 重新读取，同时提取符号与导入。读取失败（EBUSY/EPERM/EMFILE 等临时错误）的文件记为 `unreadable` 且**不当作空文件缓存**，下一次构建会重试，避免一次瞬时错误永久丢掉一个文件。
5. 汇总 `stats`，用 `JSON.stringify` 写临时文件，再 `rename` 原子替换。

`getIndex(root, opts)` 在同一进程内按 `root|maxFiles|maxFileBytes|force` 去重进行中的构建，避免并发工具调用重复遍历；缓存键在 Windows 上按小写路径计算，`C:\repo` 与 `c:\repo` 共用一个缓存。

### 4. search：查询

`prepare(index)` 首次调用时为每个符号建 BM25 文档：名称词频 ×3、签名词频 ×1（去掉常见关键字）、路径词 ×1，并缓存到 `index.__search`（不写盘）。

- `search(index, query, { limit, kind, pathPrefix })`：BM25（`k1 = 1.2`、`b = 0.75`），基础分统一乘 0.35，再加命名加成（完全同名 +60、前缀 +12、包含 +6）、名称词覆盖率 ×14、`kind` 权重 ×1.5；精确同名命中时按最高分的 30% 截掉尾部噪声。没有任何 BM25 命中且查询长度 ≥ 3 时，退化为符号名子序列模糊匹配。
- `impact(index, symbol, { limit, maxBytes })`：先按名称精确收集定义，再顺序读取索引内文件（默认预算 24MB），按行做整词（`[^A-Za-z0-9_$]` 切分）匹配，排除定义行，排序后截断。
- `renderMap(index, { pathPrefix, depth, maxFiles, maxSymbols, maxChars })`：按目录分组，默认深度 2、最多 120 个文件、每文件 6 个符号、总字符 14,000。
- `renderChanged(index, changed, { pathPrefix, maxFiles })`：平铺输出 git 状态字母、路径与该文件已知符号；删除文件标 `[deleted]`，索引未收录的文件标 `[not indexed]`。

## 符号体读取

`symbolBody(index, { symbol, file, context, maxLines })` 在索引里按精确名查找定义，再读原文件切片：

- 找不到时用 `search` 取最多 5 个相近名字一起返回。
- 结束行：非缩进语言用 `braceEnd` 逐字符扫描，跳过 `//`、`/* */` 与 `'` `"` `` ` `` 字符串，并忽略参数列表里的对象字面量（`opts = {}` 不会提前结束函数）；扫描到未闭合时回落到缩进规则。Python/Ruby/YAML 等直接用 `indentEnd`，并剔除尾部空行。
- 返回 `startLine`、`endLine`（真实结束行）、`truncated`、`others` 与 `numbered`（行号 + 文本）。`maxLines` 上限 400，超过时只返回前 `maxLines` 行并标记 truncated；`context`（0–10，默认 3）在前后各取若干行。

## git 变更视图

`repo_map` 传 `changed:true`（或任意 `since`）时走 `changedFiles(root, { since })`：

- 未传 `since`：`git status --porcelain -z`，合并暂存、未暂存与未跟踪文件；状态字母取 `XY` 中非空的一侧（`?` 记为 `A`），改名时额外返回旧路径 `from`。
- 传 `since`：`git diff --name-status -z <ref>` 加上 `git ls-files --others --exclude-standard -z` 的未跟踪文件。
- 非 git 仓库返回 `ok:false`，工具输出 `repo_map changed: not a git repository: <path>`，不抛错。
- 结果按相对路径排序并去重；符号注解来自现有索引，未收录的文件标 `[not indexed]`，在索引里已被删除的文件标 `[deleted]`。

## 导入依赖图

`extractImports(source, ext)` 先做一轮字符扫描：注释内容替换为空格、字符串区间记入掩码（字符串或注释里的 `require('./x')` 不会成为边），再把被格式化工具换行的 `import { … } from` 语句合并后匹配，并跳过 `/…/` 正则字面量：

- JS/TS：`import x from './a'`、`export … from`、`import './side'`、`require('./a')`、`await import('./a')`；注释行（`//` `/*` `*`）跳过。
- Python：`from .a import x` / `import a.b`；Go：`import (` 块内的字符串；Rust：`use crate::a` / `mod a`；其余语言兜底匹配 `require|include`。

`resolveSpecifier(fromRel, spec, files, flavour)` 把说明符解析成仓库内相对路径：

- 相对路径拼到 `dirname(fromRel)` 后依次尝试原样、`RESOLVE_EXT`（`.js .mjs .cjs .jsx .ts .tsx .mts .cts .json .py .go .rs`）与 `index.*` / `__init__.py` / `mod.rs` / `lib.rs`。
- `@/x` 与 `~/x` 依次尝试仓库根的 `x` 和 `src/x`。
- Python 相对导入按点号数量上跳目录；裸包名（`react`、`lodash/fp`）返回 `null`，计入 external。

`buildGraph(files)` 返回 `{ edges, reverse, external, unresolved, internalCount }`：`edges` 是 `from → [to…]`，`reverse` 是 `to → [from…]`，同一对文件只记一次；文件导入自己会保留为单节点环。`findCycles(graph)` 用**迭代式** Tarjan 强连通分量找出环（递归深度不随依赖链增长），环内路径按真实边排序后再渲染，而不是把成员按字母序拼成一条并不存在的路径。

## 架构守卫

`repo_arch` 在 `buildGraph` 之上给出四段报告：

- **cycles**：`findCycles` 的结果，每环一行 `a -> b -> a`。
- **orphans**：没有任何 importer、且 `isEntryFile`/`isTestFile`/配置文件/文档/JSON 都判否的文件，帮助发现死模块。
- **most imported**：`topFanIn` 按引用者数量降序（并列按路径升序）取前 `limit` 个。
- **layer violations**：`parseLayers("src/ui>src/service>src/data")` 得到自上而下的顺序；若某文件导入了层序中**更靠上**的文件，即记为违规（下层不应依赖上层）。未传 `layers` 时跳过该段。

## 测试影响选择

`repo_tests` 三条路径：

1. 输入：`files` 显式清单（逗号分隔）；否则 `changed`（默认 true）走 `changedFiles(root)` 取 git 工作区变更。
2. `impactedTests(graph, changed, { known, maxDepth, limit })` 从变更文件反向 BFS（默认最远 6 层），命中 `isTestFile` 即收录，按深度升序、路径升序输出；直接改到的测试文件也在其中。
3. `run: true` 时 `detectTestCommand(root)` 选命令（`scripts.test` 且不是占位文本 → `npm test`；`Cargo.toml` → `cargo test`；`go.mod` → `go test ./...`；存在 pytest 配置 → `python -m pytest -q`），`command` 可覆盖。`runTests` 用 `spawn(shell: true)` 执行，捕获 stdout+stderr 最多 200KiB（达到上限后停止追加并标记 truncated）；超时（默认 120s）时 kill 整个进程树（Windows 用 `taskkill /T /F`，POSIX 用进程组），并在 1.5s 宽限期后强制返回，不让残留子进程拖住管道；`parseFailures` 从输出中提取失败用例（node:test 的 `not ok N -` / `✖`、jest 的 `● name`、pytest 的 `FAILED id`、go 的 `--- FAIL:`）。

## AGENTS.md digest

`repo_digest` 的调用链：`resolveOut` 校验输出路径（拒绝绝对路径、空路径与跳出仓库的 `..`）→ `renderDigest` 生成 Markdown → 目标不存在时用 `wrapDigest` 加标记后创建；目标已存在时按 `overwrite` 决定整文件替换，否则 `mergeDigest` 只替换 `<!-- repo-memory:begin -->` 与 `<!-- repo-memory:end -->` 之间的区块（没有标记则拒绝并提示）→ 需要时 `mkdir -p` 后写入。

- 布局段按目录聚合文件数与符号数，`depth` 控制展开层数（默认 2）。
- 符号段每个文件最多 `max_symbols` 个符号（默认 10）；`max_files`（默认 150）与 24,000 字符预算共同截断，超出时结尾标注。
- digest 复用同一份索引，不额外遍历仓库；工具输出报告写入路径、字节数、文件数与符号数。

## 索引文件格式

缓存路径：

```
$DSH_HOME/cache/repo-index/<sha1(path.resolve(root)) 前 16 位>.json
```

`DSH_HOME` 默认 `~/.dsh`。文件是单行 JSON：

```json
{
  "version": 4,
  "root": "/abs/path/to/repo",
  "builtAt": "2026-12-13T11:30:00.000Z",
  "stats": {
    "files": 812,
    "symbols": 9304,
    "parsed": 37,
    "reused": 775,
    "parsedBytes": 1048576,
    "truncated": 812,
    "durationMs": 240
  },
  "files": [
    {
      "rel": "src/search.js",
      "ext": ".js",
      "size": 20480,
      "mtimeMs": 1765625400000,
      "lines": 640,
      "imports": [{ "spec": "./walk.js", "kind": "static" }],
      "symbols": [
        { "name": "search", "kind": "function", "line": 42, "signature": "export function search(index, query, opts = {})" }
      ]
    }
  ]
}
```

`stats.truncated` 记录本次 `collectFiles` 返回的条目数，用于判断是否触到 20,000 文件上限；它不是布尔值。

## 增量策略

- **复用条件**：同一 `rel`，且 `mtimeMs` 与 `size` 均未变，`symbols` 是数组。命中时完全跳过读文件。
- **重新解析**：`mtime` 或 `size` 任一变化即重读。没有内容哈希，因此「大小与 mtime 都被保留的内容修改」不会被发现；需要强制重建可调用 `buildIndex(root, { force: true })`（工具层未暴露 `force`）。
- **删除文件**：新清单里不存在即从索引消失，不会留下孤儿记录。
- **截断变化**：每次构建都重新应用 `maxFiles` / `maxFileBytes`，缩小上限后旧的多余条目不会自动保留。
- **版本升级**：`CACHE_VERSION` 变化会让旧缓存整体失效并重建；当前为 4（v0.5.0 起用，因为 Unicode 标识符提取改变了缓存条目的含义，v0.4 及更早的缓存需要重建）。

## 边界与失败模式

| 情况 | 行为 |
| --- | --- |
| `path` 不存在 | 返回 `repo_xxx: repo not found: <path>` 文本，不抛异常 |
| `path` 是文件 | 返回 `repo_xxx: not a directory: <path>` 文本，不抛异常 |
| 任何工具内部抛错 | `index.js` 的 `guard` 包装捕获，返回 `repo_xxx: <原因>` |
| 参数写成 `./lib/`、`lib\`、`/lib` 或大小写不同（Windows） | `normalizeRel` / `findRel` / `relInPrefix` 归一后再匹配 |
| `kind` 过滤器写成 `Function` | 忽略大小写后匹配 |
| `repo_tests` 的 `files` 含索引里没有的路径 | 归一化后仍找不到的列进 `not in the index (ignored): ...`，其余照常选测试 |
| `changed:true` 但目录不是 git 仓库 | 返回说明文本，不抛错 |
| `repo_digest` 输出已存在且带标记 | 只更新标记区块，标记外内容保留 |
| `repo_digest` 输出已存在但没有标记且未传 `overwrite` | 拒绝写入，原文件保持不变，提示加标记或用 `overwrite: true` |
| `repo_digest` 输出为绝对路径或含 `..` | `resolveOut` 拒绝，工具返回说明 |
| 单个文件读取失败（EBUSY/EPERM/EMFILE） | 该文件记为 `unreadable` 并继续构建，但**不当作空文件写进缓存**；下次构建会重试 |
| 缓存不存在 / JSON 损坏 / 版本不符 | 静默重建 |
| 缓存写入失败（只读盘、权限） | 忽略；查询仍返回本次内存中的索引 |
| 二进制或超过 `maxFileBytes`（默认 512KB） | 跳过，不解析 |
| `prepare` 后并发搜索 | `index.__search` 复用同一份 BM25 统计 |
| `impact` 超出 24MB 预算 | 剩余文件计入 `skipped`，结果标记 `truncated` |
| `impact` 引用超过 `limit` | 排序后截断，`totalReferences` 保留真实总数 |
| 非 UTF-8 源码 | 按 UTF-8 解码，符号名/行文本可能偏差 |
| 非 ASCII 标识符（中文/日文名、`caféX`） | JS/TS 与 Python 提取器支持 Unicode 标识符（JS/TS 用 `\p{ID_Start}`/`\p{ID_Continue}`，允许 `$`；Python 用 `\p{L}`/`\p{N}` 与 `_`，不含 `$`），`caféX` 完整保留；搜索、模糊匹配与引用扫描也按 Unicode 识别名称；其余语言提取器仍只识别 ASCII 标识符 |
| 忽略文件里有无法编译的模式（如 `[z-a]`） | 跳过该条规则，其余规则照常生效，不中断扫描 |
| `file` 只给裸文件名且多处匹配 | `findRel` 取最短路径，`repo_symbol` 额外输出 `file matched N paths` 列出候选 |
| 符号提取漏判/误判 | 正则启发式的固有限制，不是索引损坏 |
| `repo_symbol` 找不到符号 | 返回 `symbol not found` 与最多 5 个相近名字 |
| `repo_symbol` 同名多处定义 | 按路径排序取第一个，其余位置列在 `other definitions`，可用 `file` 指定 |
| `repo_symbol` 函数体边界判断偏差 | 花括号配平/缩进启发式，用 `context` 与 `max_lines` 控制，必要时读完整文件 |
| 动态引用（`getattr`、字符串 `import`、`send`、反射） | 不会出现在 `impact` 结果中 |
| 导入说明符用变量拼接 / tsconfig paths 别名 | 记为 unresolved，不出现在图与测试选择里 |
| `repo_arch` 未传 `layers` | 跳过分层越界段，其余三段照常输出 |
| `repo_tests` 在非 git 目录且未传 `files` | 变更清单为空，tools 提示后只列出 0 个受影响测试（`run:true` 仍会跑测试命令） |
| `repo_tests` 的测试命令失败 / 超时 | 输出里给 exit code 与截断后的失败列表，超时标记 timed out，不抛工具错误 |
| `repo_tests run:true` | 在仓库根执行项目自己的测试命令（子进程），这是唯一运行代码的路径 |

## 测试

`test/config.test.js` 覆盖 `Config` 默认值与覆盖、`maxFiles`/`maxFileBytes`/`extraIgnoreDirs`/`respectGitignore` 传入索引器；`test/walk.test.js`、`test/symbols.test.js`、`test/store.test.js`、`test/search.test.js` 覆盖收集、提取、缓存复用与检索排序；`test/git.test.js` 用临时仓库验证 status/diff/改名/非仓库；`test/git-list.test.js` 验证 `git ls-files` 清单与嵌套 `.gitignore`；`test/body.test.js` 覆盖花括号/缩进函数体、默认参数对象字面量、上下文、截断与同名消歧；`test/digest.test.js` 覆盖 Markdown 结构、截断、输出路径校验与标记合并；`test/imports.test.js` 覆盖导入提取、说明符解析、图构建与找环；`test/arch.test.js` 覆盖入口/测试判定、fan-in 排行、孤儿、分层解析与渲染；`test/test-impact.test.js` 覆盖反向 BFS 选测试、失败输出解析与渲染；`test/imports-hardening.test.js` 覆盖多行 import、注释/字符串/正则、深链 Tarjan、自引用与说明符归一；`test/tests-hardening.test.js` 覆盖 BOM、失败行清洗、超时杀进程树与输出上限；`test/audit-regressions.test.js` 覆盖读失败不缓存、`maxFileBytes` 去重键、非法忽略规则、git 工作区二进制过滤、转义尾空格、正则字面量与同名文件候选；`test/unicode.test.js` 覆盖 JS/TS 与 Python 的 Unicode 标识符提取、CJK/重音符号搜索、模糊匹配与引用扫描。在插件目录内运行：

```
node --test
```
