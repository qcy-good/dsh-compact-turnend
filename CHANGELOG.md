# Changelog

## v0.3.1（2027-01-03）

- **无运行代码变更**：行为与 v0.3.0 相同；本版把 v0.3.0 发布后补的 `selftest.mjs` 第 17 条（handler 级：手动压缩进行中跳过 `turn-stopping`，结束后恢复）与文档回写随版本收口。
- **验证**：`selftest.mjs` 17 条全绿；容器 `check-all.ps1` 全绿。

## v0.3.0（2027-01-01）

- **触发改为 turn-end**：不再挂钩 `agent/pre-step`；0.3 在 `agent/turn-stopping` 用剪枝+摘要，0.4 在 `turn-stopping` 记 pending、`agent/status idle` 后调用官方 `compactNow`。
- **守卫**：per-session 的进行中压缩、官方本回合尝试（成功或失败）、插件本回合尝试、每回合只决策一次、子代理跳过、冷却；手动 `/compact` 的 `turn === null` 不记作官方尝试。
- **配置**：新增 `compat`（`auto`/`0.3`/`0.4`）；`retainRatio`/`retainTokens` 标为 0.3 专用。
- **验证**：`selftest.mjs` 16 条全绿；0.3 在 0.3.0-rc.5 实测（临时 `triggerRatio: 0.2`）：turn-end 触发剪枝+摘要成功（339,713 → 172,997 tokens，turn 327，`fill=0.250`），并实测 `dryRun`、子代理跳过、中止回合、手动 `/compact` 守卫；0.4 在 0.4.0-rc.2 实测（临时 `triggerRatio: 0.1`）：turn 346 `pending` → idle `compactNow` 成功（`fill=0.318`，258,349 tokens / 224 seq，官方检查点 + `<recent-messages>` 引用，无剪枝）；并实测 turn 348 `dryRun`、turn 349 冷却跳过、turn 351 官方回合内自动压缩后 `official=true` 跳过、turn 353 结束后 0.4 手动 `/compact`（`turn: null`、无 prune）（官方失败后/手动压缩运行中仍仅 selftest）。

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
