<div align="center">

<img src="assets/characters/tiers/deepseek-classic@256.webp" width="96" alt="Spectretta DeepSeek" />&nbsp;&nbsp;&nbsp;&nbsp;<img src="assets/characters/tiers/codex@256.webp" width="96" alt="Spectretta Codex" />

# Spectretta

**面向 Windows 10/11 x64 的 AI 编程桌宠与多源额度监控工具**

自动跟随活跃 AI 工具与模型切换角色 · 多源余额与消耗速率提醒 · 跨工具会话转接（Spectretta Relay）· 多 Agent 协作值守（Schlenk）

![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11%20x64-0078D4?style=flat-square)
![Framework](https://img.shields.io/badge/Electron-44.x-47848F?style=flat-square)
![Node](https://img.shields.io/badge/Node-%3E%3D22.12-339933?style=flat-square)
![Version](https://img.shields.io/badge/Version-2.0.50-6E56CF?style=flat-square)

[功能预览](#界面与功能预览) · [角色立绘](#角色立绘与互动差分) · [支持矩阵](#支持的工具与额度源矩阵) · [架构原理](#系统架构与工作流) · [安装与使用](#安装首次配置与在线更新) · [源码构建](#从源码运行目录结构与构建测试)

</div>

---

## 为什么做 Spectretta

日常同时使用多个 AI 编程工具（Codex、Claude Code、Cursor、Antigravity、ZCode、Qoder、中转站 API 等）时，常见四个痛点：

| 常见痛点 | Spectretta 的解法 |
| --- | --- |
| 额度与时间窗口分散在各网页/客户端/CLI，切来切去才知道超限 | **统一监控 13 类额度源**：自动按当前活跃工具与真实线路路由到对应账号，桌面气泡一眼查看剩余量、重置倒计时与消耗速度 |
| 不清楚当前消耗有多快 | **消耗速率估算与提醒**。用多次有效采样估算每小时消耗，低余额、额度重置或收到赠额时可主动提醒 |
| 一个工具做到一半想换另一个工具继续，要手工翻日志、复制上下文 | **Spectretta Relay 跨工具转接**：直接读取本地会话与工作目录，生成精简接手指令并按工作区拉起目标工具 |
| 多 Agent 并行跑任务时，不知道谁在做、谁卡住了、哪项等你确认 | **Schlenk 多 Agent 值守条与项目面板**：桌宠旁实时显示每个子会话/工单状态，点开即看项目驾驶舱、架构图与验收卡片 |

---

## 界面与功能预览

### 1. 桌宠额度气泡与状态差分

单击桌宠弹出额度气泡，可翻页查看不同来源的快照与每小时消耗估算。对应源额度耗尽时，仅支持休息差分的角色会切换至休息立绘。

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/images/pet-balance.png" width="240" alt="实时额度余额气泡" /><br />
      <sub><b>实时余额显示</b><br />随当前工具切换角色与配色</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/images/pet-rate.png" width="240" alt="近 5 分钟消耗速度气泡" /><br />
      <sub><b>消耗速率监控</b><br />统计近 5 分钟平均消耗速度</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/images/pet-rest.png" width="240" alt="额度用尽休息差分" /><br />
      <sub><b>耗尽休息差分</b><br />支持休息差分的角色在额度归零时切换</sub>
    </td>
  </tr>
</table>

### 2. 多 Agent 值守条与任务悬停卡

桌宠旁的值守条会汇聚各工具与 Schlenk 协作会话的实时状态；悬停头像即可查看所属工单可读名称、当前模型、关联额度源与待验收提示。

### 3. 项目驾驶舱、会话转接与模块化设置

<table>
  <tr>
    <td align="center" width="36%">
      <img src="docs/images/panel-cockpit.png" width="300" alt="Schlenk 项目驾驶舱与验收卡" /><br />
      <sub><b>Schlenk 项目驾驶舱</b><br />按项目隔离验收操作与异步状态</sub>
    </td>
    <td align="center" width="28%">
      <img src="docs/images/relay-transfer.png" width="220" alt="Spectretta Relay 会话转接窗口" /><br />
      <sub><b>Spectretta Relay 转接</b><br />手选来源会话并按工作区启动</sub>
    </td>
    <td align="center" width="36%">
      <img src="docs/images/settings-extensions.png" width="310" alt="模块化扩展组件设置页" /><br />
      <sub><b>扩展组件管理</b><br />模型 API / Relay / Schlenk 独立开关</sub>
    </td>
  </tr>
</table>

---

## 角色立绘与互动差分

内置角色会随当前工具与模型切换。DeepSeek 提供经典与 Q 版两套常态立绘；除 Gemini 系外共展示 15 款常态角色。Gemini 另有通用、氢、碳、氩四套，各自带常态与工作图。额度耗尽、完成、待登录、重试等工作状态只切换对应差分。外观设置中的自定义立绘优先于内置图。

<table>
  <tr>
    <td align="center" width="20%"><img src="assets/characters/tiers/deepseek-classic@256.webp" width="84" alt="鲸鱼娘 · DeepSeek 经典" /><br /><sub><b>鲸鱼娘 · DeepSeek</b><br />经典</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/deepseek-chibi@256.webp" width="84" alt="Q 版鲸鱼娘 · DeepSeek" /><br /><sub><b>鲸鱼娘 · DeepSeek</b><br />Q 版</sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/codex@256.webp" width="84" alt="龙娘 · Codex" /><br /><sub><b>龙娘 · Codex</b></sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/claude@256.webp" width="84" alt="Claude 娘" /><br /><sub><b>Claude 娘</b></sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/zcode@256.webp" width="84" alt="ZCode 黑狐娘 · 智谱 GLM" /><br /><sub><b>黑狐娘 · ZCode</b></sub></td>
  </tr>
  <tr>
    <td align="center" width="20%"><img src="assets/characters/tiers/qwen@256.webp" width="84" alt="千问娘 · Qwen" /><br /><sub><b>千问娘 · Qwen</b></sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/kimi@256.webp" width="84" alt="Kimi 娘 · 月之暗面" /><br /><sub><b>Kimi 娘</b></sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/grok@256.webp" width="84" alt="Grok 娘 · xAI" /><br /><sub><b>Grok 娘 · xAI</b></sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/mimo@256.webp" width="84" alt="MiMo 娘 · 小米" /><br /><sub><b>MiMo 娘 · 小米</b></sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/hy@256.webp" width="84" alt="混元娘 · HY" /><br /><sub><b>混元娘 · HY</b></sub></td>
  </tr>
  <tr>
    <td align="center" width="20%"><img src="assets/characters/tiers/minimax@256.webp" width="84" alt="MiniMax 娘 · 稀宇科技" /><br /><sub><b>MiniMax 娘</b></sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/llama@256.webp" width="84" alt="羊驼娘 · Llama" /><br /><sub><b>羊驼娘 · Llama</b></sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/mistral@256.webp" width="84" alt="法棍猫娘 · Mistral" /><br /><sub><b>法棍猫娘 · Mistral</b></sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/qoder@256.webp" width="84" alt="Qoder 娘" /><br /><sub><b>Qoder 娘</b></sub></td>
    <td align="center" width="20%"><img src="assets/characters/tiers/seed@256.webp" width="84" alt="豆包 · Seed" /><br /><sub><b>豆包 · Seed</b></sub></td>
  </tr>
</table>

<table>
  <tr>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini@256.webp" width="84" alt="哈基米 · Gemini 通用" /><br /><sub><b>哈基米 · Gemini</b><br />通用 · 常态</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-hydrogen@256.webp" width="84" alt="哈基米 · Gemini 氢 Hydrogen" /><br /><sub><b>哈基米 · Gemini</b><br />氢 · Hydrogen</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-carbon@256.webp" width="84" alt="哈基米 · Gemini 碳 Carbon" /><br /><sub><b>哈基米 · Gemini</b><br />碳 · Carbon</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-argon@256.webp" width="84" alt="哈基米 · Gemini 氩 Argon" /><br /><sub><b>哈基米 · Gemini</b><br />氩 · Argon</sub></td>
  </tr>
  <tr>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-working@256.webp" width="84" alt="哈基米 · Gemini 通用工作中" /><br /><sub><b>哈基米 · Gemini</b><br />通用 · 工作中</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-hydrogen-working@256.webp" width="84" alt="哈基米 · Gemini 氢 Hydrogen 工作中" /><br /><sub><b>哈基米 · Gemini</b><br />氢 · 工作中</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-carbon-working@256.webp" width="84" alt="哈基米 · Gemini 碳 Carbon 工作中" /><br /><sub><b>哈基米 · Gemini</b><br />碳 · 工作中</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/gemini-argon-working@256.webp" width="84" alt="哈基米 · Gemini 氩 Argon 工作中" /><br /><sub><b>哈基米 · Gemini</b><br />氩 · 工作中</sub></td>
  </tr>
</table>

- 额度耗尽时，仅经典 DeepSeek、ZCode、千问、Kimi、Grok、Qoder、混元、MiMo 等支持休息差分的角色会切到休息立绘；Q 版 DeepSeek 等没有对应差分的角色保持常态。
- Gemini CLI 只有在会话能可靠识别到氢、碳或氩模型时，才切换对应皮肤；识别不清时回退通用哈基米。
- Antigravity 默认共用通用 Gemini 的常态与工作两张图，额度与 Gemini CLI 独立。
- 在支持按模型识别的同一工具内，三种不同活跃模型稳定后，改为按该工具自身角色显示。
- 外观设置可为角色替换本机自定义立绘；自定义图优先于内置立绘和状态差分。DeepSeek 也可在经典与 Q 版之间切换。右键菜单、提示气泡配色与当前角色主题联动。

<details>
<summary>展开查看状态差分与揉头互动 GIF 示例</summary>
<br />
<table>
  <tr>
    <td align="center" width="33%"><img src="assets/characters/tiers/codex-complete@256.webp" width="84" alt="龙娘 · Codex 完成提示" /><br /><sub><b>完成提示</b><br />Codex</sub></td>
    <td align="center" width="33%"><img src="assets/characters/tiers/claude-signin@256.webp" width="84" alt="Claude 娘待登录" /><br /><sub><b>待登录</b><br />Claude</sub></td>
    <td align="center" width="33%"><img src="assets/characters/tiers/zcode-retry@256.webp" width="84" alt="ZCode 黑狐娘额度查询重试" /><br /><sub><b>重试</b><br />ZCode</sub></td>
  </tr>
</table>
<table>
  <tr>
    <td align="center" width="25%"><img src="assets/characters/tiers/deepseek-classic-rest@256.webp" width="84" alt="鲸鱼娘 · DeepSeek 经典休息" /><br /><sub><b>休息</b><br />DeepSeek 经典</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/zcode-rest@256.webp" width="84" alt="ZCode 黑狐娘休息" /><br /><sub><b>休息</b><br />ZCode</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/qwen-rest@256.webp" width="84" alt="千问娘 · Qwen 休息" /><br /><sub><b>休息</b><br />Qwen</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/kimi-rest@256.webp" width="84" alt="Kimi 娘休息" /><br /><sub><b>休息</b><br />Kimi</sub></td>
  </tr>
  <tr>
    <td align="center" width="25%"><img src="assets/characters/tiers/grok-rest@256.webp" width="84" alt="Grok 娘休息" /><br /><sub><b>休息</b><br />Grok</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/qoder-rest@256.webp" width="84" alt="Qoder 娘休息" /><br /><sub><b>休息</b><br />Qoder</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/hy-rest@256.webp" width="84" alt="混元娘 · HY 休息" /><br /><sub><b>休息</b><br />混元 HY</sub></td>
    <td align="center" width="25%"><img src="assets/characters/tiers/mimo-rest@256.webp" width="84" alt="MiMo 娘 · 小米休息" /><br /><sub><b>休息</b><br />MiMo</sub></td>
  </tr>
</table>
<table>
  <tr>
    <td align="center" width="50%"><img src="assets/characters/rub-deepseek.gif" width="84" alt="揉头互动 · 鲸鱼娘 DeepSeek" /><br /><sub><b>揉头互动</b><br />DeepSeek</sub></td>
    <td align="center" width="50%"><img src="assets/characters/rub-codex.gif" width="84" alt="揉头互动 · 龙娘 Codex" /><br /><sub><b>揉头互动</b><br />Codex</sub></td>
  </tr>
</table>

</details>

---

## 核心能力详解

### 1. 活跃工具识别与角色跟随
- 结合前台窗口焦点与本地会话活动时间窗识别当前真实使用的工具，不被后台静默进程抢占焦点（例如 MiniMax Code 仅计入用户消息，Antigravity 使用 `conversation_summaries.db` 的最近真人输入时间）。
- 区分官方订阅工具与环境变量中转站：原生工具不会被仅存在环境变量的 `BASE_URL` 误判成中转账号。
- 支持桌面吸附（屏幕边缘与窗口吸附）、全屏避让开关与多 DPI 缩放自绘气泡/菜单/Tooltip。

### 2. 多源额度路由与提醒策略
- **消耗速率**按最近一段时间的有效采样估算。默认每 5 分钟刷新，观察窗口取 15 分钟和 3 倍刷新间隔中的较大值。可比较的采样至少相隔 1 分钟、有实际消耗时才显示速率。过期快照只供回看，查看余额时请留意来源与最后成功时间。
- **精确线路归属**：根据当前活跃工具及其实际配置线路，将桌宠气泡和值守卡精准路由到对应官方订阅、按量 API 或中转站（new-api / one-api）账号。
- **陈旧快照与防抖策略**：Antigravity CLI 临时读取失败时保留上次成功快照；Qoder 等按需本地日志源采用 6 小时陈旧阈值与友善时间戳提示；共享钱包展示最新已验证余额并清晰区分首次读取失败。
- **自动收纳与主动提醒**：连续 7 天未活跃的额度源自动隐藏以保持界面清爽；收到充值卡、重置卡或官方赠送额度等正向事件时主动气泡提示，常规周期重置与低耗保持克制。
- **工具动态订阅**：内置 Codex、Claude Code、Gemini CLI 发布源及 MiniMax 官方动态，可按源逐项静音。

### 3. Spectretta Relay 跨工具会话转接
- 在转接窗口中可一键使用当前自动识别会话，也可手动切换来源工具并浏览其历史会话列表挑选旧会话。
- 生成精简的接手指令。目标标有「带目录」时可打开已定位的项目，标有「仅指令」时请在目标工具中自行选择工作区。
- 在 **设置 → 接手与转接** 中，可按工具逐项部署、校验或修复 `handoff` / `takeover` 技能，并严格保留由外部工具托管的技能目录或链接。

### 4. Schlenk 多 Agent 协作与项目面板
- 驾驶舱分为 **等你确认、待管理员验收、正在做、排队、已落地、卡住** 六条泳道。仅指派且没有执行证据的工单留在排队，关闭或取消的工单归入已落地。人工确认和代码合入分别记录。
- 随包提供完整的 **Schlenk 0.5.1** 官方发行包。桌宠旁值守条支持展示 Codex GPT 子会话芯片，并优先绑定精确可读工单标题。
- 提供 **驾驶舱 / 血统 / 任务树 / 架构图** 四视图及独立窗口模式；支持切换不同项目目录，所有确认、反馈和异步刷新严格绑定到当前项目，避免切换项目时旧结果串入。

---

## 系统架构与工作流

### 整体模块架构

```mermaid
flowchart LR
  subgraph Local["本机数据源与外部环境"]
    L1["进程与前台窗口活动"]
    L2["本地会话存储 (SQLite / JSONL)"]
    L3["本地日志与凭据 (OAuth / API Key / 日志)"]
    L4["Schlenk CLI / .team 看板"]
  end

  subgraph Main["Electron 主进程 (src/main)"]
    M1["活动探测与工具路由\n(activity / quota-route / tool-registry)"]
    M2["13 类额度 Provider 与速率\n(providers/* / usage-rate / gifts)"]
    M3["DPAPI 凭据保险箱\n(config-secrets / config)"]
    M4["Spectretta Relay\n(handoff* / session-reader / skills)"]
    M5["Schlenk 适配器\n(team-radar / cockpit / module-tree)"]
  end

  subgraph UI["多窗口渲染层 (src/renderer)"]
    U1["桌宠与额度气泡\n(pet / pet-bubble / petmenu)"]
    U2["多 Agent 值守条\n(charrail)"]
    U3["项目驾驶舱与架构图\n(panel / moduletree / agentmap)"]
    U4["会话转接与设置中心\n(transfer / settings / onboarding)"]
  end

  L1 --> M1
  L2 --> M1
  L2 --> M4
  L3 --> M2
  L3 --> M3
  L4 --> M5

  M1 --> U1
  M1 --> U2
  M2 --> U1
  M2 --> U2
  M4 --> U4
  M5 --> U2
  M5 --> U3
  M3 --> U4
```

### Spectretta Relay 跨工具转接流程

```mermaid
flowchart LR
  S1["1. 选择来源\n自动跟随前台 或 手选工具与历史会话"] --> S2["2. 只读解析\n提取会话尾部上下文与真实工作目录"]
  S2 --> S3{"3. 接手模式"}
  S3 -->|"直接指针接手 (本地)"| S4["生成精简接手指令\n定位工作区并启动目标工具"]
  S3 -->|"可选模型摘要 (需 Model API)"| S5["二次确认后生成摘要\n携带上下文启动目标工具"]
```

---

## 支持的工具与额度源矩阵

### 额度采集 Provider（`src/main/providers/`）

| 额度源类型 | 分类 | 采集方式与说明 | 默认角色 |
| --- | --- | --- | --- |
| **Codex / ChatGPT** | 官方 Harness | 读取本机 `auth.json` 与窗口用量，支持官方额度与中转映射 | Codex |
| **Claude 订阅** | 官方 Harness | 读取 Claude Code 本机登录态与订阅窗口用量 | Claude |
| **Cursor / Grok Bot** | 官方 Harness | 解密读取 Windows 本机 Cursor 登录态与订阅额度 | Grok |
| **Antigravity 桌面版** | 官方 Harness | 通过 `agy usage --json` 与分池回退独立读取桌面额度（与 Gemini CLI 隔离） | Gemini |
| **Gemini CLI** | 官方 Harness / 中转 | 支持 OAuth 凭据或中转接口；Gemini 桌面/网页版不误挂 CLI 额度 | Gemini |
| **智谱 GLM / Z.ai** | 官方 Harness | 支持 Coding Plan 窗口额度查询（适配 ZCode） | ZCode |
| **Kimi 桌面版** | 官方 Harness | 读取 Kimi Work 本地数据目录与窗口额度 | Kimi |
| **Qoder** | 官方 Harness | 只读本机日志中的额度快照（套餐积分/加量包/专属包），不读凭据不联网 | Qoder |
| **MiniMax M Plan / API** | 订阅 / 按量 API | 支持 5 小时/每周窗口与按量钱包余额 | MiniMax |
| **DeepSeek 官方** | 按量 API | 官方余额接口查询 | DeepSeek |
| **Moonshot (Kimi API)** | 按量 API | 开放平台余额接口查询（与 Kimi 桌面版独立） | Kimi |
| **中转站 (new-api / one-api)** | 中转与自定义 | 结构化发现中转账号、查询余额与累计用量、支持公告读取 | Claude |
| **自定义 JSON 接口** | 中转与自定义 | 通过自定义字段路径（余额/已用/上限）适配任意额度接口 | DeepSeek |

### 工具识别与会话生态（`src/main/tool-registry.js` & `src/main/config.js`）

内置目录可识别 19 个工具，其中 9 个支持 Relay 直接读取本地会话。读取需要启用 Relay 并能访问相应记录。目标列表会排除当前来源和自动回退的网页入口，以本机实际可用的启动方式为准。

| 内置工具 | 可识别的线索 | 直接读取会话 | 目标启动 | 可关联的额度 |
| --- | --- | --- | --- | --- |
| DSH Desktop | 窗口、数据目录 | 是 | 桌面，带目录 | DeepSeek API，需配置 |
| Codex | 窗口、会话目录 | 是 | 商店版，带目录 | Codex / ChatGPT 或匹配的中转 |
| Claude Code | 会话目录、桌面入口 | 是 | Windows / WSL 终端带目录，桌面仅指令 | Claude 订阅或匹配的中转 |
| ZCode | 窗口、会话目录 | 是 | 桌面，带目录 | 按实际线路匹配智谱、DeepSeek、Moonshot、MiniMax 或中转 |
| Gemini | CLI、桌面入口 | 否 | CLI 带目录，桌面仅指令 | Gemini CLI 官方或中转，仅限 CLI |
| 千问（Qwen） | 桌面入口、数据目录 | 否 | 桌面，仅指令 | 无专属源 |
| Kimi | 桌面入口、数据目录 | 否 | 桌面，仅指令 | Kimi Work，独立于 Moonshot API |
| Grok Bot | 窗口、数据目录 | 否 | 桌面，仅指令 | 复用 Cursor 订阅源 |
| Cursor | 进程、本地数据库 | 是 | 桌面，带目录 | Cursor 订阅 |
| Trae | 进程 | 否 | 桌面，带目录 | 无专属源 |
| Windsurf | 进程 | 否 | 桌面，带目录 | 无专属源 |
| Kiro | 进程 | 否 | 桌面，带目录 | 无专属源 |
| Qoder | 进程、项目目录 | 是 | 桌面，带目录 | 本地日志快照 |
| CodeBuddy | 进程 | 否 | 桌面，带目录 | 无专属源 |
| WorkBuddy | 进程、本地数据库 | 是 | 桌面，带目录 | 无专属源 |
| Pi | CLI、会话目录 | 否 | 终端，带目录 | 按实际会话匹配中转，无专属源 |
| MiniMax Code | 进程、本地数据库 | 是 | 桌面，仅指令 | MiniMax M Plan / API，需配置 |
| Antigravity | 进程、本地数据库 | 是 | 桌面，带目录 | 桌面专属额度，独立于 Gemini CLI |
| 元宝 | 进程、窗口标题 | 否 | 桌面，仅指令 | 无专属源 |

额度列列出可用的来源，实际显示还取决于账号启用状态、线路匹配和读取结果。工具和模型使用同一个角色时，仍需分别核对额度归属。设置中还可以添加自定义工具。

---

## 模块化组件清单

Windows 基础安装包随附以下组件并支持在 **设置 → 扩展组件** 独立开关（契约详见 [docs/components.md](docs/components.md)）：

| 组件 | 定位 | 边界与说明 |
| --- | --- | --- |
| **基础安装包 (`base`)** | 核心常驻能力 | 桌宠与立绘渲染、本地台词、13 类额度查询与提醒、活动探测、消息中心与外观设置 |
| **模型 API (`model-api`)** | 扩展 · 可选 | 提供大模型台词生成；与 Relay 同装且经二次确认后，可为长会话生成转接摘要 |
| **Spectretta Relay (`handoff`)** | 扩展 · 可选 | 跨工具本地会话读取、转接窗口、工作区启动与 `handoff` / `takeover` 技能部署管理 |
| **Schlenk** | 协作 · 内置 CLI | 安装时检查 GitHub 正式版，离线可用随包版。驱动值守条、驾驶舱、架构图与验收台账 |

---

## 安装、首次配置与在线更新

### 安装与接入
当前源码版本为 **2.0.50**。可下载安装的版本与资产以 GitHub Releases 为准。

1. 从 [GitHub Releases](https://github.com/n0nazur4/Spectretta/releases/latest) 下载 `Spectretta-Base-<版本>.exe` 并运行安装。
2. **全新安装首次启动**时，应用验证并部署随包组件。成功部署的模型 API 和 Relay 自动启用，Schlenk CLI 可用时启用项目协作。模型生成仍需单独配置凭据和用途，向其他工具安装技能也需手动操作。
3. 首次启动会扫描本机，只导入可导入的账号与工具，保留已有配置。之后可在设置中重新扫描，或在 **账号与额度** 手动新增账号并测试连接。

### Schlenk 版本与路径

- Windows 安装器会从 Schlenk 的 GitHub Releases 检查最新正式版。有更新且下载校验通过时使用新版，离线、超时或校验失败时保留随包版。
- 启动时在应用用户数据目录下部署和检查 `pm-cli`，保留已有的更高版本。桌宠使用 Electron 自带的 Node.js 调用 CLI，无需全局安装 Schlenk 或 Node.js。外部工具和宿主仍需自行安装。
- 自动选择会比较内置版和 Windows 用户级 npm 全局版，选择版本较高的一份。同版优先全局版，以保留本机的 Dot 等增强适配。需要指定其他入口时，可在设置中填写绝对路径，或设置 `TEAM_PM_CLI`。设置里的自定义路径优先。

### 在线更新与升级
- 在 **设置 → 关于** 中可手动检查更新，打包版后台也会定期静默检查。检查更新不会自动下载；你确认下载并完成后，桌宠会静默安装并重启，无需再点安装。点下载时若设置页有未保存更改，会先保存，保存失败则留在设置页。转接进行中、设置页仍有未保存更改或正在下载时，会等空闲后再装。若配置未能保存，不会反复写盘，保存成功后会继续安装。普通退出不会因为已下载的更新而自动安装。
- 覆盖安装或外部更新只会请求**同一安装目录、同一配置**的桌宠正常退出：打包程序支持 `--quit-for-update`。没有实例时该参数立即退出，不开窗、不读写配置。`--restart` 会正常保存后重启一次，且不会把重启参数传给新进程。`--data-dir=` 隔离实例不会被默认退出请求带走。
- 安装器不会按进程名查杀，也不会强制结束桌宠。同一安装目录下只要还有默认实例、`--data-dir=` 隔离实例或身份不明的进程，都会拒绝覆盖；隔离实例需要先自行退出。若当前运行的是尚不支持正常退出接口的旧版，安装会中止并保留现有安装，需要先手动退出旧版。超时或退出失败同样中止覆盖。
- Windows 覆盖升级沿用原有安装目录、用户数据目录、已保存配置与开机自启设置。启动时会校验并补齐缺失或不匹配的随包组件，保留已有开关。要持续停用组件，请在设置里关闭它。静默更新完成后只会拉起一次新版本。

### 网络诊断与调用质量

右键桌宠，在菜单中打开 **网络诊断** 或 **调用质量**，可在同一监测窗口切换视图。窗口顶部可选择「跟随模型」或「统一配色」。

- **网络诊断**展示系统代理、服务路由、当前节点和近期异常。选择服务后点「立即检测」，也可点「检测全部」检查当前线路。
- **手动快比与深测**提供「快速对比」「三服务矩阵」和「长连接 · 约 1 分钟」。快比检查服务连接，深测增加连接保持观察。结果包含成功次数、延迟和长测状态，完整通过长测才会成为深测推荐。运行时可取消，关闭窗口后任务继续，重新打开可查看结果。
- **逐节点比较条件**为可读取的 FlClash 配置和 Windows 已注册的 Clash Verge 内核。比较时按需启动临时代理内核，结束后退出，不切换现有节点，也不改写系统代理。缺少内核时仍可检测当前线路，逐节点比较会显示不可用原因。
- **检测范围**限固定服务地址的连接状态。连接成功不代表登录、额度或模型生成成功，检测不会发起模型生成请求。
- **调用质量**只读本机 CC Switch 请求统计，按工具展示最近 24 小时的缓存命中率、首字延迟 P50、错误率、请求量、Tokens 用量及费用，每小时一组。缺少记录或指标时显示空状态，卡片数值取该指标最近有值的时段。
- **开关与隐私**在设置的通知选项中分别开启「网络异常提醒」和「调用质量」，两项默认关闭，关闭时仍可手动查看。开启后才进行相应后台观察及提醒，连续网络异常还可能触发连接检查与快速对比。调用质量读取本地统计，不上传请求内容。主动网络检测会连接固定服务地址，逐节点比较会读取代理配置并供临时内核建立连接，不向模型发送对话或生成请求。

### 日常交互速查

| 操作 | 效果 |
| --- | --- |
| **单击桌宠** | 弹出 / 刷新当前工具额度气泡；点击气泡可翻页切换 |
| **双击桌宠** | 直接唤起或聚焦当前活跃对应的 AI 工具 |
| **右键桌宠 / 托盘图标** | 打开自绘功能菜单（网络诊断、调用质量、转接、项目面板、设置等） |
| **鼠标靠近 / 点击值守条** | 展开各 Agent 与子会话卡片；悬停头像查看工单详情，点击可跳转对应会话或验收 |
| **拖曳桌宠** | 支持屏幕边缘与桌面窗口边缘智能吸附 |

---

## 安全与隐私机制

- **Windows DPAPI 凭据保护**：保存在本地配置中的 API Key、Cookie、Access Token 等敏感凭据均通过 **Windows DPAPI** 加密存储；设置保存失败时会保留原有可恢复凭据并维护权威恢复备份，避免配置损坏。
- **只读本地采集**：Codex、Claude、Antigravity、MiniMax Code、Qoder 等本地会话或日志均以只读方式解析，Qoder 额度快照不读取任何凭据也不发起网络请求。
- **显式授权原则**：默认不开启需要付费调用的 AI 台词生成或外部发送；长会话模型摘要等外发动作均需显式确认。
- **安全构建扫描**：源码打包前通过 `scripts/release-files.js` 白名单扫描，拦截潜在密钥特征与本机绝对路径泄露。

---

## 从源码运行、目录结构与构建测试

### 环境要求与常用命令

在 Windows 10/11 x64 上使用 **Node.js 22.12** 或更新版本：

```powershell
npm ci        # 安装依赖
npm start     # 启动 Electron 开发版
npm test      # 运行全部回归与安全扫描测试
npm run test:panel  # 独立 Electron 面板项目绑定专项，使用隔离的 IPC 测试数据
npm run test:skills-ui  # 独立隐藏 Electron 技能界面专项
npm run dist  # 构建 Windows 安装包与组件包到 dist/editions
npm run pack  # 生成清洁源码发布包
```

- `npm run dist` 使用 `vendor/schlenk/` 中校验过的官方发行归档构建离线包，无需另行准备 Schlenk 源码或全局安装。

<details>
<summary>展开查看主要源码目录结构</summary>

```text
Spectretta/
├─ src/
│  ├─ main/                  # Electron 主进程（窗口、活动探测、Relay、Schlenk 适配、DPAPI、更新器）
│  │  └─ providers/          # 13 类额度数据源实现
│  ├─ renderer/              # 桌宠、气泡、右键菜单、值守条、项目面板、架构图、转接与设置页
│  └─ shared/                # 主进程与渲染层共享的立绘状态、几何计算、转接流程与用量模型
├─ assets/characters/        # 内置角色立绘、分级 WebP 与揉头互动 GIF
├─ skills/                   # 内置 handoff 与 takeover 技能模板
├─ build/                    # NSIS 安装脚本与扩展组件部署脚本
├─ scripts/                  # 回归测试集（npm test）、构建脚本与源码白名单扫描
└─ docs/                     # 架构索引、发布契约与预览图
```

</details>

---

## 相关文档与许可说明

- [Agent 源码索引 (`agent-guide.json`)](https://github.com/n0nazur4/Spectretta/blob/main/docs/agent-guide.json) · [Windows 发布契约](docs/components.md) · [更新记录](CHANGELOG.md)
- [第三方素材说明](THIRD_PARTY_NOTICES.md) · [角色立绘致谢](assets/characters/CREDITS.md) · [Schlenk 协作仓库](https://github.com/n0nazur4/Schlenk)

### 许可说明

项目代码尚未选择开源许可证。内置角色立绘、GIF 与音效素材的再分发授权尚未核实，请勿在未核实授权前单独再分发素材文件。
