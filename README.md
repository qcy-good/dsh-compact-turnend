# dsh-compact-turnend

把压缩推迟到 DSH turn 结束：0.3.x 在 turn 收尾时一次事务完成剪枝+摘要；0.4.x 在 agent idle 后调用官方 `compactNow`。

## 行为

### 0.3.x

- 监听 `agent/turn-stopping`，此时回合仍打开，满足 `compactRegion` 的要求；
- 先 `pruneSession`，再按官方口径计算保留尾巴，`proposeRange` 选旧范围，`compactRegion` 摘要；
- 保留公式：`retainTokens = retainRatio × (contextWindow − reservedCompletionTokens)`；
- 边界被拒时递减 `endIdx` 重试，不留下半截压缩。

### 0.4.x

- `agent/turn-stopping` 只记录 pending；
- `agent/status === 'idle'` 后调用官方 `compactNow`；
- 官方选范围、检查点替换、引用近期对话；插件不剪枝、不选范围；
- 配置含 `retainTail` / `quoteTokens` 时自动选择 0.4 路径，也可用 `compat` 强制。

### 两版共同

- 本回合已有官方压缩尝试（成功或失败）时跳过；
- 中止/出错的回合不补压；
- 子代理跳过；每 session 有进行中压缩、每回合一次和冷却守卫；
- 手动 `/compact`（`turn === null`）不记作官方尝试，但正在运行时本回合跳过；
- `dryRun` 只记录，`debug` 写 `~/.dsh/dsh-compact-turnend.log`。

## 阈值

- 插件默认 `triggerRatio: 0.6`，官方 0.3 默认 0.8、0.4 默认 0.9；
- 插件只在回合末判断；若回合中途压力已越过官方阈值，官方会先压缩，插件按守卫跳过。要更彻底地推迟，需要调高官方 `compaction-basic.thresholdRatio`。

## 配置

| key | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `triggerRatio` | `0.6` | 压力比例，0.1–0.95 |
| `retainRatio` | `null` | 0.3 专用；`null` 用 live compaction 配置 |
| `retainTokens` | `null` | 0.3 专用；绝对保留量 |
| `minTotalTokens` | `100000` | 低于此值不压 |
| `cooldownMs` | `60000` | 同一 session 两次尝试的最小间隔 |
| `dryRun` | `false` | 只计算并记录，不剪枝、不摘要 |
| `debug` | `false` | 决策写入 `~/.dsh/dsh-compact-turnend.log` |
| `compat` | `auto` | `auto` / `0.3` / `0.4`；强制值仅调试/验证 |

## 安全边界

- 所有失败只记录日志，不向 Host 抛错；
- 0.3 的 `agent/turn-stopping` 会阻塞 turn 关闭；0.4 的 idle `compactNow` 会阻塞下一回合入场——等待从“任务中途”挪到“任务收尾/下一次入场”，不是消除压缩耗时；
- 98 秒延时的根因是摘要沿用路由的 `reasoningEffort`，本插件不解决；
- 0.4 路径按官方 `compactNow` API 实现，已在 0.4.0-rc.2 实测通过（turn 346/348/349/351，含 `dryRun`、冷却跳过、官方自动压缩后 `official=true` 跳过，以及 turn 353 结束后手动 `/compact` 的 `turn: null` 事件）；
- 官方压缩失败若没有 `compaction/end`，压缩锁可能保持，需要查看日志并人工/会话恢复。

## 安装

```text
dsh plugin add github:qcy-good/dsh-compact-turnend
```

或作为 profile bundle 用本地路径 / `link:` 安装后在 `cordis.patch.yml` 里启用。

## 从 dsh-compact-once 迁移

本插件全量改名自 `dsh-compact-once`。旧包在 `agent/pre-step` 工作，新插件在 turn end 工作；同时保留两者会让旧包 pre-step 继续触发，请卸载旧包：

```text
dsh plugin remove dsh-compact-once
```

全新安装用上面的 `dsh plugin add github:qcy-good/dsh-compact-turnend`。
