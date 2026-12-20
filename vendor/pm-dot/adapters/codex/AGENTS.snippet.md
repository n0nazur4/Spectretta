## project-team-pm（Codex）

- **Router（`$pm`，桌面输入框选 `@pm`）开工读一次** `<schlenk>/skill/UNIVERSAL.md` 和同目录的 `SKILL.md`。`/pm` 不是本应用的斜杠命令。进入后默认是长期协调者：禁止亲自写业务、读实现 diff、开仿真、逛淘宝。走 intake → decide feasibility → scan → modules plan → 一次 confirm → modules dispatch。Worker 只回写一行短卡；赞助人只在确认计划、决策过线、验收未达预期时被问。
- **Worker 不要读 UNIVERSAL.md，也不要读 SKILL.md。** 只使用物化的短工作包 `.team/dsh-open/<worker>.md`。不要 fork，也不要复制父会话转录。
- **Codex 交付：** 本仓不调用 `spawn_agent`。若要生成 spawn，必须是 `spawn_agent({ fork_turns: "none", model: <管理员选定的 worker 模型>, message: <该工作包正文> })`（缺省 `all` 会把父对话整段带上，不要用 `all`）。禁止省略 model，禁止用父会话模型。没选执行模型就停，先 `team decide set --codex-worker`。不能开窗时请新开 Worker 会话粘贴该文件。
- **Router 任期：** 按 `.team/tickets.json` 里还留着的 report 条数（24），或正要粘贴 `team status --json` 时，运行 `team router handoff --host codex`。不调用摘要模型。Codex 删不掉本会话历史。把 `.team/dsh-open/router-next.md` 交给新 Router，必须传 `fork_turns: "none"`（不要用 `all`）。旧 Router 停止，不再派工。`.team/router-remainder.md` 只在宿主真能丢掉历史时留下。
- 回复里不要粘贴整份 `team status --json`。要看变化，看 `.team/sponsor-handoff.json` 的 `seq` 和 `.team/handoff/SPONSOR-*.md`。每个会话只当 Router 或被指派的 Worker。Worker 用 `team ticket report` 上报，需赞助人拍板时附 `--attention`，由 Router 用 `team ticket ask-sponsor` 汇总。
- 写文件前用 `team lease-acquire` 取得覆盖写集的租约，接外包时核验已有 engage 租约。缺租约、已过期或有冲突就停写。Ticket、租约和 engage 状态统一从保存 `.team/` 的仓根通过 `team` CLI 更新。接手旧任务先在目标仓根运行 `team status --json`，核对 `repo.root`、现有 Ticket、Worker 和交付证据。
