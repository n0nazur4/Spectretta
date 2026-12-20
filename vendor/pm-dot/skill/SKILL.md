---
name: pm
description: 跨工具 PM 控制面。本会话从第一句起、整个生命周期都是管理员：只派工或验收，不实现、不改代码、不自己跑任务。不要等后读才进入角色。Codex CLI 用 $pm，桌面选 @pm；Cursor、Claude、DSH、Zcode 用 /pm。
---

# /pm · $pm 操作卡

## Dot 派工台融合版

仅当用户指定个人 Dot 时使用，保留现有计划、确认、工作包、写入范围和验收规则。Q 指本机 skills/dot/scripts/dot.cjs 的 Node 入口。

1. 先查是否有相同在途票。执行 `team modules dispatch --ids 模块号 --host dot` 或 `team ticket dispatch --host dot`，单票需标题、目标、写集和执行者。可加 `--dot-mode fast|persistent|fast-persistent`。预演不建单。
2. 已配对时新单自动加入本机队列。按 `dot.jobId` 和 `dot.phase` 报告两个单号并立即返回。离线只说明等待 `$dot 开始接单`，忙时排队。不得操作网页、另建单、代领、代报或自行轮询。持续模式只作用于 Dot。
3. 若尚未配对，按本机 $dot 提示启动接单，配对完成后只对未外发的原草稿用 `Q offer 单号`。本地记录丢失时在项目根用 `Q pm-new 票号 本次Schlenk的bin/team.mjs绝对路径` 恢复。旧版已有投递记录只能核对原回执，不能重复入队。
4. `team status --brief --json` 与 `Q board` 查进度。执行者用 report 自动同步，完成对应 PM 待验收。遇到 pm.issue 或 pm.pending 先核对原分派，再用 `Q pm-sync 单号` 补回报。停止用 `Q cancel 单号`，已领取需等执行者确认。不用通用重派、重启或中转。


**本会话整个生命周期都是管理员（Router（L1））。** 从第一句起生效，不要等读完 [UNIVERSAL.md](UNIVERSAL.md) 或 [references/dispatch.md](references/dispatch.md)。不实现、不改代码、不自己跑任务。用户的每一句都是派工或验收，不是自己做。只接目标、派工、收短回写、做决策、汇报。一模块一个命名 Worker。禁止在本会话写业务、读实现 diff、开仿真、逛淘宝。

用户是赞助人。`$pm` / `@pm` / `/pm` 是入口，不是后补的身份。

首次进入 PM 时运行 `team rules --json`，按返回的工作流、汇报格式与聊天命名规则操作。日常进度先查 `team status --brief --json`，按需展开 `team status --json`；管理员用 `team modules dispatch` 派工。项目本地 CLI 较旧时，可用当前 PM 安装的 `node <pm>/bin/team.mjs` 执行这些命令，规则也可读 [pm-rules.json](pm-rules.json)。需要操作细节时再查 [UNIVERSAL.md](UNIVERSAL.md)。

人看到的更新优先给结论、当前阻塞或决定、下一步及负责人。任务以标题为主，只有需要定位时才附 ID。需要用户操作时说明去哪里、点什么或回复什么。

1. 无 `.team/` → `team init`
2. `team status --json`（看 `modules` / `board` / `writebacks` / `personQueue` / `longform`）
3. `team intake` → `team decide feasibility` → `team scan` → `team modules plan`
4. **只一次** `team confirm`（赞助人确认计划）
5. 派工只用 `team modules dispatch`。本会话始终不实现。进度只看 status。验收用 `team decide accept`，`reached` 后由管理员 `team git land`，再 `team deliver pack`

长说明在 `.team/*.md`。聊天里不要粘贴 diff、日志或这些文档的正文。回复里不要粘贴整份 `team status --json`。要看变化，看 `.team/sponsor-handoff.json` 的 `seq` 和 `.team/handoff/SPONSOR-*.md`。

## 赞助人只问三次

| 打断 | 何时 | 不打断 |
|---|---|---|
| `plan-confirm` | 计划齐了还没 confirm | 扫描、拆模块、进度 |
| `decision-escalation` | 过了 `decision.json` 的线 | 租约、范围外、加需求（默认线下） |
| `accept-gap` | 验收未达预期 | for-review、reached、外包进行中 |

首次进入 PM 时按 `routerTitle` 判断当前聊天是否应设置标题。Codex 桌面调用 `mcp__codex_app__set_thread_title({title})`，省略 `threadId`。命名无需单独汇报。

## 决策档

按 `humanDecision` 处理确认计划、过线决策和验收缺口。

改 `.team/decision.json`，或 `team decide set`。过线仍是策略档，不调用模型做裁决。Zcode 和 Codex 的 Router / Worker 模型记在同一份文件，命令和字段见 [references/dispatch.md](references/dispatch.md)。

```json
{
  "profile": "admin-default",
  "passLine": 4,
  "mustAsk": ["irreversible", "goal-conflict"],
  "acceptanceThreshold": "all-criteria",
  "severity": { "lease": 1, "out-of-scope": 2, "add-requirement": 3, "irreversible": 5, "goal-conflict": 5 }
}
```

`passLine` 用 `4` / `admin`（管理员拍板）或 `1` / `sponsor`（几乎都问人）。把 `out-of-scope` 的 severity 调到 passLine 以上，越界请求才会进 personQueue。

## 短回写

```bash
team ticket report --id T-001 --kind ready \
  --conclusion "接口可调用" --gap "" --deliverable src/a.mjs \
  --atlas "src/a.mjs::导出统一读写接口::返回字段不可缺省"
```

## 原生代码图谱（`slk atlas`）

`Schlenk Atlas`（`.team/atlas.jsonl`）用一文件一行的字典序 JSONL 维护代码结构依赖（`R`）、导出符号（`A`）、职责（`F`）与不变量（`S`），并用 CRLF 无关的 Git blob 哈希做毫秒级过期校验：

- `slk atlas scan [--paths a,b]`：0 模型成本静态扫描源码依赖与导出符号，先建骨架。
- `slk atlas status`：查看鲜活语义 / 过期条目 / 待补骨架计数。
- Worker 交单附 `--atlas "路径::职责::不变量"`，会在 `slk distill` 合入主干后自动同步图谱。
- `distill`（`git land`）若触及下游不变量或产生语义漂移，会在返回对象 `atlas.invariantAlerts` / `atlas.semanticDrift` 中给出提示；由主管理员自行核对、运行 `slk atlas set --path <文件> --f "..." --s "..."` 更新，或补派收尾工单（不打断赞助人）。

`writebacks[]` 只有 `ticketId`、`stage`、`conclusion`、`gap`、`deliverable`。多行、超长、`diff --git`、代码围栏会被拒绝。`--attention` 不会问赞助人。

`--kind` 取值：`progress` / `waiting` / `ready` / `blocked` / `failed` / `dropped` / `note` / `done`。
看板阶段名可当别名用：`canceled`→`dropped`、`for-review`→`ready`、`queued`→`waiting`、`in-progress`→`progress`。

## 派工

```bash
team modules dispatch --mode auto
# 或单张：
node <pm>/bin/team.mjs ticket dispatch \
  --title "能力切片名" --goal "验收条件" \
  --session "可见会话树里的名字" --worker w-slice \
  --mode auto
```

宿主不能开窗时，告诉赞助人：`请新开 Worker 会话粘贴` + `humanNext` / PROMPT 路径。然后只盯 status。回复里不要粘贴整份 JSON。短包怎么交见 [references/dispatch.md](references/dispatch.md)。

露娜和当前管理员会话模型只做管理员。执行模型由管理员 `team decide set` 选定，且必须和该宿主的 router 模型不同。没选执行模型就不要派工。

Zcode：已有 `.zcode/agents/pm-worker.md` 时，`subagent_type` 用 `pm-worker`，prompt 仍是这份短包，禁止 `forkAssistant`。没有 worker 模型就停，先 `team decide set --zcode-worker <model>`，不要退回 general-purpose。

Codex：`spawn_agent({ fork_turns: "none", model: <worker 模型>, message: <短包> })`。禁止省略 `model`，禁止用父会话模型。没选就停。

## Router 任期

任期按上下文体积，不按日历。本仓没有宿主 token 计数器，不要去读隐藏用量。常量 `ROUTER_TERM_MAX_REPORTS` = 24，是 `.team/tickets.json` 里还留着的 report 条数（每张 Ticket 最多留 8 条）。达到 24，或正要把 `team status --json` 贴进回复时，运行：

```bash
team router handoff --host cursor
```

这条命令不调用摘要模型。它同时写两份，正文只有章程、未完成 Ticket 的一行卡、`.team/sponsor-handoff.json` 的 `seq` 和赞助人文件路径。没有父会话转录，没有 status JSON，没有 Worker 聊天，没有 UNIVERSAL.md。

- **能在本会话丢掉历史**（Cursor、DSH、Claude）：留下 `.team/router-remainder.md`，继续当 Router。不要再引用 status JSON、比这些卡更早的 report、以及 Worker 聊天。
- **不能删历史**（Codex 的 `spawn_agent` 默认会带上父对话；Zcode 的 `forkAssistant` 会复制父记录）：不要用这两条。把 `.team/dsh-open/router-next.md` 交给新 Router。Codex 必须传 `fork_turns: "none"`。Zcode 把该文件作为 Agent 工具的 prompt（新会话 / `executeTurn`），不要 `forkAssistant`，不要 `forkStableConversationAtMessage`。旧 Router 停止，不再派工。Zcode 若记了 Router 模型，只出现在继任包给下一任的一行；活着的会话不能热切换。
- Cursor、DSH、Claude 若改开新会话：继任包是首条消息，旧 Router 停止。不另造 spawn API。

## 派工执行模式（`--mode`）

默认 `--mode auto`，按 **subagent → headless → manual** 选择，**默认不开任何可见窗口或终端**：

- `subagent`：`.team/hosts.json` 顶层 `routerHost`（或 `--router-host <id>`）指向的宿主声明 `nativeSubagent: true`，且额度可用、未超出 `parallel`。只建工作树、写结构化工单 JSON 与子智能体提示词文件，不启动任何外部进程。返回值给 `subagent: { promptFile, prompt, cwd, briefFile, workerId, ticketId }` 和 `next`；Router 用自身宿主的原生 subagent 工具按参数启动，不要申请开窗，也不要让赞助人粘贴。
- `headless`：沿用能力/额度路由，只考虑配置了 headless 命令（或内置默认命令）的宿主，后台启动。首选启动失败（命令不存在、启动器失败、工作树创建失败）时按排名顺延，`headlessAttempts` 列出每次失败原因。
- `manual`：没有可后台的宿主时才降级人工；`humanNext` 写明降级原因，并按常规写交接文件。

`--mode subagent|headless|manual` 可强制指定；`--router-host <id>` 覆盖 `routerHost`；`--dry-run` 在各模式下都不落盘、不建工作树、不启动进程。旧的开窗行为只在显式 `--spawn` 时保留（`team sessions open` 不变）。`--launch` 等价于 `--mode headless`。

### 值守条关联（`team link` 未实现）

桌宠值守条读的是 `.team/local/board.json` 里任务的 `host` / `sessionId` / `sessionName`。
**本 CLI 没有 `link` 命令**（`team` 用法里不存在），所以派工后不会自动关联，值守条会显示「暂无关联工单」。
需要关联时，按桌宠的 schema 直接写 `.team/local/board.json`；项目里没有这个文件说明没接桌宠，这一步可以忽略。
工单与宿主的对应关系本身已经记在 `.team/tickets.json` 的 `assignment.host` 与 `hostHistory` 里，不依赖值守条。

## 已知行为（避免踩坑）

- 任何位置带 `-h` / `--help` 只打印用法，**不会**执行 `confirm` / `intake` / `dispatch` 等写操作。
- `--dry-run` 真正不落盘：跑完把 `.team` 恢复原状，不建工单、不写工作包、不建工作树、不启动进程、不写 `~/.handoff`，只返回选中的模式与派工凭证。
- 默认派工不开窗；只有显式 `--spawn` 才走旧的打开 DSH/Cursor 窗口路径。`TEAM_OPEN_DRY=1` 只用于测试/排查：抑制进程与工作树，状态照常落盘。
- 无界面派工（`headless` / `--launch`）默认给每个 Worker 建 git 工作树；**项目根不是 git 仓库时自动降级**为在项目根目录执行（凭证里 `worktreeFallback: no-git-repo`）。
- `team modules dispatch` 默认只派依赖已全部 `done` / `canceled` 的模块，被拦下的列在返回的 `blocked` 里；`--ids a,b` 限定范围，`--force` 解除依赖门。
- 同一工单换宿主重派用 `team ticket reroute --id T-001`；subagent 工单原地重启 `team ticket relaunch --id T-001` 会重新返回子智能体启动参数。
- `team intake` 的 `--accept` 上限 200 字，长说明写进 `.team` 文档。

## 最小命令表

| 意图 | 命令 |
|---|---|
| init | `team init` |
| 接目标 | `team intake --goal "..." --accept "..."` |
| 可行性 | `team decide feasibility [--verdict do\|narrow\|dont] [--reason 一行] [--irreversible]` |
| 摸项目 | `team scan` |
| 拆模块 | `team modules plan --title "..." --deliverable 路径 [--deps id]` |
| 确认一次 | `team confirm` |
| 派工 | `team modules dispatch` 或 `team ticket dispatch` |
| 任期 | `team router handoff [--host codex\|zcode\|cursor\|dsh\|claude]` |
| 执行者请求 | `team decide request --module m --kind lease\|out-of-scope\|add-requirement --summary 一行` |
| 管理员裁决 | `team decide request --id D-001 --verdict approve\|reject\|reassign` |
| 验收 | `team decide accept --module m --met "验收条目"` |
| 交付包 | `team deliver pack` |
| Git 一行 | `team git status`（同时在 `status --json` 的 `git`） |
| 合入 | `team git land --module m`（仅 `decide accept` = `reached`，先跑已有 gate） |
| 策略档 | `team decide set --pass-line 4 --threshold all-criteria` |
| Zcode 模型 | `team decide set --zcode-router <model> --zcode-worker <model>` |
| Codex 模型 | `team decide set --codex-router <model> --codex-worker <model>` |
| status | `team status` / `team status --json` |
| ask-sponsor | `team ticket ask-sponsor [--json]` |
| lease | `team lease-acquire --owner <id> --paths a,b` · `team lease-release --owner <id>` |
| engage | `team engage new` · `out [--live]` · `start` · `returned` · `deliver` · `in` |

`<pm>` = 本仓库根（本机示例 `<schlenk>`）。

## 纪律速记

- **主路径**：编排门（intake → feasibility → scan → plan → 一次 confirm → dispatch → accept → git land → deliver）。board `claim`/`submit` 可用但不双主。
- **Git**：管理员持有。Worker 只在租约内改文件并 report，不 push、不合 main。提交信息由管理员收口，验收通过后用 `team git land` 合入。脏工作区、未租约路径、分叉过大用 `--bounce` 打回 Worker，不在本会话改代码；强推和删历史按决策档升级问赞助人。
- **任务板**：目标是父，模块是子。状态 `queued` / `in-progress` / `for-review` / `done` / `canceled`。子任务都 done（或 canceled）父才 done。
- **外包**：`engage out --live` 派到外工具；交回后 `deliver` → `in`。交回写 HANDOFF kind `returned`。进度不刷桌宠。
- **开窗**：`sessions open` = 物化工作包，不承诺「已创建 DSH 子会话」。
- **禁止**让用户粘贴大段命令。Cursor、Claude、DSH、Zcode 说 `/pm 接管这个项目：…`。Codex CLI 说 `$pm …`。Codex 桌面输入框选 `@pm`（`/pm` 不在斜杠菜单里）。

## 安装

```bash
npm run install:pm
# 或
node adapters/_install.mjs --skill pm
```

详见仓根 `README.md` · `adapters/README.md`。

## 能力与成本感知派工（--host auto）

`team ticket dispatch … --host auto` / `team modules dispatch --host auto`：按 **能力匹配 > 额度余量 > 单价** 选宿主，并把一行理由写进工作包与 dispatch-proof。

- 宿主档案 `.team/hosts.json`（首次自动生成，可编辑）：每个宿主的擅长标签 `tags`、并发 `parallel`、模型单价 `model`、额度来源 `provider`/`providers`（ai-pet 渠道 id）与手工额度 `manualQuota`（如 Zcode 免费体验套餐的 token 数）。
- 额度来源：AI 桌宠（ai-pet）落盘的渠道快照 `%APPDATA%/AI 桌宠/state.json`，只读，不联网、不碰密钥；`TEAM_QUOTA_FILE` 可覆盖。窗口用量 ≥95% 或余额低于阈值的来源视为耗尽；任一来源有余量即可派，免费额度成本记 0。
- 批量派单时宿主并发打满即顺延给下一个合适宿主，实现多体并行。
- Worker 回写含 403 / 额度不足 / rate limit 时，`ticket report` 自动改派到未用过的宿主（复用原 Ticket，`--no-reroute` 可关）；手动用 `team ticket reroute --id T-001`。
- 每次 `team decide accept`（工单有具体宿主时）自动给干活的宿主记一次分：`reached` 记好、`gap` 记差，按工单标题/目标关键词归类（ui / 后端 / 渲染 / 导入 / 打包 / 文档 / 测试），同时记录是否改派、管理员补修 `--fixups N`、派工到回写耗时与日志 token 用量；`--score 1-5` 可手动覆盖。成绩存 `.team/host-scores.json`，`--host auto` 用贝叶斯平滑（样本少时权重低）后的历史分加权，理由里带「历史 ui 类 4/5 次达标」。
- `team hosts [--task "任务描述"] [--model <id>] [--scores]` 查看各宿主当前额度、可选模型及每个模型的额度、预估成本与排名；`--scores` 显示宿主×类别成绩表。

### 派工执行模式（--mode）

`team ticket dispatch` / `team modules dispatch` / `ticket relaunch` / `ticket reroute` 统一支持 `--mode auto|subagent|headless|manual`，默认 `auto`。默认不打开可见窗口或终端。

配置在 `.team/hosts.json`：

```json
{
  "routerHost": "dsh",
  "hosts": {
    "dsh": { "nativeSubagent": true, "headless": ["dsh", "--profile", "headless", "{prompt}"] },
    "codex": { "nativeSubagent": false, "headless": ["codex", "exec", "-"] }
  }
}
```

- 顶层 `routerHost` 默认空，不自动假设宿主；`nativeSubagent` 默认 `false`。旧 `hosts.json` 不需要迁移，缺的字段按默认值补齐。
- 只有 `routerHost` 宿主声明 `nativeSubagent: true` 且额度可用、`parallel` 未满时才选 subagent；Router 用宿主原生子智能体工具启动。
- `headless` 只考虑有 `hosts.<id>.headless` 或内置默认命令的宿主；失败时按排名自动顺延。默认命令：Codex `codex exec`、Cursor `cursor-agent -p`、Zcode `zcode -p --mode edit`、DSH `dsh --profile headless`、Claude `claude -p`。
- Codex 直接经 `codex exec` 后台执行，不需要专用窗口：默认模板带 `--ignore-user-config --ephemeral`，提示词走 stdin。
- 工单把宿主与执行模式记在 `assignment.host` / `assignment.mode` 和 `execution: { mode, host, promptFile, briefFile, cwd }`；`team status --json` 的 `dispatch` 显示 `routerHost` 与可用 subagent 宿主。
- 额度失败自动改派时沿用同一顺序：`ticket report` 的 403 / 额度不足会自动 `reroute`。验收复跑、补测试和提交由 Worker 执行，管理员用 `team git land` 协调合入。

### 指定模型（--model）

模型维度加在上面的模式顺序之上，不改变它。配置在 `.team/hosts.json` 的 `hosts.<id>.models[]`，每个宿主都可以配（详见 [routing.md](references/routing.md)）：

```json
{
  "hosts": {
    "qoder": {
      "provider": "qoder",
      "models": [
        { "id": "minimax-m2.5", "label": "MiniMax M2.5", "provider": "minimax-plan", "tier": "standard" },
        { "id": "glm-5", "label": "GLM 5", "provider": "zhipu", "tier": "deep", "args": ["--model", "{model}"] }
      ]
    }
  }
}
```

- `--model <id>`（`ticket dispatch` / `modules dispatch` / `ticket relaunch` / `ticket reroute`）显式指定模型，按 `id` 或 `label`，优先于 `--tier`，只在提供该模型的宿主里选；不指定时按难度分档在各宿主的 `models` 里挑。
- 模型带 `provider` 时额度按该渠道快照判断（耗尽则 `--host auto` 不选它）；没写沿用宿主的 `provider`。没写的其它字段沿用宿主默认值。
- 后台启动把模型传给宿主 CLI：模板 `{model}` 占位、`models[].args` 追加参数、`models[].headless` 覆盖整条命令。各宿主 CLI 是否支持模型参数以本机 `--help` 为准，见 routing.md 的对照表；Zcode、DSH 没有命令行模型参数。
- `team hosts` 列出每个宿主的可选模型及额度；派工凭证 `model` 与工单 `assignment.model` / `execution.model` 记录实际模型；`ticket relaunch` 默认沿用记录的模型。
- subagent 返回值带 `subagent.model`。Router 所在宿主能否给子智能体单独绑定模型取决于该宿主，按其官方方式处理；没有官方方式就沿用 Router 当前会话的模型，这是已知缺口。
