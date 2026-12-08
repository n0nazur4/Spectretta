# Cursor 分会话说明（Spectretta）

本仓用 Schlenk（`.team/` + `team`/`schlenk` CLI）做多会话协作。控制面源见 [control-plane.md](control-plane.md)。

状态只认 `node .team/tools/team.mjs`（或控制面绝对路径）和 [`.team/BULLETIN.md`](../.team/BULLETIN.md)，不认对话记忆。协议见 [`.team/PROTOCOL.md`](../.team/PROTOCOL.md)。

## 角色与工作目录

| 角色 | 工作目录 | 职责 | 约束 |
|---|---|---|---|
| **Manager** | 仓库根 `D:\01_Projects\Active\Spectretta`（含 `.team/`） | 读板、拆任务、`dispatch`、决策、协调验收。开场用 [`.team/cursor-prompts/manager.md`](../.team/cursor-prompts/manager.md) | 不写业务代码（`src/**`、脚本业务逻辑、`dist`） |
| **Executor** | 每任务一个工作树（例如 `.flasks/Spectretta/w-…`），分支 `team/w-…` | `claim` → 只改任务写集 → 小步提交 → `submit`。首条消息用 `.team/dsh-open/<worker>.md` 工作包 | 不改 `.team/`；不开子会话；不扩大写集；任务树里不 `npm install` |
| **Integration**（可选） | 仓根或独立集成工作树 | 任务为「待验收」且证据齐全后跑 `integrate` / `accept`。开场用 [`.team/cursor-prompts/integration.md`](../.team/cursor-prompts/integration.md) | 不改功能代码；不绕过门禁；冲突不手改，等 Manager 裁决 |

执行会话里的 team 命令用控制面绝对路径 `node D:\01_Projects\Active\schlenk\bin\team.mjs`。工作树里的 `.team/tools/team.mjs` 是基线副本，可能过期。
