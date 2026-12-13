## project-team-pm（DSH 适配）

- 部署技能：`node <pm>/adapters/_install.mjs --host dsh --skill pm`
  → `%USERPROFILE%\.dsh\skills\pm`（junction 到独立仓 skill；slash：`/pm`）
- Worker 新会话只使用短工作包 `.team/dsh-open/<worker>.md`（与 `~/.dsh/sessions/.../PROMPT.md` 同一份）。不要读 UNIVERSAL.md 或 SKILL.md。不要 fork，不要复制父会话转录。本机没有「子会话继承父转录」的命令；不要另造 spawn API。
- Router 回复不要粘贴整份 `status --json`。看 `.team/sponsor-handoff.json` 的 `seq` 和 `.team/handoff/SPONSOR-*.md`。
- **Router 任期：** 能丢掉本会话历史时运行 `team router handoff --host dsh`，只保留 `.team/router-remainder.md`。不要再引用更早的 status JSON、report 和 Worker 聊天。不调用摘要模型。若另开新会话，首条消息是 `.team/dsh-open/router-next.md`，旧 Router 停止。不另造 spawn API。
- 勿再用 `dsh/lab/skills/project-team` 当真相源（见 `docs/dual-source.md`）
