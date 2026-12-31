# Changelog

## v0.2.0（2026-12-29）

- **全量改名 `dsh-compact-turnend`。** 仓库 `qcy-good/dsh-compact-once` → `qcy-good/dsh-compact-turnend`（旧地址 301）、本地目录、`package.json` 的 `name`/三处仓库地址、加载 id（`cordis.patch.yml`）、`index.js` 的 `name`/日志文件、README、PUBLISHING、市场条目文件名与 url，全部同步。
- **行为不变**：压缩触发仍是 `agent/pre-step` 的「剪枝 + 摘要」一次事务；回合末触发见后续版本。
- **代价**：安装 id 变化 → 必须重装；市场条目换文件名 → PR 重新提交；旧备份目录与历史条目保留旧名不回写。
- **旧用户迁移**：更新后会同时出现 `dsh-compact-once` 和 `dsh-compact-turnend`；请用 `dsh plugin remove dsh-compact-once` 卸载旧包，只保留新插件。
- **验证**：`node --check` + `selftest.mjs` 全绿；容器 `check-all.ps1` 全绿。

## v0.1.0（2026-12-12）

- 首个公开版本：一次事务完成剪枝+摘要

## v0.1.0

- 首个版本：在 `agent/pre-step`（模型请求之前、回合仍打开）用一次事务完成「剪枝 + 摘要」，避免内置路径的独立剪枝缓存税。
- 以 `{ prepend: true }` 抢在 `compaction-basic` 的 pre-step 监听器之前，因此单步内冲过内置阈值也能先被接住。
- 保留口径与 `compaction-basic` 一致：`retainRatio × (contextWindow − reservedCompletionTokens)`，优先读 live compaction 配置。
- 表面位置选区间（跳过节点 0 的 system/message），工具配对边界被拒时左移重试。
- `dryRun` 只计算并记录；`debug` 写入 `~/.dsh/dsh-compact-once.log`。
- 自检 11 条：配置归一化、官方 retain 公式、触发判定、区间选择与非法输入。
- 插件页简介使用中文：`package.json` description + `locale/zh.json` 的 `meta.title`/`meta.description`；`locale/en.json` 作为 `readPluginMeta` 基准。
