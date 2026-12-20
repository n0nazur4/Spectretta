## project-team-pm（Zcode 适配）

- 控制面：`.team/` + `node .team/tools/team.mjs`（Node ≥ 20；源仓 `project-team-pm`）
- **`/pm` 默认 = Router（长期协调者）**：禁止亲自实现、禁止回灌 diff/日志。intake → decide → modules dispatch 后只收短回写。回复不要粘贴整份 `status --json`；看 `.team/sponsor-handoff.json` 的 `seq` 和 `.team/handoff/SPONSOR-*.md`。不能开窗时明确「请新开 Worker 会话粘贴」
- Worker 不要读 UNIVERSAL.md，也不要读 SKILL.md。不要 fork，也不要复制父会话转录。
- **Zcode 交付：** 把物化的短工作包 `.team/dsh-open/<worker>.md` 作为 Agent 工具的 prompt（新会话 / executeTurn）。已有 `.zcode/agents/pm-worker.md` 时 `subagent_type` 用 `pm-worker`。没有 worker 模型就停，先 `team decide set --zcode-worker`，不要退回 general-purpose，不要继承父模型。不要 forkAssistant，不要 forkStableConversationAtMessage。不要把 `.team/local/sessions` 全文塞进 prompt。
- **Router 任期：** `team router handoff --host zcode`。不调用摘要模型。fork 会复制父记录，删不掉历史。把 `.team/dsh-open/router-next.md` 作为 Agent 工具的 prompt（新会话 / executeTurn）。不要 forkAssistant，不要 forkStableConversationAtMessage。旧 Router 停止。
- 安装：`node <pm>/adapters/_install.mjs --host zcode --repo <仓> [--skill pm]`
  （`--skill pm` → `~/.zcode/skills/pm`；slash：`/pm`）
