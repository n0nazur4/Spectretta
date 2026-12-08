# T-253 证据（Windows 长会话 mtime 陈旧）

## 现象（T-248 实票）

- 线程：`01a2564f-68cb-7462-a8f8-09ae501c87ab`（Boyle · codex_ticket_248）
- rollout 内容持续增长（`task_started` / `token_count`）
- Windows `LastWriteTimeUtc` 停在会话起点，超过 15 分钟
- 修复前 `ticketItems` 用 mtime 预筛直接漏掉

## 修法

- 不以 mtime 作为唯一活跃门；mtime 陈旧时廉价读尾部事件时间戳
- 最终以 `event_msg` 活动时间与未结束的 `task_started` 判定
- 仍按当前项目 `cwd` 归属过滤；不写盘改 mtime

## 现场复核

见 `live-t248-after-fix.json`：mtime 陈旧约 34 分钟，事件活动新鲜，芯片命中。
