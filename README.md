# 代码库记忆

`dsh-repo-memory` 为仓库建立一份本地索引，让 Agent 用几次查询了解目录、检索符号、追踪引用、梳理导入依赖、检查循环与分层越界、挑选受影响的测试、查看 git 变更，而不是每一轮都重新 `grep` / `glob` 全仓翻找；需要时还能把索引导出成 `AGENTS.md` 摘要。

## 解决什么问题

长会话里，Agent 经常反复做同样的事：`glob` 列出目录、`grep` 找一个函数、再逐个 `read` 文件确认签名。仓库越大，这些调用越慢，命中结果和文件内容也越容易挤占上下文。

这个插件在第一次查询时遍历一次仓库，把「文件 → 顶层符号」写成本地 JSON 索引；之后的查询只读索引，文件没改就不重新解析。索引只在 DSH 缓存目录里，仓库本身保持只读。

## 安装

```
dsh plugin add github:CN751/dsh-repo-memory
```

也可以在 dsh-market 里搜索 `dsh-repo-memory` 一键安装。装好后不需要配置，下一轮会话里八个工具直接可用。

## 配置（可选）

所有字段都有默认值。需要时在 DSH 里编辑 `dsh-repo-memory` 这一行的配置（由宿主校验并保存），改动后插件重载生效：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `maxFiles` | `20000` | 一次索引最多收集的文件数（1–200000）；超出后按仓库相对路径排序截断。 |
| `maxFileBytes` | `524288` | 单个源码文件的大小上限，单位字节（1–67108864）；更大的文件跳过。 |
| `respectGitignore` | `true` | 在 git 仓库里用 `git ls-files --cached --others --exclude-standard` 取文件清单，嵌套 `.gitignore`、`.git/info/exclude` 与全局 exclude 生效，`.dshignore` 继续叠加。设为 `false` 时退回目录遍历：只跳过内建的忽略目录，不再读取 `.gitignore` / `.dshignore`。 |
| `extraIgnoreDirs` | `[]` | 额外跳过的目录**名**（忽略大小写，任意层级生效），叠加在 `node_modules`、`dist`、`build`、`out`、`coverage`、`vendor`、`target` 等内建目录之上，例如 `["generated", "fixtures"]`。 |

这些选项影响索引内容：改动后下一次查询会按新选项重建或裁剪索引；并发索引的去重键包含这些选项，不同配置互不串用。

## 八个工具

`repo_map` / `repo_search` / `repo_symbol` / `repo_impact` / `repo_imports` / `repo_arch` 只读文件、只写缓存目录；`repo_tests` 默认只读，传 `run: true` 才会执行项目自己的测试命令；`repo_digest` 只在调用时写一个仓库内的 Markdown 文件。八个工具都接受 `path`：仓库根目录，绝对路径或相对当前会话工作目录，省略时为当前工作目录。

文件与目录参数不必和索引里的写法完全一致：`./lib/`、`lib\`、`lib`、`/lib` 等价，Windows 上大小写也不敏感，`file` 还接受唯一的后缀（如 `search.js`）。`kind` 过滤器同样忽略大小写。参数指向不存在的路径或不是目录时，工具返回 `repo_xxx: <原因>` 文本而不是抛异常。

### repo_map：先看目录里有什么

```
repo_map { "path": ".", "scope": "lib", "depth": 2, "max_files": 80 }
```

输出按目录分组的文件清单，每个文件下列出最多 6 个顶层符号（`L行号 kind 名称 签名`）。`scope` 只看仓库内某个子目录，`depth` 是目录分组深度（1–6，默认 2），`max_files` 默认 120、上限 2000。内容超出预算时末尾会标出 truncated，可缩小 `scope` 或提高 `max_files`。

只看改动过什么：

```
repo_map { "changed": true }
repo_map { "since": "HEAD~3", "scope": "src" }
```

`changed:true` 平铺列出暂存、未暂存与未跟踪文件，每行是状态字母 + 路径 + 该文件已知符号；删除文件标 `[deleted]`。`since` 接受任意 git ref（如 `HEAD~1`、`main`），列出与它不同的文件。目录不是 git 仓库时返回说明文字而不是报错。

### repo_search：按名字或签名找定义

```
repo_search { "query": "parseOptions", "scope": "src", "kind": "function", "limit": 10 }
```

按符号名、签名和路径词做 BM25 排序，返回 `file:line`、kind 和签名。完全同名的命中排最前，其次是前缀匹配、包含匹配；`kind` 可过滤 `function` / `class` / `interface` / `struct` 等；`limit` 1–50，默认 20。没有 BM25 命中且查询至少 3 个字符时，会退化为子序列模糊匹配（输出里 `mode fuzzy`）。

### repo_symbol：只读一个函数体

```
repo_symbol { "symbol": "collectFiles", "file": "lib/walk.js", "context": 3, "max_lines": 120 }
```

按精确名字定位符号，从定义行开始读取函数/方法体，返回带行号的代码与少量上下文，省掉「搜索 → 打开整个文件 → 找到行号」的来回。花括号语言按 `{}` 配平（跳过注释与字符串里的花括号），Python/Ruby/YAML 等按缩进判断结束；同名符号在多处定义时按路径排序取第一个，`file` 可指定仓库相对路径消歧，其余位置会列在 `other definitions`。`context` 0–10（默认 3），`max_lines` 1–400（默认 120），超出时标记 truncated 并给出真实结束行。

### repo_impact：改之前看谁在引用

```
repo_impact { "symbol": "searchReport", "limit": 50 }
```

先列出该标识符的定义位置，再列出每个引用它的文件与行号（附截断后的行文本），最后汇总引用文件数、扫描文件数。匹配按整词（token）进行，`searchReportV2` 不会被算作 `searchReport`。`limit` 是引用行上限，1–300，默认 80。

### repo_imports：导入依赖图

```
repo_imports { "file": "lib/search.js", "depth": 2 }
repo_imports { "limit": 15 }
```

索引阶段顺带解析每个文件里的 `import` / `require` / `from … import` / `use` 语句，相对路径解析到仓库内的真实文件（`./x` 自动补 `.js` `.ts` `.tsx` 等扩展名与 `index.*`，`@/` `~/` 先按仓库根、再按 `src/` 前缀尝试）。省略 `file` 时输出总览：文件数、内部边长、被引用最多的文件、循环依赖；指定 `file`（仓库相对路径）时输出该文件导入谁、谁导入它，以及 `depth` 层内的传递依赖（1–4）。外部包记在 external 里，解析不到的相对路径记在 unresolved 里，方便发现断链。

### repo_arch：架构守卫

```
repo_arch { "layers": "src/ui>src/service>src/data", "limit": 20 }
```

一份报告列出四类问题：循环依赖（Tarjan 强连通分量）、孤儿文件（没有任何文件导入它，且不是入口/测试/配置）、被引用最多的文件排行、以及可选的**分层越界**——用 `layer1>layer2>layer3` 声明自上而下的依赖顺序，下层指回上层即判违规。适合在重构前快速确认「这个仓库的依赖形状对不对」。

### repo_tests：改动会影响哪些测试

```
repo_tests { "changed": true }
repo_tests { "files": "lib/search.js,lib/store.js", "run": true }
```

从改动文件出发，沿导入反向图向上 BFS，找出直接或间接依赖它们的测试文件（识别 `test/` `tests/` `__tests__/` `*.test.*` `*.spec.*` `test_*.py`）。`changed: true` 用 git 变更文件，`files` 可显式给清单（逗号分隔）；被直接改动到的测试文件本身也算受影响（depth 0）。传 `run: true` 时用项目的测试命令跑一遍（`package.json` 的 `scripts.test`、`go.mod`、`Cargo.toml` 或 pytest 配置自动识别，`command` 可覆盖），并解析失败输出：node:test / jest / pytest / go test 的失败用例都会列出来，`timeout_ms` 默认 120000。

### repo_digest：把索引写成 AGENTS.md

```
repo_digest { "out": "AGENTS.md", "depth": 2, "max_symbols": 10 }
```

生成一份 Markdown：仓库布局（目录聚合的文件数与符号数）+ 每个文件的顶层符号清单。后续会话读到 `AGENTS.md` 就能先建立方向感，再决定读哪些文件。默认写到仓库根的 `AGENTS.md`，输出路径必须是仓库内的相对路径。

新文件会写在 `<!-- repo-memory:begin -->` 与 `<!-- repo-memory:end -->` 之间；文件已存在且带这对标记时只替换标记内的内容，你在标记外手写的说明会原样保留；没有标记的文件不会被改动，除非显式传 `overwrite: true` 整文件替换（这时仍会重新加上标记）。

## 缓存位置

```
$DSH_HOME/cache/repo-index/<sha1(仓库绝对路径) 前 16 位>.json
```

`DSH_HOME` 未设置时默认为 `~/.dsh`（Windows 上是 `C:\Users\<用户名>\.dsh`）。每个仓库一份 JSON；目录不存在时会自动创建。缓存是尽力而为：写失败只影响下次重建，不影响本次查询结果。

## 性能上限

- 单次索引默认最多 **20,000 个文件**（`maxFiles` 可调，上限 200,000），超出后按相对路径排序确定性截断。
- 单个文件默认上限 **512KB**（`maxFileBytes` 可调，上限 64MB），超过的文件会跳过、不解析符号。
- 只处理源码扩展名（`.js` `.ts` `.py` `.go` `.rs` `.java` `.kt` `.cs` `.c` `.cpp` `.rb` `.php` `.swift` `.scala` `.lua` `.sh` `.sql` `.vue` `.svelte` 等），并跳过 `.git`、`node_modules`、`dist`、`build`、`.venv`、`__pycache__` 等目录。
- 首次索引后按 `mtime + size` 复用未改动文件的解析结果，只有变化的文件会重新解析（符号与导入一起复用）；读取失败（被占用/权限）的文件不会缓存成空记录，下次会自动重试。
- `repo_tests` 的测试选择依赖导入图，因此只对「静态导入关系」有效：运行时注入、反射、字符串路径加载不会体现。

## 已知限制

- **正则/逐行提取，精度有限**：多行签名、宏生成的代码、装饰器包裹、模板字符串里的代码可能漏掉；同名重载只按名字合并。`kind` 是启发式判断，不保证与编译器一致。
- **不支持动态语言反射**：Python `getattr`、JS 字符串 `import`、Ruby `send`、依赖注入等运行时才确定的引用无法追踪。`repo_impact` 是文本级引用搜索，注释和字符串里的同名文字也会被算作引用，且不区分作用域，不能替代类型检查或重构工具。
- **函数体边界是启发式**：`repo_symbol` 靠花括号配平或缩进推断结束行，会跳过字符串、注释与 `/…/` 正则字面量；一行多个声明、宏、生成代码或缩进风格特殊的文件仍可能提前/延后结束，可用 `context` 与 `max_lines` 控制读取范围，必要时仍应读完整文件。
- 索引只扫描源码文本，不执行代码；非 UTF-8 源文件可能因解码产生偏差。
- **导入解析是启发式**：注释与字符串里的伪 `require` 不算边，被格式化工具换行的 `import { … } from` 会合并解析，`/…/` 正则字面量不参与；支持相对路径与 `@/` `~/` 别名，但不读 `tsconfig` 的 `paths`、webpack/vite 别名配置，也不跟踪动态拼出的路径；循环检测与影响面因此只覆盖静态可达的边。
- **标识符 Unicode 支持范围**：JavaScript/TypeScript 与 Python 的符号提取支持 Unicode 标识符（如 `处理数据`、`用户服务`、`café`、`caféX`），名字不再被截断；符号搜索、模糊匹配与引用扫描同样支持 Unicode 名称。其余语言提取器目前仍只识别 ASCII 标识符。
- 二进制文件与超大文件被跳过；每个文件最多 500 个符号，签名截断到 200 字符；单次 `repo_symbol` 最多返回 400 行。
- 在 git 仓库里文件清单来自 `git ls-files`，因此嵌套 `.gitignore`、`.git/info/exclude` 与全局 gitignore 都按 git 的规则生效；非 git 目录退化为读取仓库根的 `.gitignore` 与 `.dshignore`（支持常见模式，但不读嵌套或全局忽略文件）。

## 读写边界

`repo_map`、`repo_search`、`repo_symbol`、`repo_impact`、`repo_imports`、`repo_arch` 只读文件、只写缓存目录；`repo_tests` 默认只读，只有传 `run: true` 时才以子进程执行项目自己的测试命令（这是唯一会运行代码的路径）；`repo_digest` 仅在调用时写一个仓库内的 Markdown 文件（默认 `AGENTS.md`），不会改动源码或其他文件。索引构建失败会以 `repo_xxx: <原因>` 文本返回，缓存损坏或版本不符时会自动重建。
