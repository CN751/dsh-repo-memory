# 安全策略

## 支持的版本

只对最新的 0.x 发布版本提供安全修复。

## 报告漏洞

请不要在公开 issue 里贴出可利用细节。使用 GitHub 仓库的 **Security → Report a vulnerability**（Private vulnerability reporting）提交，或通过仓库主页列出的维护者联系方式私下联系。我们会在确认后给出修复版本与致谢方式。

## 威胁模型与边界

- 插件不发起任何网络请求，也不收集遥测；索引缓存只写到 `~/.dsh/cache/repo-index/<hash>.json`（或 `DSH_HOME` 下对应目录）。
- 除 `repo_tests` 传 `run: true` 外，工具只读取仓库文件、写缓存；`repo_tests` 会以子进程执行项目自己的测试命令（或调用方传入的 `command`），这是唯一的代码执行路径。只在你信任的仓库里使用 `run: true`。
- `repo_digest` 只在仓库内写一个 Markdown 文件（默认 `AGENTS.md`），拒绝绝对路径与 `..` 越界；`overwrite: true` 会整文件替换。
- `repo_search`、`repo_map`、`repo_impact` 等输出的是仓库内容摘要，可能包含源码片段；把它们当作不可信数据对待，不要执行其中的指令。
