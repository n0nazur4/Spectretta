# 派工选择（routing）

`team ticket dispatch` / `team modules dispatch` / `ticket relaunch` / `ticket reroute` 的**执行模式**与**宿主/模型档**规则。
入口：`src/host-router.mjs`；额度采样：`src/quota-history.mjs`；启动参数：`src/host-launch.mjs`。

## 执行模式（--mode，默认 auto）

`auto` 的顺序固定，不打开可见窗口或终端：

1. **subagent**：`hosts.json` 顶层 `routerHost`（或 `--router-host <id>`）指向的宿主 `nativeSubagent: true`、额度未耗尽、本批已派数 < `parallel`。只建工作树、写 brief JSON 与提示词，不启动进程。
2. **headless**：在配置了 `hosts.<id>.headless` 或 `DEFAULT_HEADLESS` 默认命令的宿主里，沿用下文的打分路由，后台启动；首选失败按排名顺延并记录原因。
3. **manual**：没有可后台宿主时降级人工，`humanNext` 写明原因。

```json
{
  "routerHost": "dsh",
  "hosts": {
    "dsh": { "nativeSubagent": true, "parallel": 2 },
    "codex": { "nativeSubagent": false }
  }
}
```

- `routerHost` 默认空，不自动假设宿主；`nativeSubagent` 默认 `false`；旧 `hosts.json` 自动补默认值。
- 显式 `--host <id>` 只在该宿主内选；`--host auto|generic` 交给路由。
- `reroute` 会排除 `hostHistory` 里用过的宿主，仍按 subagent → headless → manual 顺序。
- `--dry-run` 只计算并返回模式/宿主/理由，不落盘、不建工作树、不启动进程。

## 决策因子

按以下顺序综合打分（不是单看单价）：

1. **能力**：工单标题/目标命中宿主 `tags`，以及模型档 `tags`。
2. **历史成绩**：`.team/host-scores.json` 里「宿主 × 任务类别」的达标率（贝叶斯平滑）。
3. **额度余量**：窗口已用比例 / 余额；耗尽（≥ `windowCutoffPercent` 或低于 `lowBalanceCny`）直接排除。
4. **重置时间**：窗口 `resetAt` / `resetsAt`（ai-pet 用复数、秒）；低余量但很快重置的宿主略加分。
5. **消耗速度**：`quota-history.json` 里最近 6 小时的首尾差，估 runway（还能撑几小时）；撑不到一轮的宿主重罚。历史不足时用快照的 `todayUsage` 估余额 runway（按今日消耗延续，偏保守）。
6. **harness**：上下文是否够、能否跑命令、能否开界面/看图、可靠性。
7. **成本**：按模型单价 × 档位系数粗估；只作扣分项，不压过能力与额度。
8. **并发负载**：本批已派数 / `parallel`，先打散到不同宿主。

全部宿主耗尽时，错误里带最早 `resetAt` 与剩余分钟（`err.retryAt` / `err.retryInMin`），不再盲派。

## 模型档与按模型指定（--model）

每个宿主都可以配 `models` 数组（不配则用宿主 `model` 单档；旧配置自动兼容）。每项字段：

```json
{
  "id": "minimax-m2.5",                      // 必填：该宿主实际接受的模型名
  "label": "MiniMax M2.5",                   // 显示名，也可用于 --model
  "provider": "minimax-plan",                // 额度来源：AI 桌宠快照里的渠道 id（如 minimax-plan、zhipu）
  "tier": "standard",                        // light / standard / deep
  "tags": ["配置"], "context": 200000, "inPrice": 0, "outPrice": 0,
  "effort": "high", "priceFactor": 0.5,
  "args": ["--model", "{model}"],            // 追加到宿主 headless 模板的参数
  "headless": ["profile-host", "--profile", "kimi", "{prompt}"]   // 覆盖整条后台命令
}
```

- 没写的字段沿用宿主默认值（`provider` 用宿主的 `provider`，`context` 用宿主的 `context`，单价用宿主 `model` 的单价）。
- `tier`：按工单难度取最近档（缺档时向 `standard` 回退）；`effort` 填进 headless 模板的 `{effort}`；`priceFactor` 只用于成本比较。
- 不指定 `--model` 时按难度分档在 `models` 里挑；`--tier light|standard|deep` 显式覆盖分档。
- `--model <id>`：显式指定模型（按 `id` 或 `label`，大小写不敏感），**优先于 `--tier`**，并且只在提供该模型的宿主里选。`--host <id> --model <id>` 同时给出时该宿主必须有这个模型，否则报 `BAD_MODEL` 并列出可选模型；没有任何宿主提供时同样报错并列出各宿主的可选模型。
- 宿主默认 `model` 也可被 `--model` 选中，参与分档的只有 `models[]`。
- 派工凭证 `proof.model = { id, label, tier, effort, provider }`；工单记 `assignment.model` 与 `execution.model / modelLabel / modelTier / modelProvider`。`ticket relaunch` 默认沿用记录的模型，`--model <id>` 可换；`ticket reroute` 尽量沿用记录的模型，但额度失败改派优先换宿主。
- 未显式指定时按关键词与写集大小推断（`inferTier`）：版本整合/迁移/发布 → `deep`；文档/清单/核对且写集 ≤3 → `light`；其余 `standard`。

## 额度按模型判断

模型带 `provider`（且与宿主 `provider` / `providers` 不同）时，只看该渠道的快照与 `manualQuota[].model` 指向该模型的手工额度；否则沿用宿主的渠道与手工额度（旧行为不变）。

- 模型渠道耗尽时，`--host auto` 不选这个模型；同宿主的其它模型若渠道有余量仍可被选中。
- 快照带 `modelWindows` / `geminiModelWindows` 时，取该模型自己的用量窗口替代同组渠道窗口。
- `team hosts` 列出每个宿主的全部可选模型及其额度（状态、已用比例、渠道、模型怎么传给 CLI）；`--json` 的 `ranking[].models[]` 与 `team status --json` 的 `hosts[].models[]` 同构。

## 后台 CLI

`hosts.<id>.headless` 模板支持 `{model}`、`{modelLabel}`、`{effort}`、`{tier}`；缺值时对应的 `-m` / `--model` / `model_reasoning_effort` 参数会被清掉，不会传空值。

选中模型传给宿主 CLI 的方式，按优先级：

1. `models[].headless`：整条命令覆盖，用于没有模型参数、靠配置文件或 profile 决定模型的宿主；
2. `models[].args`：追加到宿主模板，插在 `{prompt}` / `-`（含其前面的 `--`）之前；占位符照常替换；
3. 模板里的 `{model}`：按选中模型填入；
4. 都没有：宿主 CLI 不接收模型参数（`team hosts` 标为「CLI 无模型参数」），实际模型由宿主自己的配置决定。

headless 只在同一条 `auto` 链的第 2 步使用；`--mode headless` 或 `--launch` 会强制它。启动前会检查命令是否存在，失败按 `ranking` 顺序换下一个可后台宿主，返回值 `headlessAttempts` 列出每次失败原因。模型维度不改变模式顺序：`--model` 指定时 `routerHost` 没有该模型就跳过 subagent 顺延到提供该模型的后台宿主（`modeSkipped` 记原因）。

### 各宿主 CLI 的模型参数（以本机 `--help` 为准，2026-12 核对）

| 宿主 | 模型参数 | 默认模板 |
| --- | --- | --- |
| Codex | `codex exec -m, --model <MODEL>` | `-m {model}` |
| Cursor | `cursor-agent --model <model>` | `--model {model}` |
| Claude | `claude -p --model <model>` | `--model {model}` |
| Gemini | `gemini -m, --model` | `-m {model}` |
| Zcode | 没有命令行模型参数（只有会话内 `/model [id]`） | 不传模型；要换模型用 `models[].headless` 走别的启动方式，或在 Zcode 里切模型 |
| DSH | `dsh --profile headless` 没有模型参数，模型由 profile 决定 | 不传模型；不同模型用不同 profile 时配 `models[].headless` |
| Qoder | 本机未找到可核对的 headless CLI，未核对 | 不内置默认模板；`hosts.qoder.headless` 由使用者按其 `--help` 配置 |

不支持的宿主不要编造参数；模板里写错的参数会让后台启动失败并顺延到别的宿主。

### subagent 模式下的模型

subagent 返回值带 `subagent.model` / `modelLabel`，提示词里写明模型。Router 所在宿主能否给子智能体单独绑定模型取决于该宿主：本 CLI 不猜测任何宿主的配置格式，Router 按宿主官方方式处理，没有官方方式就沿用 Router 当前会话的模型。这是已知缺口。

Codex 默认模板已改为：

- `--ignore-user-config --ephemeral`：跳过用户 config 与 MCP 启动，减少后台启动噪声与等待；
- `-m {model}` + `model_reasoning_effort="{effort}"`：按档位选模型；
- `-s danger-full-access`：工作树里能写 `.git` 和产物；
- 末尾 `-`：提示词走 stdin，避免 Windows cmd 截断多行。

Codex 后台直接用 `codex exec`，不需要专用窗口。DSH 保持 `{prompt}` 传参（避免 stdin 卡住/弹窗），并带 `--permission-mode danger-full-access`。

## 额度历史

每次路由把 ai-pet 渠道快照按分钟采样进 `.team/quota-history.json`（滚动 7 天）。
样本不足或跨度 <5 分钟时不猜消耗速度，`burn` 为 `null`，评分保持中性。
