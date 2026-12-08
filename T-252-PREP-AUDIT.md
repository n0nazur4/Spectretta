# T-252 发布执行审计

审计/执行时间：2026-12-09

## 发布门（已开）

| 依赖 | 状态 | 证据 |
|---|---|---|
| Spectretta T-253 | done；main `a67fc10` | 含 809a6ce 事件活动判定 |
| Schlenk v0.5.1 | 私仓 Release 已发 | tgz SHA `cf49532070fd1f1194cc383bf374c6ebc5ca84a34fb0ff581df491771a7589d6` |
| 与 T-251 错开 | T-251 ready，E 盘已为正式 2.0.41 | 可覆盖升级到 2.0.42 |

## 本票改动

- 版本 `2.0.41` → `2.0.42`
- `writePmCliPayload` 接受 Schlenk 0.4/0.5，并 `sanitizeBundledPmCli` 剥离 docs/scripts 与本机路径
- 保留 T-245 气泡修复与 T-253 mtime 修复（基线 a67fc10）
- `npm test` 1013/1013

## 发行约定

- 干净分支 `release/v2.0.42-clean`（无 `.team`）
- 内置 Schlenk 来自私仓审计 tgz（MIT、可分发；payload 无机器信息）
- 不推送含工单元数据的 main 历史
