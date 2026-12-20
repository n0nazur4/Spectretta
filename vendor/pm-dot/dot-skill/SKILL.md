---
name: dot
description: 仅在用户要求通过个人 Dot 派工、查询或处理 Schlenk 原单时使用。通过本机队列核对配对、接单和回报状态。
---

# Dot 派工台

从项目目录执行。将 `$skill` 设为本文件所在的绝对目录。Spectretta 安装时会在该目录生成 `spectretta.json`，其中 `execPath` 指向已安装的应用，`cli` 指向增强版 PM 入口。核对路径归属后在 PowerShell 运行下列命令，将末尾的 `health` 替换为目标操作。无需系统 Node.js。

```powershell
$app = Get-Content -Encoding UTF8 -Raw -LiteralPath (Join-Path $skill 'spectretta.json') | ConvertFrom-Json
& {
  $old = $env:ELECTRON_RUN_AS_NODE
  try {
    $env:ELECTRON_RUN_AS_NODE = '1'
    & $app.execPath --no-warnings (Join-Path $skill 'scripts/dot.cjs') @args
  } finally {
    $env:ELECTRON_RUN_AS_NODE = $old
  }
} health
```

已安装支持 `node:sqlite` 的 Node.js 时，也可用 `node --no-warnings (Join-Path $skill 'scripts/dot.cjs') health`。

1. 先运行 `health` 或 `diagnose`。这里只能确认本机队列和配对状态，实际模型、权限、计费和领取情况以 Dot 的回执为准。
2. 仅在用户要求连接时运行 `pair`，让用户本人在其个人 Dot 中使用返回的配对提示。用户要求开始接单时用 `connect` 生成限时邀请，可用 `connect --only <单号>` 限制范围。将邀请交给用户本人，避免在公开消息、日志或工单中记录配对码、地址和启动码。不要自行运行接收方命令或访问网页。用 `disconnect` 结束连接。
3. PM 已有单号时先用 `receipt <单号>` 查回执。仅当 PM 已分派而本机尚未建单时，在原项目执行 `pm-new <票号> <已登记的增强版 bin/team.mjs 绝对路径>` 恢复原单。已配对且用户授权投递后用 `offer <单号>` 入队。检查原单，避免重复派发。
4. 报告单号及当前状态后返回。只有用户要求跟踪时才等待。用 `board` 查队列，用 `pm-sync <单号>` 补同步已有回执。若委派受限、需要额外付费或指定模型不可用，停止并说明原因。

本技能只带本机适配脚本。安装技能本身不会配对、投递或赋予 Dot 账户权限。禁止替用户登记未知 PM 目录。
