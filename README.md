# 代码库记忆

`dsh-repo-memory` 为仓库建立一份本地符号索引，让 Agent 用几次查询了解目录、检索符号、追踪引用、查看 git 变更，而不是每一轮都重新 `grep` / `glob` 全仓翻找；需要时还能把索引导出成 `AGENTS.md` 摘要。

## 解决什么问题

长会话里，Agent 经常反复做同样的事：`glob` 列出目录、`grep` 找一个函数、再逐个 `read` 文件确认签名。仓库越大，这些调用越慢，命中结果和文件内容也越容易挤占上下文。

这个插件在第一次查询时遍历一次仓库，把「文件 → 顶层符号」写成本地 JSON 索引；之后的查询只读索引，文件没改就不重新解析。索引只在 DSH 缓存目录里，仓库本身保持只读。

## 安装

```
dsh plugin add github:CN751/dsh-repo-memory
```

也可以在 dsh-market 里搜索 `dsh-repo-memory` 一键安装。装好后不需要配置，下一轮会话里五个工具直接可用。

## 五个工具

前四个工具只读；`repo_digest` 只在你指定输出文件时写一次磁盘。五个工具都接受 `path`：仓库根目录，绝对路径或相对当前会话工作目录，省略时为当前工作目录。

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

- 单次索引最多 **20,000 个文件**，超出后确定性截断。
- 单个文件默认上限 **512KB**，超过的文件会跳过、不解析符号。
- 只处理源码扩展名（`.js` `.ts` `.py` `.go` `.rs` `.java` `.kt` `.cs` `.c` `.cpp` `.rb` `.php` `.swift` `.scala` `.lua` `.sh` `.sql` `.vue` `.svelte` 等），并跳过 `.git`、`node_modules`、`dist`、`build`、`.venv`、`__pycache__` 等目录。
- 首次索引后按 `mtime + size` 复用未改动文件的解析结果，只有变化的文件会重新解析。

## 已知限制

- **正则/逐行提取，精度有限**：多行签名、宏生成的代码、装饰器包裹、模板字符串里的代码可能漏掉；同名重载只按名字合并。`kind` 是启发式判断，不保证与编译器一致。
- **不支持动态语言反射**：Python `getattr`、JS 字符串 `import`、Ruby `send`、依赖注入等运行时才确定的引用无法追踪。`repo_impact` 是文本级引用搜索，注释和字符串里的同名文字也会被算作引用，且不区分作用域，不能替代类型检查或重构工具。
- **函数体边界是启发式**：`repo_symbol` 靠花括号配平或缩进推断结束行；一行多个声明、宏、生成代码或缩进风格特殊的文件可能提前/延后结束，可用 `context` 与 `max_lines` 控制读取范围，必要时仍应读完整文件。
- 索引只扫描源码文本，不执行代码；非 UTF-8 源文件可能因解码产生偏差。
- 二进制文件与超大文件被跳过；每个文件最多 500 个符号，签名截断到 200 字符；单次 `repo_symbol` 最多返回 400 行。
- 在 git 仓库里文件清单来自 `git ls-files`，因此嵌套 `.gitignore`、`.git/info/exclude` 与全局 gitignore 都按 git 的规则生效；非 git 目录退化为读取仓库根的 `.gitignore` 与 `.dshignore`（支持常见模式，但不读嵌套或全局忽略文件）。

## 读写边界

`repo_map`、`repo_search`、`repo_symbol`、`repo_impact` 只读文件、只写缓存目录；`repo_digest` 仅在调用时写一个仓库内的 Markdown 文件（默认 `AGENTS.md`），不会改动源码或其他文件。索引构建失败会作为工具错误返回，缓存损坏或版本不符时会自动重建。
