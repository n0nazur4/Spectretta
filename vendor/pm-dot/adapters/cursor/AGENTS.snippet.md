## project-team-pm（Cursor 适配）

- 控制面：`.team/` + 入口 `node .team/tools/team.mjs`。若产品仓仍保留 legacy 看板 CLI，先跑 `slk project-upgrade --repo <仓>`（桥接 PM `rules`/`ticket`… 与 legacy `task`/`bulletin`…；`status` 用 `--pm` 或 `--local`）。**禁止**用 Schlenk `skill/scripts` 覆盖 `team.legacy.mjs`。
- **分会话**：Manager（根）/ Executor（任务 worktree）/ 可选 Integration — 见 `.team/CURSOR_SESSIONS.md` 与 `adapters/cursor/SESSIONS.md`
- Manager 是 Router。回复不要粘贴整份 `status --json`；看 `.team/sponsor-handoff.json` 的 `seq` 和 `.team/handoff/SPONSOR-*.md`。
- 执行：新 Agent 的首条消息是短工作包 `.team/dsh-open/<worker>.md`（与 Codex、Zcode、DSH、Claude 同一份）。不要读 UNIVERSAL.md 或 SKILL.md。不要 fork，不要复制父会话转录。不要把 `.team/local/sessions/T-00x.md` 全文贴进 prompt。本适配只开已有的 Cursor 窗口（`cursor -n` 工作区），不另造 spawn API。
- **Router 任期：** 能丢掉本会话历史时运行 `team router handoff --host cursor`，只保留 `.team/router-remainder.md`（章程、未完成一行卡、sponsor-handoff 的 seq）。不要再引用更早的 status JSON、report 和 Worker 聊天。不调用摘要模型。若另开新会话，首条消息是 `.team/dsh-open/router-next.md`，旧 Router 停止。
- 决策：`.team/DECISIONS.md`；可选 `node .team/tools/managerd.mjs start --once`
- 规则：`.cursor/rules/project-team.mdc`；技能：`~/.cursor/skills/pm`（`/pm`）→ 仓内 `skill/`
- 开场模板：`.team/cursor-prompts/`（manager / executor / integration）
- 安装：`node <pm>/adapters/_install.mjs --host cursor --repo <仓> [--skill pm]`；已有双 CLI：`--upgrade --repo <仓>`；全宿主：`npm run install:pm`
