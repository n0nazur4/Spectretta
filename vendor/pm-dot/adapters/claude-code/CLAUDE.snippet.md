## project-team-pm（Claude Code 适配）

- 控制面：`.team/` + `node .team/tools/team.mjs`（源仓 `<schlenk>`）
- Manager：不写业务代码；`status` / `doctor` / `dispatch` / `integrate` / `accept`。回复不要粘贴整份 `status --json`；看 `.team/sponsor-handoff.json` 的 `seq` 和 `.team/handoff/SPONSOR-*.md`。
- 执行者：新会话的首条消息是短工作包 `.team/dsh-open/<worker>.md`（与 Cursor、DSH 同一份）。不要读 UNIVERSAL.md 或 SKILL.md。不要 fork，不要复制父会话转录。不要把 `.team/local/sessions/T-00x.md` 全文贴进 prompt。本适配不另造 spawn API。
- **Router 任期：** 能丢掉本会话历史时运行 `team router handoff --host claude`，只保留 `.team/router-remainder.md`。不要再引用更早的 status JSON、report 和 Worker 聊天。不调用摘要模型。若另开新会话，首条消息是 `.team/dsh-open/router-next.md`，旧 Router 停止。
- 决策门：`.team/DECISIONS.md`
- 安装：`node <pm>/adapters/_install.mjs --host claude-code --repo <仓> [--skill pm]`
  （写入本文件；`--skill pm` → `~/.claude/skills/pm`；slash：`/pm`）
