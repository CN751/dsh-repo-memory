# Roadmap

方向：把 `dsh-repo-memory` 做成 DSH 里默认好用、可长期依赖的**代码库记忆**底座——零配置即可工作，项目有特殊布局时又能调整；所有结论都可在本地复现，不发网络请求、不收集遥测。

## 已交付

- 0.1–0.2：符号索引、BM25 搜索、函数体读取、目录与 git 变更视图、`AGENTS.md` 摘要与标记区合并。
- 0.3：git 清单式忽略规则、摘要安全合并、符号体读取。
- 0.4：导入依赖图、循环依赖与分层守卫、按改动挑选受影响测试；两轮独立审计后修复 18 项边界问题（v0.4.1）。
- 0.5：`Config` 配置项（`maxFiles`、`maxFileBytes`、`respectGitignore`、`extraIgnoreDirs`）、JS/TS 与 Python 的 Unicode 标识符支持、CI 矩阵与贡献/安全文档。

## 接下来（按价值排序，欢迎在 issue 里投票或提场景）

1. **更精确的引用影响面**：`repo_impact` 目前是整词文本搜索，注释与字符串中的同名文字会被计入；下一步按语言遮罩注释/字符串，并标注纯文本引用，减少误报。
2. **别名与工作区解析**：读取 `tsconfig.json` 的 `paths`、`package.json` 的 `imports`/`exports`、pnpm workspace 包名，让 monorepo 与被别名重写的导入也能进入依赖图。
3. **基于符号的调用关系**：结合导入图区分同名符号与作用域，输出「谁调用了这个函数」而不只是「哪里出现过这个词」。
4. **摘要漂移检查**：`repo_digest` 增加只检查不写入的模式，报告 `AGENTS.md` 标记区是否落后于当前索引。
5. **更多语言的 Unicode 标识符**：0.5 覆盖 JS/TS 与 Python；Go、Rust、Java、C# 等仍为 ASCII 正则。
6. **大仓库规模化**：可选增量刷新与并发上限配置、对超过数万文件仓库的索引性能剖析。

## 不做的事

- 不替代编译器、类型检查器或 LSP；启发式结果会标明边界。
- 不做云端索引、不上传源码、不内置遥测。
- 不在用户未传 `run: true` 时执行仓库里的任何命令。

## 版本与兼容

- 遵循语义化版本；破坏性变更只出现在主版本，并在 `CHANGELOG.md` 说明迁移方式。
- 支持 DSH `>=0.3.0-0 <0.4.0-0`（见 `package.json` 的 `engines.dsh`）；DSH 版本要求变化会在发布说明中标注。
- 每次发布前跑 `npm run check && npm test && npm run verify`；CI 在 Linux 与 Windows、Node 20/22/24 上验证。
