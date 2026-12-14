# 参与开发

欢迎 issue 和 pull request。这个插件刻意保持小而透明：纯 ESM、无构建步骤，库模块都可以脱离 DSH 宿主单独测试。

## 本地检查

需要 Node.js 20 或更高版本。

```bash
npm install
npm run check    # 对每个模块做语法检查
npm test         # node --test，单元测试与回归测试
npm run verify   # 用假 Cordis 上下文注册并调用八个工具
```

## 代码地图

| 路径 | 职责 |
| --- | --- |
| `index.js` | 插件入口：`Config` schema、默认值、八个工具的参数定义与文本输出 |
| `lib/walk.js` | 文件枚举：git 清单、`.gitignore`/`.dshignore` 匹配、二进制嗅探 |
| `lib/store.js` | 索引构建与缓存（`~/.dsh/cache/repo-index/`） |
| `lib/symbols.js` | 各语言符号提取（正则 + 注释/字符串遮罩） |
| `lib/search.js` | BM25 符号检索、引用扫描、目录/变更视图渲染 |
| `lib/body.js` | 符号函数体定位（花括号配平 / 缩进） |
| `lib/imports.js` | import/require 解析、说明符解析、迭代 Tarjan 环检测 |
| `lib/arch.js` | 架构报告：环、孤儿、fan-in、分层越界 |
| `lib/tests.js` | 受影响测试选择、测试命令识别与执行 |
| `lib/git.js` | git 变更清单与文件清单 |
| `lib/digest.js` | `AGENTS.md` 摘要渲染与标记区合并 |
| `lib/rel.js` | 仓库相对路径归一化与后缀匹配 |

## 改动约定

- 改行为就加测试：回归用例放在 `test/`，命名 `*.test.js`，用 `node:test` 与 `node:assert/strict`，不引入测试框架。
- 用户可见的行为、限制或参数变化，同步更新 `README.md`、`docs/DETAIL.md` 与 `locale/zh.json`、`locale/en.json` 的描述。
- 不自行读取或改写 profile 的 `cordis.patch.yml`；配置只能通过导出的 `Config` schema 声明，由宿主校验与保存。
- 保持无联网、无遥测；新增运行时依赖需要充分理由。当前唯一的运行时依赖是宿主同样自带的 `@deepseek-ai/schemastery`（用于声明 `Config`）。
- 提交信息建议用 `feat:` / `fix:` / `docs:` / `chore:` 前缀。

## 维护者发布流程

1. 更新 `package.json` 的 `version` 与 `CHANGELOG.md`。
2. 跑完 `npm run check && npm test && npm run verify`。
3. 提交并打标签：`git tag vX.Y.Z && git push origin main vX.Y.Z`。
4. 用 `gh release create vX.Y.Z --title "vX.Y.Z — …" --notes-file …` 发布说明；dsh-market 条目在 `awesome-dsh-plugin` 仓库的 `data/plugins/CN751__dsh-repo-memory.yml`，能力描述变化时同步更新。

## 报告问题

安全问题请按 [SECURITY.md](SECURITY.md) 私下报告；普通缺陷用 issue 模板并附上插件版本、DSH 版本、操作系统与最小复现。
