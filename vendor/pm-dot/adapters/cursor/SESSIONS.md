# Cursor 分会话方案（project-team-pm）

在 Cursor 里用多 Agent / Composer 聊天窗口对应控制面角色。真相在产品仓 `.team/`，不在对话记忆。

## 角色一览

| 会话 | Cursor 怎么开 | 工作区 / cwd | 只做什么 | 开场材料 |
|---|---|---|---|---|
| **Manager** | 产品仓根目录新 Agent | `ai-pet` 根 | 读 board、拆任务、dispatch、engage、决策、验收；**不写业务代码** | `prompts/manager.md` + `.team/MANAGER.md` |
| **Executor ×N** | 每任务一个新 Agent | **任务 worktree**（若有） | 只改租约内文件并 `ticket report` | 短工作包 `.team/dsh-open/<worker>.md`。不要贴 `.team/local/sessions/T-00x.md` 全文，不要复制父转录 |
| **Integration**（可选） | 单独 Agent | 根或 `*.team-worktrees/integration` | integrate / accept / 冲突 ARB；不改业务 | `prompts/integration.md` |

产品切片工作树（`product-install` 等）可当作「长期执行会话」的 cwd，但仍须经 `task` + `claim` 拿租约，不能绕过 board。

## 推荐拓扑（ai-pet）

```text
[Manager · 根检出]
    ├─ dispatch T-0xx → [Executor · task/T-0xx worktree]
    ├─ dispatch T-0yy → [Executor · task/T-0yy worktree]   ← 写集不重叠可并行
    └─ （可选）[Integration · team/integration]
```

并行前：`team status` 看写集重叠；重叠须先仲裁或串行。

## 与 Cursor 能力的对应

| 控制面动作 | Cursor 操作 |
|---|---|
| Manager 盯板 | Agent @ 根；跑 `node .team/tools/team.mjs status` / `doctor` |
| 派执行者 | `ticket dispatch` 后，新 Agent 的首条消息是 `.team/dsh-open/<worker>.md`。不要把简报全文贴进 prompt，不要复制父会话转录 |
| 记录会话 | `node .team/tools/team.mjs link T-00x --session <Cursor 会话/agent id>` |
| 外包他宿主 | `engage new/out`；本仓仍由 Manager 收 `deliver/accept` |
| 规则常驻 | 产品仓 `.cursor/rules/project-team.mdc`（alwaysApply） |

## 安装

```powershell
node <schlenk>\adapters\_install.mjs --host cursor --repo <projects>\Active\ai-pet --skill
# skill → %USERPROFILE%\.cursor\skills\project-team （junction → project-team-pm/skill）
```

把本目录 `rules/project-team.mdc` 与 `prompts/` 拷进产品仓（见产品 `.team/CURSOR_SESSIONS.md`）。
