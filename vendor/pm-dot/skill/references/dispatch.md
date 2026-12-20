# 派单与会话（dispatch）

> 本文件不改变角色：管理员会话不实现、不改代码、不自己跑任务。执行模型仍须另选，不能用本会话模型自己做。subagent、补测试、提交都派给 Worker。
> 主路径（`--mode auto`）：管理层在一个 turn 里开多个 `subagent`，每个 `cwd` 指向自己的任务工作树；`team ticket dispatch` 写出一份短工作包，父会话把这份文件交给新的独占 Worker 会话。
> 兜底：用户亲自接手时用 `handoff` + 顶层会话。
> 不要把简报全文放进 `subagent(prompt=...)`。不要 fork，不要复制父会话转录。

## 1. 派单前检查

- 章程已 `team confirm`。
- 写集没有和活跃租约重叠。
- 验收写在 `--goal` 或 `.team/CHARTER.md`。Worker 不会再读技能契约。

## 2. 派单命令

```bash
team ticket dispatch --title "任务" --goal "验收条件" --session "会话名" --worker w-slice --host cursor
```

产物是短工作包，不是父转录，也不是整份简报：

- `.team/dsh-open/<worker>.md`
- `~/.dsh/sessions/<workspaceKey>/project-team/<id>/PROMPT.md`（同一份正文）
- `.team/handoff/TICKET-*.md` 只写路径和一行 takeover，不嵌工作包正文

```bash
node <pm>/bin/team.mjs ticket dispatch \
  --title "切片名" --goal "验收条件" --session "会话名" \
  --mode auto
# 或批量
node <pm>/bin/team.mjs modules dispatch --mode auto
```

默认 `--mode auto`，按 `subagent → headless → manual` 选择，**默认不开可见窗口或终端**。
产物：Ticket + 命名 Worker、`.team/dsh-open/<worker>.md` 工作包、`.team/dsh-open/worker-*.json` 结构化工单；headless/subagent 还会建工作树与 `.team/runs/` 提示词。

- `--mode subagent`：仅当 `hosts.json` 的 `routerHost` 宿主声明 `nativeSubagent: true`。只建工作树 + brief JSON + 提示词文件，不启动外部进程；Router 用原生 subagent 工具按返回的 `subagent.promptFile` / `cwd` 启动。
- `--mode headless`：后台 CLI，默认模板见 `src/host-launch.mjs` 的 `DEFAULT_HEADLESS`；首选启动失败按排名顺延。
- `--mode manual`：没有可后台宿主才降级人工，`humanNext` 写降级原因。
- `--dry-run`：不落盘、不建工作树、不启动进程，只返回模式与凭证。
- `--spawn`：显式保留旧的打开 DSH/Cursor 窗口路径；`team sessions open` 行为不变。

## 3. 交给 Worker（独占上下文）

父会话不要把 `.team/local/sessions/` 或任务书全文放进子会话 prompt。
Worker 只打开上面那份短工作包。包里写明：不要读 `UNIVERSAL.md` 或 `SKILL.md`。

| 宿主 | 怎么交这份短包 |
|---|---|
| Codex | 本仓不调用 `spawn_agent`。生成时必须 `spawn_agent({ fork_turns: "none", model: "<worker 模型>", message: "<该文件正文>" })`。禁止省略 `model`，禁止用父会话模型。没选执行模型就停。`reasoning_effort` 仅在管理员写了 thought 时带上。 |
| Zcode | 把该文件作为 Agent 工具的 prompt（新会话 / `executeTurn`）。不要 `forkAssistant`，不要 `forkStableConversationAtMessage`。 |
| Cursor / DSH / Claude | 新会话的首条消息就是同一份短包。Cursor、DSH 只按已有方式开窗口。不另造 spawn API。 |
| 不能开窗 | 按 `humanNext` 请新开 Worker 会话，粘贴该文件路径。 |

subagent 模式返回值：

```json
{
  "mode": "subagent",
  "subagent": {
    "promptFile": "<repo>/.team/runs/<worker>.subagent.md",
    "prompt": "（完整提示词）",
    "cwd": "<repo>.wt/<worker>",
    "briefFile": "<repo>/.team/dsh-open/worker-xxxx.json",
    "workerId": "w-xxx",
    "ticketId": "T-001"
  },
  "next": "用宿主原生 subagent 工具启动：cwd=…，prompt 读取 …"
}
```

在同一 assistant 消息里发多个 `subagent` 时，`cwd` 用各自返回值，`prompt` 用 `subagent.prompt`（或读 `subagent.promptFile`）。

规则：

- `cwd` 必须是任务工作树；否则子会话会改主检出。
- prompt 里已有 brief JSON 路径、写集、回写命令；不要扩范围、不要再开子会话。
- 写集重叠的任务不要同时发；`parallel` 与全局并发上限仍要留余量。
- 不要用 `workflow` 跑实现（不传 `cwd`）；`workflow` 只适合审计/调研/批量读。

## 4. Worker 回写

```bash
team ticket report --id T-001 --kind ready --conclusion "一行" --gap "" --deliverable 路径
```

禁止把实现过程、长日志、代码 diff 回写给 Router。

## 5. Router 盯板

- 可以跑 `team status --json`。回复里不要粘贴整份 JSON。
- 要看变化，看 `.team/sponsor-handoff.json` 的 `seq` 和 `.team/handoff/SPONSOR-*.md`。
- 不要读 Worker 聊天记录。

## 6. 反模式

- 把简报全文放进子会话 prompt，或把 `.team/local/sessions/T-00x.md` 全文塞进去。
- Codex `spawn_agent` 不写 `fork_turns`（缺省是 `all`），或省略 `model`、用父会话模型当执行模型。
- 没选执行模型仍派工，或退回 general-purpose 继承父模型。
- 把同一宿主的 Router 模型和 Worker 模型写成同一个字符串。
- Zcode 走 `forkAssistant` 或 `forkStableConversationAtMessage`。
- Worker 去读 `UNIVERSAL.md` / `SKILL.md`，或复制父会话转录。
- Router 把 `status --json` 全文贴进回复。

## 7. Zcode 模型（管理员）

一条命令写进 `.team/decision.json` 的 `zcode.router` / `zcode.worker`。字段只有 `model`，可选 `thoughtLevel`。模型字符串原样保存，不要拆成 `providerId` 和 `modelId`。`model` 不能是 `inherit`、`main`、`sonnet`、`opus`、`haiku`。

```bash
team decide set --zcode-router "<model>" --zcode-router-thought <level> --zcode-worker "<model>" --zcode-worker-thought <level>
team decide set --clear-zcode-worker
team decide set --clear-zcode-router
```

写下 Worker 的 `model` 时，目标仓生成 `.zcode/agents/pm-worker.md`。frontmatter 含 `model`；有 `thoughtLevel` 才写上。清掉 Worker 模型时删掉这个文件。

Agent 工具只有 `description`、`prompt`、`subagent_type`（缺省 general-purpose）、`run_in_background`，单次调用传不了 model。有 `pm-worker.md` 时，`subagent_type` 用 `pm-worker`，prompt 仍是 `.team/dsh-open/<worker>.md`，禁止 `forkAssistant`。没有 worker 模型就停，先让管理员选执行模型。不要退回 general-purpose，不要继承父会话模型。

Router 与 Worker 的 `model` 不能是同一个字符串。Router 的 `model` 只记录。活着的父会话切不了模型。`team router handoff --host zcode` 把该模型写进给下一任的一行，不要热切换。PM 继续用 Agent 工具，不改成工作流。

## 8. Codex 模型（管理员）

同一份 `.team/decision.json` 的 `codex.router` / `codex.worker`。字段是 `model`，可选 `reasoning_effort`（命令上的 thought）。字符串原样保存，不要拆成 `providerId` 和 `modelId`。`model` 不能是 `inherit`、`main`、`sonnet`、`opus`、`haiku`。Router 与 Worker 不能是同一个字符串。不另写配置文件。

```bash
team decide set --codex-router "<model>" --codex-router-thought <level> --codex-worker "<model>" --codex-worker-thought <level>
team decide set --clear-codex-worker
team decide set --clear-codex-router
```

露娜和当前管理员会话模型只做管理员。派工停住，直到管理员写了 worker 模型。然后：

```text
spawn_agent({ fork_turns: "none", model: "<worker model>", message: "<短包正文>" })
```

有 thought 时再加 `reasoning_effort`。禁止省略 `model`。证明里的 `message` 是 `short-pack`，指 `.team/dsh-open/<worker>.md` 的现有正文。Router 模型只在 `team router handoff --host codex` 给下一任的一行，不要热切换。

## 7. 派单后管理层做什么

- `status` / `bulletin` 看进度。
- 子会话回报后：`integrate` → `accept`，或 `reject` + `send_message`。
- 不要替子会话改代码；不要绕过 `submit` 自己提交。
- 记录证据与下一步；公告栏是唯一交接。

## 8. 反模式

- 所有子会话 `cwd` 都是主仓库。
- 一个任务开两个子会话（租约会拦，但别试）。
- 子会话改 `.team/` 或提交任务书。
- 用对话汇报代替 `submit`。
- 子会话失败了不 release，直接重开导致双租约。

## 能力与成本感知派工（--host auto）

`team ticket dispatch … --host auto` / `team modules dispatch --host auto`：按 **能力匹配 > 额度余量 > 单价** 选宿主，并把一行理由写进工作包与 dispatch-proof。

- 宿主档案 `.team/hosts.json`（首次自动生成，可编辑）：每个宿主的擅长标签 `tags`、并发 `parallel`、模型单价 `model`、额度来源 `provider`/`providers`（ai-pet 渠道 id）与手工额度 `manualQuota`（如 Zcode 免费体验套餐的 token 数）。
- 额度来源：AI 桌宠（ai-pet）落盘的渠道快照 `%APPDATA%/AI 桌宠/state.json`，只读，不联网、不碰密钥；`TEAM_QUOTA_FILE` 可覆盖。窗口用量 ≥95% 或余额低于阈值的来源视为耗尽；任一来源有余量即可派，免费额度成本记 0。
- 批量派单时宿主并发打满即顺延给下一个合适宿主，实现多体并行。
- Worker 回写含 403 / 额度不足 / rate limit 时，`ticket report` 自动改派到未用过的宿主（复用原 Ticket，`--no-reroute` 可关）；手动用 `team ticket reroute --id T-001`。
- `team hosts [--task "任务描述"]` 查看各宿主当前额度、预估成本与排名。

### 派工执行模式（--mode）

所有派工入口（`ticket dispatch`、`modules dispatch`、`ticket relaunch`、`ticket reroute`）统一支持 `--mode auto|subagent|headless|manual`，默认 `auto`。

1. **subagent**：`hosts.json` 顶层 `routerHost`（或 `--router-host <id>`）指向的宿主声明 `nativeSubagent: true`，额度可用、未超出 `parallel`。只建工作树、写 brief JSON 与提示词文件；不启动进程、不写“请新开 Worker 会话粘贴”交接。
2. **headless**：沿用现有能力/额度路由，只考虑配置了 `hosts.<id>.headless` 或 `DEFAULT_HEADLESS` 默认命令的宿主，后台启动。命令不存在、启动器失败、工作树创建失败时按排名顺延，`headlessAttempts` 返回每次失败原因。
3. **manual**：没有可后台宿主时才提示人工新开会话；`humanNext` 写明降级原因。

```json
{
  "routerHost": "dsh",
  "hosts": {
    "dsh": { "nativeSubagent": true, "headless": ["dsh", "--profile", "headless", "{prompt}"] },
    "codex": { "nativeSubagent": false, "headless": ["codex", "exec", "--ignore-user-config", "--ephemeral", "-C", "{cwd}", "-"] }
  }
}
```

- `routerHost` 默认空，不自动假设宿主；`nativeSubagent` 默认 `false`。旧 `hosts.json` 缺字段时按默认值补齐。
- Codex 走 `codex exec` 后台执行，不需要专用窗口；提示词走 stdin 避免 Windows cmd 截断。
- 工单记录 `assignment.host` / `assignment.mode` 与 `execution`；`team status --json` 的 `dispatch` 字段给出 `routerHost` 与 `nativeSubagentHosts`。
- `relaunch` 对 subagent 工单重新返回 `subagent` 启动参数；`reroute`（额度失败自动改派）沿用同一选择顺序并排除用过的宿主。
- `--dry-run` 在所有模式下都不落盘、不建工作树、不启动进程；只有显式 `--spawn` 才走旧开窗路径。
