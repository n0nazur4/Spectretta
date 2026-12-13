# 项目协作协议（PROTOCOL）

> 项目：{{PROJECT}} · 建立：{{DATE}} · 基线：`{{BASE_BRANCH}}`
>
> 状态真相在 `.team/local/board.json`。所有变更走 `node .team/tools/team.mjs`。

## 指挥链

赞助人 → L1 项目经理 → L2 能力线 → L3 执行。只有 L1 可汇总问赞助人。

## 状态机

`草稿 → 就绪 → 进行中 → 待合入 → 已完成 | 阻塞 | 已取消`

## 租约与合入

- 先 `team lease acquire`，再改文件；TTL 过期可回收。
- 合入：`team integrate enqueue` → 门禁（`{{GATE}}`）→ `accept`。
- 外包卡：`team engage`（Phase A schema stub；完整转接 Phase D）。

## 进度

- 人读：`team status` / `.team/BULLETIN.md`
- 机读：`team status --json`（schemaVersion=1，给 ai-pet）
