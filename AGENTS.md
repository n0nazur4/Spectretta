<!-- project-team:begin -->
## 项目团队协议（project-team）

本项目用 `.team/` 管理多会话协作。任何会话开工前先读 `.team/BULLETIN.md` 和 `.team/PROTOCOL.md`。

**硬规则：**

1. 管理层不写业务代码；执行者只写任务书写集（`write`）内的文件。
2. 不改 `.team/` 控制面；不改别人的任务；不删公告栏行。
3. 状态、证据、交接只认 `node .team/tools/team.mjs` 和公告栏，不认对话记忆。
4. 先 `claim` 再干活；写集冲突未裁决前不得继续写重叠路径。
5. 需要人工验收的项标 `needsHuman`，`accept` 必须 `--human-ok`，不许自勾完成。
6. 范围/优先级/结构变更走 CR；执行者不得自行扩大写集。
7. 依赖目录若是共享链接（`node_modules`/`.venv`），禁止在任务工作树里安装/升级依赖；改依赖走 CR 或集成者。

**常用：**

```text
node .team/tools/team.mjs status
node .team/tools/team.mjs bulletin
node .team/tools/team.mjs task add --title "..." --module <模块> --write "<glob>" --verify "<命令>"
node .team/tools/team.mjs dispatch --id T-001
node .team/tools/team.mjs claim --id T-001 --token <token>
node .team/tools/team.mjs submit --id T-001 --token <token>
node .team/tools/team.mjs integrate --id T-001
node .team/tools/team.mjs accept --id T-001
```

派子会话时：`subagent` 的 `cwd` 用任务工作树，prompt 用 `.team/local/sessions/T-001.md` 的全文。
在任务工作树里执行时，用会话简报里的**控制面绝对路径**调用 CLI；工作树里的 `.team/tools/team.mjs` 可能落后于控制面。

控制面独立仓：D:/01_Projects/Active/schlenk（见 .team/CONTROL_PLANE.md / docs/control-plane.md）。刷新 CLI 用官方适配部署或从该仓 skill/scripts/team.mjs 复制到 .team/tools/。
<!-- project-team:end -->

<!-- project-team-pm:cursor:begin -->
## project-team-pm（Cursor 适配）

- 控制面：`.team/` + `node .team/tools/team.mjs`（源仓 `D:/01_Projects/Active/schlenk`）
- **分会话**：Manager（根）/ Executor（任务 worktree）/ 可选 Integration — 见 `.team/CURSOR_SESSIONS.md` 与 `adapters/cursor/SESSIONS.md`
- Manager 是 Router。回复不要粘贴整份 `status --json`；看 `.team/sponsor-handoff.json` 的 `seq` 和 `.team/handoff/SPONSOR-*.md`。
- 执行：新 Agent 的首条消息是短工作包 `.team/dsh-open/<worker>.md`（与 Codex、Zcode、DSH、Claude 同一份）。不要读 UNIVERSAL.md 或 SKILL.md。不要 fork，不要复制父会话转录。不要把 `.team/local/sessions/T-00x.md` 全文贴进 prompt。本适配只开已有的 Cursor 窗口（`cursor -n` 工作区），不另造 spawn API。
- **Router 任期：** 能丢掉本会话历史时运行 `team router handoff --host cursor`，只保留 `.team/router-remainder.md`（章程、未完成一行卡、sponsor-handoff 的 seq）。不要再引用更早的 status JSON、report 和 Worker 聊天。不调用摘要模型。若另开新会话，首条消息是 `.team/dsh-open/router-next.md`，旧 Router 停止。
- 决策：`.team/DECISIONS.md`；可选 `node .team/tools/managerd.mjs start --once`
- 规则：`.cursor/rules/project-team.mdc`；技能：`~/.cursor/skills/pm`（`/pm`）→ 仓内 `skill/`
- 开场模板：`.team/cursor-prompts/`（manager / executor / integration）
- 安装：`node <pm>/adapters/_install.mjs --host cursor --repo <仓> [--skill pm]`；全宿主：`npm run install:pm`
<!-- project-team-pm:cursor:end -->


<!-- project-team-pm:generic:begin -->
## project-team-pm（通用 CLI 适配）

- 任意能读 Markdown、跑 Node ≥ 20 的 Agent 可用
- Manager：`.team/MANAGER.md` → `status` / `doctor` / `dispatch`
- 执行者：claim → 写集 → submit；决策进 `DECISIONS.md`
- 安装说明块：`node <pm>/adapters/_install.mjs --host generic --repo <仓>`
- 源仓：`D:/01_Projects/Active/schlenk`
<!-- project-team-pm:generic:end -->


<!-- project-team-pm:dsh:begin -->
## project-team-pm（DSH 适配）

- 部署技能：`node <pm>/adapters/_install.mjs --host dsh --skill pm`
  → `%USERPROFILE%\.dsh\skills\pm`（junction 到独立仓 skill；slash：`/pm`）
- Worker 新会话只使用短工作包 `.team/dsh-open/<worker>.md`（与 `~/.dsh/sessions/.../PROMPT.md` 同一份）。不要读 UNIVERSAL.md 或 SKILL.md。不要 fork，不要复制父会话转录。本机没有「子会话继承父转录」的命令；不要另造 spawn API。
- Router 回复不要粘贴整份 `status --json`。看 `.team/sponsor-handoff.json` 的 `seq` 和 `.team/handoff/SPONSOR-*.md`。
- **Router 任期：** 能丢掉本会话历史时运行 `team router handoff --host dsh`，只保留 `.team/router-remainder.md`。不要再引用更早的 status JSON、report 和 Worker 聊天。不调用摘要模型。若另开新会话，首条消息是 `.team/dsh-open/router-next.md`，旧 Router 停止。不另造 spawn API。
- 勿再用 `dsh/lab/skills/project-team` 当真相源（见 `docs/dual-source.md`）
<!-- project-team-pm:dsh:end -->

