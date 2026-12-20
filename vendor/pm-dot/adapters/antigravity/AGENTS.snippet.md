## Schlenk / PM 控制面（Antigravity）

- 管理员规范：`<schlenk>/skill/UNIVERSAL.md`
- 状态摘要：`node <schlenk>/bin/schlenk.mjs status --brief --json`
- 原生子智能体派工：在 `.team/hosts.json` 将 `routerHost` 设为 `"antigravity"` 并开启 `hosts.antigravity.nativeSubagent: true`，使用 `invoke_subagent` 按返回的 `subagent.prompt` 与集中反应瓶 `subagent.cwd` 执行。
