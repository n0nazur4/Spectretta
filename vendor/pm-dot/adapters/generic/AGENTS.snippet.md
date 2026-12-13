## project-team-pm（通用 CLI 适配）

- 任意能读 Markdown、跑 Node ≥ 20 的 Agent 可用
- Manager：`.team/MANAGER.md` → `status` / `doctor` / `dispatch`
- 执行者：claim → 写集 → submit；决策进 `DECISIONS.md`
- 安装说明块：`node <pm>/adapters/_install.mjs --host generic --repo <仓>`
- 源仓：`<schlenk>`
