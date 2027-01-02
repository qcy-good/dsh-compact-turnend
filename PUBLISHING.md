# dsh-compact-turnend · 上架状态

> 发版机制（三件套、市场判定、PR/CI、凭据坑）唯一源在容器 `..\doc-container\发版与市场.md`；本文件只记本插件状态与待办。

## 一、现状

| 项 | 状态 |
|---|---|
| 源码仓库 | `https://github.com/qcy-good/dsh-compact-turnend`（public，`main`，无 LICENSE 文件；package 标 MIT） |
| 安装态（本机） | `link:C:/Users/Yang/Desktop/DshPlugin/dsh-compact-turnend` → 市场归为 `linked`，看不到自己的「有新版本」徽标 |
| 安装串（对外） | `dsh plugin --profile web add github:qcy-good/dsh-compact-turnend` |
| 仓库 topic | `dsh-plugin`、`deepseek-harness` |
| 市场条目 | `data/plugins/qcy-good__dsh-compact-turnend.yml`（category `usage`），镜像在 `market/` |
| 收录 PR | 原条目 `#22598`（**已合并**，2026-12-19 07:00 +08）；改名 PR `#27939`（**已合并**，2026-12-29 19:54 UTC；`dsh-compact-once` → `dsh-compact-turnend`）；描述更新 PR `#28933`（**已合并**，2027-01-01 16:27 UTC，即 2027-01-02 00:27 +08） |
| repo-age 窗口 | 建仓 2026-12-12 05:40 +08；最早可提 2026-12-13 07:40 +08（26h 缓冲）；本 PR 在 14h 时提，早于窗口 |
| 版本说明 | GitHub Release 跟随 `package.json` 的 `version`；当前 v0.3.1（无运行代码变更：把 v0.3.0 发布后补的 selftest #17 与文档回写收口；tag/Release 已建）；v0.3.0 为 turn-end 首版（0.3 回合末剪枝+摘要、0.4 idle `compactNow`）；v0.2.0 为改名版 |
| 市场可见性 | 新条目 `dsh-compact-turnend` 已随改名 PR `#27939` 生效（旧 URL 301）；条目描述已随 PR `#28933` 更新为 0.3/0.4 口径（上游 YAML 与本地 `market/` 镜像一致）。本机市场 UI 受 China 区域 npm 目录包（`dsh-plugin-catalog`）日更影响，可能滞后约 1 天（见容器 `doc-container/容器坑.md`） |
| npm | 不发布 |

## 二、卖点（写进市场条目的口径）

- 压缩推迟到 turn 结束：0.3 在回合收尾用剪枝+摘要一次事务，0.4 在 idle 时调用官方 `compactNow`；0.3 的 0.2.0 生产实测（635,892 → 171,318；强制 0.1：441,918 → 226,498）仍代表 0.3 路径；
- 守卫生效，不重复压；`dryRun`/`debug` 可观测，失败不影响 Host；
- turn-end 版本实测：0.3.0-rc.5 覆盖 turn-end 压缩/`dryRun`/子代理/中止/手动 `/compact` 守卫，0.4.0-rc.2 覆盖 `pending` → idle `compactNow` + 官方检查点（turn 346）、`dryRun`（turn 348）、冷却跳过（turn 349）、官方回合内自动压缩后 `official=true` 跳过（turn 351）、手动 `/compact` 事件 `turn: null`（turn 353 结束后独立命令）；官方压缩失败后仍仅 selftest；手动压缩运行中在 0.4 正常流程不可达（`runMaintenance` 延后下一回合），由 selftest #17 handler 级覆盖。

## 三、发一版摘要

改 `package.json` 的 `version` → 推 `main` → 建同名 Release（tag `v<version>`，正文写人话）。脚本、40 位 sha、4 KB 上限、24 小时生效延迟都在 `..\doc-container\发版与市场.md` 第 2 节；本插件 `-Release` 只打本地 tag，推送需手动。

## 四、本插件相关文件

| 文件 | 作用 |
|---|---|
| `market/qcy-good__dsh-compact-turnend.yml` | 上游条目副本（与上游一致，不带注释） |
| `../doc-container/market/dsh-compact-turnend.md` | 市场 PR 正文草稿（容器统一存放） |
| `PUBLISHING.md` | 本文件 |
| `icon.svg` / `assets/` | 暂无；市场 tile 用默认，后续可补 GitHub 托管位图 |

## 五、待办

- 原条目 `#22598` 已合并（2026-12-19 07:00 +08）；改名 PR `#27939` 已合并（2026-12-29 19:54 UTC），新条目 `dsh-compact-turnend` 生效、旧条目 301。
- 下次新插件按 `..\doc-container\发版与市场.md` 第 3.0/10.0 节排期：决定上架当天建公开仓，`created_at` 满 26 小时后再提 PR，首轮即绿，不依赖 `regate`。
- 图标/截图可选，补的时候市场 tile 用 `icon:`，必须是 GitHub 托管的 png/jpg/webp，不收 svg。
- turn-end 已发 v0.3.1（v0.3.0 为 turn-end 首版）；市场条目的 `description` 已随 PR `#28933` 合并更新为 0.3/0.4 口径（2027-01-01 16:27 UTC 合并；上游 YAML 与本地镜像一致）；市场目录最长 24 小时生效。

## 六、旧名迁移

- 旧包名 `dsh-compact-once` → 新包名 `dsh-compact-turnend`；市场对 github 安装的旧包没有改名迁移（只能迁移 npm 旧包，且 #22526 尚未合并），旧用户更新后 profile 会同时有新旧两个包。
- 旧用户请 `dsh plugin remove dsh-compact-once`；README、CHANGELOG v0.2.0、v0.2.0 Release 正文、市场改名 PR #27939 正文均已写明。
